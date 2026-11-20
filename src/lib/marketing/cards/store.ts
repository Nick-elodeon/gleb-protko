/**
 * Cards of the rule engine in the database (M1-5): `runCardsEngine` (the daily run, 07:30 Riga after the night sync), reading with the
 * business scope and the money mask, and the human decisions «Отложить 3 дня» / «Не показывать такое». There are no cabinet actions
 * in M1: the card ends in «Открыть в кабинете».
 */
import { and, desc, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { db, schema } from "../../db";
import type { Business } from "../../db/schema";
import type { CardEvidence, CardProposal, MarketingCard } from "../../db/schema/mkt-cards";
import type { Session } from "../../auth";
import { assertCan, can } from "../../auth/can";
import { NotFound, UserError } from "../../crm/errors";
import { mutate, userActor, withTx } from "../../mutate";
import { ymd } from "../../time";
import { dedupeKey, DEFAULT_LIMIT, clampLimit, evaluateAll, isSuppressed, selectCards, type ParamsByRule, type RecentDecision, type Suppression } from "./engine";
import { loadRuleInput } from "./input";
import type { Watch } from "./types";
import { ruleDefaults, RULES, RULE_BY_KEY } from "../rules/catalog";

const C = schema.marketingCards;
const LIVE = ["queued", "active", "snoozed", "prepared"] as const;
export const CARD_TTL_DAYS = 7;
export const ENGINE_KEY = "_engine";

export async function loadRuleParams(business: Business): Promise<{ over: ParamsByRule; limit: number }> {
  const rows = await db().select().from(schema.marketingRuleParams).where(eq(schema.marketingRuleParams.business, business));
  const over: ParamsByRule = {};
  for (const r of rows) over[r.ruleKey] = { params: r.params, enabled: r.enabled };
  return { over, limit: clampLimit(over[ENGINE_KEY]?.params?.limit ?? DEFAULT_LIMIT) };
}

export type EngineRun = { business: Business; today: string; created: number; updated: number; expired: number; active: number; queued: number; urgent: number; watches: Watch[] };

export async function runCardsEngine(business: Business, now = new Date(), opts: { today?: string } = {}): Promise<EngineRun> {
  const today = opts.today ?? ymd(now);
  const [input, { over, limit }] = await Promise.all([loadRuleInput(business, today), loadRuleParams(business)]);
  const { cards, watches } = evaluateAll(input, over);
  const sinceRecent = new Date(now.getTime() - 72 * 3_600_000);
  const [sup, recent, live] = await Promise.all([
    db().select().from(schema.marketingCardSuppressions).where(eq(schema.marketingCardSuppressions.business, business)),
    db().select({ dedupeKey: C.dedupeKey, status: C.status, decidedAt: C.decidedAt }).from(C).where(and(eq(C.business, business), inArray(C.status, ["applied", "dismissed"]), gte(C.decidedAt, sinceRecent))),
    db().select().from(C).where(and(eq(C.business, business), inArray(C.status, [...LIVE]))),
  ]);
  const suppressions: Suppression[] = sup.map((s) => ({ ruleKey: s.ruleKey, objectId: s.objectExternalId, until: s.until }));
  const decisions: RecentDecision[] = recent.map((r) => ({ dedupeKey: r.dedupeKey, status: r.status as "applied" | "dismissed", decidedAt: r.decidedAt! }));
  const liveByKey = new Map(live.map((c) => [c.dedupeKey, c]));
  const stillSnoozed = (c: MarketingCard | undefined) => !!c && c.status === "snoozed" && !!c.snoozedUntil && c.snoozedUntil.getTime() > now.getTime();

  const notSuppressed = cards.filter((c) => !isSuppressed(c, business, suppressions, decisions, now) && !stillSnoozed(liveByKey.get(dedupeKey(business, c))));
  // Правила владельца («эту не трогай», потолок бюджета) — до показа: такая карточка не создаётся, живая уходит в «истекла».
  const { cardRuleHits } = await import("./owner-rules");
  const fresh: typeof notSuppressed = [];
  for (const c of notSuppressed) {
    if (!(await cardRuleHits(business, { proposal: c.proposal as never, objectPlatform: c.objectPlatform, objectExternalId: c.objectId ?? null }, now)).length) fresh.push(c);
  }
  const ranked = selectCards(fresh, limit);
  const expiresAt = new Date(now.getTime() + CARD_TTL_DAYS * 86_400_000);
  let created = 0, updated = 0;
  const firing = new Set<string>();
  for (const r of ranked) {
    const c = r.candidate, key = dedupeKey(business, c);
    firing.add(key);
    const row = {
      business, ruleKey: c.ruleKey, objectPlatform: c.objectPlatform, objectExternalId: c.objectId, objectName: c.objectName, title: c.title, observation: c.observation,
      evidence: c.evidence as CardEvidence, proposal: c.proposal as CardProposal, moneyEffectLowCents: c.moneyEffect?.lowCents ?? null, moneyEffectHighCents: c.moneyEffect?.highCents ?? null,
      confidence: c.confidence, urgency: c.urgency, priorityScore: r.score, expiresAt,
    };
    const ex = liveByKey.get(key);
    if (ex) {
      await db().update(C).set({ ...row, status: ex.status === "prepared" ? "prepared" : r.shown, snoozedUntil: null }).where(eq(C.id, ex.id));
      updated++;
    } else {
      await db().insert(C).values({ ...row, dedupeKey: key, status: r.shown, shownOn: today });
      created++;
    }
  }
  // what no longer fires goes away (a snoozed card keeps its pause; a prepared one is a person's work in progress)
  // only cards of the rule catalogue belong to the engine: a card a person asked for (e.g. «Предложить ключ» from the competitors screen, rule `KG`) lives until its own expiry
  const gone = live.filter((c) => !firing.has(c.dedupeKey) && c.status !== "prepared" && !stillSnoozed(c) && RULE_BY_KEY.has(c.ruleKey));
  if (gone.length) await db().update(C).set({ status: "expired" }).where(inArray(C.id, gone.map((g) => g.id)));
  // Тень (уровень 1): ИИ «поставил бы паузу» по G2/M6 — утром сравним с тем, что владелец сделал в кабинете
  await import("@/lib/ai/loop/shadow-sources").then((m) => m.recordAdsPauseShadow(business, fresh, today, now)).catch((e) => { console.error("[cards] shadow", (e as Error).message); return 0; });
  // П7: что панель сама выключить не может (только чтение) — «Сделайте сами» в общей ленте решений
  await import("@/lib/ads/actions/self-do").then((m) => m.syncSelfDoCards(business, now)).catch(() => 0);
  const [counts] = await db().select({
    active: sql<number>`count(*) filter (where ${C.status} = 'active')::int`, queued: sql<number>`count(*) filter (where ${C.status} = 'queued')::int`,
    urgent: sql<number>`count(*) filter (where ${C.status} = 'active' and ${C.urgency} = 'urgent')::int`,
  }).from(C).where(eq(C.business, business));
  return { business, today, created, updated, expired: gone.length, active: counts?.active ?? 0, queued: counts?.queued ?? 0, urgent: counts?.urgent ?? 0, watches };
}

/** «Наблюдаем»: objects without a card and why (recomputed from the data, nothing is stored). */
export async function watchList(business: Business, today = ymd(new Date())): Promise<Watch[]> {
  const [input, { over }] = await Promise.all([loadRuleInput(business, today), loadRuleParams(business)]);
  return evaluateAll(input, over).watches;
}

// ------------------------------------------------------------------ reading

export type CardView = Omit<MarketingCard, "evidence" | "moneyEffectLowCents" | "moneyEffectHighCents"> & {
  evidence: CardEvidence;
  effect: { lowCents: number; highCents: number } | null;
  topic: "money" | "creative";
};

/** The audience of cards: the owner and managers see everything of their business, SMM only the creative ones and without money. */
export function cardAudience(s: Session): { allowed: boolean; money: boolean } {
  if (!can(s, "marketing.assistant.chat")) return { allowed: false, money: false };
  return { allowed: true, money: can(s, "ads.read") };
}

function view(c: MarketingCard, money: boolean): CardView {
  const topic = c.proposal.topic ?? "money";
  const evidence: CardEvidence = money ? c.evidence : { ...c.evidence, facts: c.evidence.facts.filter((f) => !f.money), series: undefined };
  const { moneyEffectLowCents, moneyEffectHighCents, ...rest } = c;
  return { ...rest, evidence, topic, effect: money && moneyEffectLowCents != null && moneyEffectHighCents != null ? { lowCents: moneyEffectLowCents, highCents: moneyEffectHighCents } : null };
}

export async function listCards(s: Session, businesses: Business[], opts: { statuses?: MarketingCard["status"][]; limit?: number; now?: Date } = {}): Promise<CardView[]> {
  const aud = cardAudience(s);
  const biz = businesses.filter((b) => s.businesses.includes(b));
  if (!aud.allowed || !biz.length) return [];
  const now = opts.now ?? new Date();
  const rows = await db().select().from(C).where(and(
    inArray(C.business, biz), inArray(C.status, opts.statuses ?? ["active"]), gte(C.expiresAt, now),
    or(isNull(C.snoozedUntil), lt(C.snoozedUntil, now)),
  )).orderBy(desc(sql`${C.urgency} = 'urgent'`), desc(C.priorityScore), desc(C.createdAt)).limit(opts.limit ?? 50);
  return rows.map((r) => view(r, aud.money)).filter((v) => aud.money || v.topic === "creative");
}

export async function cardCounts(s: Session, businesses: Business[]): Promise<{ active: number; queued: number; urgent: number }> {
  const aud = cardAudience(s);
  const biz = businesses.filter((b) => s.businesses.includes(b));
  if (!aud.allowed || !biz.length) return { active: 0, queued: 0, urgent: 0 };
  const rows = await listCards(s, biz, { statuses: ["active", "queued"], limit: 500 });
  return { active: rows.filter((r) => r.status === "active").length, queued: rows.filter((r) => r.status === "queued").length, urgent: rows.filter((r) => r.status === "active" && r.urgency === "urgent").length };
}

// ------------------------------------------------------------------ decisions

async function loadOwned(s: Session, id: string): Promise<MarketingCard> {
  const [c] = await db().select().from(C).where(eq(C.id, id));
  if (!c || !c.business || !s.businesses.includes(c.business)) throw new NotFound("Карточка не найдена.");
  assertCan(s, "ads.propose", { business: c.business }, "Решать по карточкам могут владелец и менеджер этого бизнеса.");
  if (!(LIVE as readonly string[]).includes(c.status)) throw new UserError("Карточка уже закрыта.", 409);
  return c;
}

export const SNOOZE_DAYS = 3;

export async function snoozeCard(s: Session, id: string, days = SNOOZE_DAYS, now = new Date()): Promise<void> {
  const c = await loadOwned(s, id);
  const until = new Date(now.getTime() + Math.max(1, Math.min(30, Math.trunc(days))) * 86_400_000);
  await withTx(async (tx) => {
    await tx.update(C).set({ status: "snoozed", snoozedUntil: until, decidedBy: s.userId, decidedAt: now }).where(eq(C.id, id));
    await mutate(tx, { entityType: "marketing_card", entityId: id, actor: userActor(s.userId), changes: { status: [c.status, "snoozed"] } });
  });
}

/** «Не показывать такое для этой кампании» (with a reason) or just «Закрыть»: both stay quiet for 72 hours; `suppress` keeps the rule quiet for the object. */
export async function dismissCard(s: Session, id: string, input: { reason: string; suppress?: boolean }, now = new Date()): Promise<void> {
  const reason = (input.reason ?? "").trim();
  if (reason.length < 3) throw new UserError("Напишите причину: так правило становится точнее.", 422);
  const c = await loadOwned(s, id);
  await withTx(async (tx) => {
    await tx.update(C).set({ status: "dismissed", dismissReason: reason.slice(0, 300), decidedBy: s.userId, decidedAt: now, snoozedUntil: null }).where(eq(C.id, id));
    if (input.suppress) await tx.insert(schema.marketingCardSuppressions).values({ business: c.business, ruleKey: c.ruleKey, objectExternalId: c.objectExternalId, until: null, reason: reason.slice(0, 300), createdBy: s.userId });
    await mutate(tx, { entityType: "marketing_card", entityId: id, actor: userActor(s.userId), changes: { status: [c.status, "dismissed"], reason: [null, reason.slice(0, 300)] } });
  });
}

// ------------------------------------------------------------------ rules catalogue and tracking confirmation (owner)

export type RuleRow = { key: string; title: string; what: string; params: Record<string, number>; enabled: boolean; topic: "money" | "creative" };
export async function ruleCatalog(s: Session, business: Business): Promise<RuleRow[]> {
  assertCan(s, "marketing.targets.read", { business });
  const { over } = await loadRuleParams(business);
  return RULES.map((r) => ({ key: r.key, title: r.title, what: r.what, topic: r.topic, params: { ...ruleDefaults(r.key), ...(over[r.key]?.params ?? {}) }, enabled: over[r.key]?.enabled !== false }));
}

export async function setRule(s: Session, business: Business, key: string, patch: { enabled?: boolean; params?: Record<string, number> }): Promise<void> {
  assertCan(s, "marketing.targets.write", { business }, "Пороги правил меняет только владелец.");
  const rule = RULES.find((r) => r.key === key);
  if (!rule && key !== ENGINE_KEY) throw new UserError("Такого правила нет.", 422);
  const base = rule ? ruleDefaults(key) : { limit: DEFAULT_LIMIT };
  const params: Record<string, number> = {};
  for (const [k, v] of Object.entries(patch.params ?? {})) {
    if (!(k in base) || !Number.isFinite(v) || v < 0 || v > 1_000_000) throw new UserError(`Неверный порог «${k}».`, 422);
    params[k] = v;
  }
  if (key === ENGINE_KEY && params.limit !== undefined) params.limit = clampLimit(params.limit);
  await withTx(async (tx) => {
    const [cur] = await tx.select().from(schema.marketingRuleParams).where(and(eq(schema.marketingRuleParams.business, business), eq(schema.marketingRuleParams.ruleKey, key)));
    const next = { business, ruleKey: key, params: { ...(cur?.params ?? {}), ...params }, enabled: patch.enabled ?? cur?.enabled ?? true, updatedBy: s.userId, updatedAt: new Date() };
    await tx.insert(schema.marketingRuleParams).values(next).onConflictDoUpdate({ target: [schema.marketingRuleParams.business, schema.marketingRuleParams.ruleKey], set: next });
    await mutate(tx, { entityType: "marketing_rule", entityId: `${business}:${key}`, actor: userActor(s.userId), changes: { params: [cur?.params ?? null, next.params], enabled: [cur?.enabled ?? true, next.enabled] } });
  });
}

/** «Трекинг подтверждён» on a campaign (owner): turns on the CRM-based rules G2/G3 for it. */
export async function confirmTracking(s: Session, business: Business, platform: string, campaignId: string, confirmed: boolean, note = ""): Promise<void> {
  assertCan(s, "marketing.targets.write", { business }, "Подтверждает трекинг только владелец.");
  if (!campaignId.trim()) throw new UserError("Не указана кампания.", 422);
  await withTx(async (tx) => {
    const T = schema.marketingTrackingConfirmations;
    const row = { business, platform, campaignId, confirmed, note: note.slice(0, 300), setBy: s.userId, setAt: new Date() };
    await tx.insert(T).values(row).onConflictDoUpdate({ target: [T.business, T.platform, T.campaignId], set: row });
    await mutate(tx, { entityType: "marketing_tracking", entityId: `${business}:${platform}:${campaignId}`, actor: userActor(s.userId), changes: { confirmed: [null, confirmed] } });
  });
}
