/**
 * Which business does an ad object belong to (MARKETING-PLAN B.3, 13 P1-12). Order, first match wins:
 *   1. manual rule on the campaign (it carries all its ad sets and ads);
 *   2. prefix / regex rule on the campaign name (default `^(prc|polar)` → polar, `^(hs|homestory)` → homestory; the owner edits them);
 *   3. the default business of the cabinet (`ad_accounts.default_business`);
 *   4. «Не распределено» (the owner only; alerts still reach him).
 * A campaign of HomeStory inside the cabinet of Polar goes by its prefix, not by the cabinet.
 *
 * Changing a rule or a default is DANGEROUS: it rewrites who owns past money. Therefore
 *   - `previewBinding` shows objects, euro and days that would move, before anything is written;
 *   - `applyBinding` recounts only from a date (default: the first day of this month), NEVER touches a closed month (`month_closes`),
 *     re-labels only API rows (a file the owner uploaded keeps the business he chose), cancels open `ads.*` approvals of the moved
 *     campaigns (the old business could still decide them), tells the listeners (assistant cards drop theirs) and writes one audit row;
 *   - a regex is validated on the current campaign names (it must compile, be short, not backtrack badly).
 * The stats row keeps its own `business` (see schema/ads2.ts), so a re-sync never re-labels history: only this module does.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { db, schema } from "@/lib/db";
import type { AdBindingRule, BindingKind, BindingSource, Business } from "@/lib/db/schema";
import { mutate, withTx, type Actor, type Tx } from "@/lib/mutate";
import { rebindSpend } from "./repo";

export type RuleLike = { id?: string; kind: BindingKind; pattern?: string | null; objectExternalId?: string | null; business: Business; priority: number; platform?: string | null; accountId?: string | null };

/** Case-insensitive; the character after the prefix must not be a letter or a digit (`prc_…`, `PRC | …`, but not `prcx`). */
export const DEFAULT_PREFIX_RULES: RuleLike[] = [
  { kind: "prefix", pattern: "^(prc|polar)(?![a-z0-9])", business: "polar", priority: 100 },
  { kind: "prefix", pattern: "^(hs|homestory)(?![a-z0-9])", business: "homestory", priority: 100 },
];

export class BindingError extends Error {
  constructor(message: string, public status = 400) { super(message); this.name = "BindingError"; }
}

/** A user regex must compile, stay short and avoid nested quantifiers (`(a+)+`): it runs on every sync. */
export function compilePattern(pattern: string): RegExp {
  const p = pattern.trim();
  if (!p) throw new BindingError("Пустой шаблон.");
  if (p.length > 120) throw new BindingError("Шаблон слишком длинный (до 120 символов).");
  if (/\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)\s*[+*{]/.test(p)) throw new BindingError("Шаблон с вложенными повторами (например, (a+)+) отклонён: он может зависнуть.");
  try { return new RegExp(p, "i"); } catch { throw new BindingError("Шаблон не является корректным регулярным выражением."); }
}

export type Resolved = { business: Business | null; source: BindingSource; ruleId: string | null };

/** Pure resolution of one campaign. */
export function resolveBusiness(c: { externalId: string; name: string | null }, rules: readonly RuleLike[], accountDefault: Business | null): Resolved {
  const manual = rules.filter((r) => r.kind === "manual" && r.objectExternalId === c.externalId).sort((a, b) => a.priority - b.priority)[0];
  if (manual) return { business: manual.business, source: "manual", ruleId: manual.id ?? null };
  for (const r of rules.filter((x) => x.kind === "prefix" && x.pattern).sort((a, b) => a.priority - b.priority)) {
    let re: RegExp;
    try { re = compilePattern(r.pattern!); } catch { continue; }
    if (re.test(c.name ?? "")) return { business: r.business, source: "prefix", ruleId: r.id ?? null };
  }
  if (accountDefault) return { business: accountDefault, source: "account", ruleId: null };
  return { business: null, source: "none", ruleId: null };
}

// ------------------------------------------------------------------ context

type Account = { externalId: string; defaultBusiness: Business | null };
export type BindingContext = { rules: RuleLike[]; accounts: Map<string, Account> };

export async function loadBindingContext(runner: Pick<ReturnType<typeof db>, "select"> | Tx = db()): Promise<BindingContext> {
  const [rules, accs] = await Promise.all([
    (runner as Tx).select().from(schema.adBindingRules).orderBy(schema.adBindingRules.priority, schema.adBindingRules.createdAt),
    (runner as Tx).select({ externalId: schema.adAccounts.externalId, defaultBusiness: schema.adAccounts.defaultBusiness }).from(schema.adAccounts),
  ]);
  return { rules: rules as RuleLike[], accounts: new Map(accs.map((a) => [a.externalId, a])) };
}

export async function seedDefaultRules(actor: Actor): Promise<number> {
  return withTx(async (tx) => {
    const has = await tx.select({ id: schema.adBindingRules.id }).from(schema.adBindingRules).where(eq(schema.adBindingRules.kind, "prefix")).limit(1);
    if (has.length) return 0;
    for (const r of DEFAULT_PREFIX_RULES) await tx.insert(schema.adBindingRules).values({ kind: r.kind, pattern: r.pattern, business: r.business, priority: r.priority, createdBy: actor.kind === "user" ? actor.id ?? null : null });
    await mutate(tx, { entityType: "ad_binding", entityId: "defaults", action: "create", actor, changes: { rules: [null, DEFAULT_PREFIX_RULES.length] } });
    return DEFAULT_PREFIX_RULES.length;
  });
}

// ------------------------------------------------------------------ changes

export type BindingChange =
  | { type: "rule_upsert"; id?: string; pattern: string; business: Business; priority?: number }
  | { type: "rule_delete"; id: string }
  | { type: "manual_set"; campaignExternalId: string; business: Business }
  | { type: "manual_clear"; campaignExternalId: string }
  | { type: "account_default"; accountId: string; business: Business | null };

/** The rule list and default map after a change (in memory; nothing is written). */
export function applyChangeInMemory(ctx: BindingContext, ch: BindingChange): BindingContext {
  const rules = ctx.rules.map((r) => ({ ...r }));
  const accounts = new Map(ctx.accounts);
  switch (ch.type) {
    case "rule_upsert": {
      compilePattern(ch.pattern);
      const i = ch.id ? rules.findIndex((r) => r.id === ch.id && r.kind === "prefix") : -1;
      if (ch.id && i < 0) throw new BindingError("Правило не найдено.", 404);
      if (i >= 0) rules[i] = { ...rules[i], pattern: ch.pattern.trim(), business: ch.business, priority: ch.priority ?? rules[i].priority };
      else rules.push({ id: "new", kind: "prefix", pattern: ch.pattern.trim(), business: ch.business, priority: ch.priority ?? 100 });
      break;
    }
    case "rule_delete": {
      const i = rules.findIndex((r) => r.id === ch.id);
      if (i < 0) throw new BindingError("Правило не найдено.", 404);
      rules.splice(i, 1);
      break;
    }
    case "manual_set": {
      const i = rules.findIndex((r) => r.kind === "manual" && r.objectExternalId === ch.campaignExternalId);
      if (i >= 0) rules[i] = { ...rules[i], business: ch.business };
      else rules.push({ id: "new", kind: "manual", objectExternalId: ch.campaignExternalId, business: ch.business, priority: 10 });
      break;
    }
    case "manual_clear": {
      const i = rules.findIndex((r) => r.kind === "manual" && r.objectExternalId === ch.campaignExternalId);
      if (i < 0) throw new BindingError("Ручной привязки у этой кампании нет.", 404);
      rules.splice(i, 1);
      break;
    }
    case "account_default": {
      const a = accounts.get(ch.accountId);
      if (!a) throw new BindingError("Кабинет не найден.", 404);
      accounts.set(ch.accountId, { ...a, defaultBusiness: ch.business });
      break;
    }
  }
  return { rules, accounts };
}

// ------------------------------------------------------------------ preview / apply

export type MovedCampaign = { externalId: string; name: string; accountId: string; from: Business | null; to: Business | null; fromSource: BindingSource; toSource: BindingSource; spendCents: number; days: number };
export type BindingPreview = {
  /** First day recounted (never inside a closed month). */
  from: string;
  closedMonthsSkipped: string[];
  campaigns: number;
  /** Campaigns whose business changes (a changed source only is not counted here). */
  moved: MovedCampaign[];
  sourceOnly: number;
  spendCents: number;
  days: number;
  /** Rows without an exchange rate: their money cannot be shown yet. */
  fxMissingDays: number;
  /** For a regex: which of the current names it catches. */
  pattern?: { source: string; matching: string[]; matchingCount: number; total: number };
  warnings: string[];
};

const firstOfMonth = (d = new Date()) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Riga" }).format(d).slice(0, 8) + "01";

export async function closedPeriods(runner: Pick<ReturnType<typeof db>, "select"> | Tx = db()): Promise<string[]> {
  const rows = await (runner as Tx).select({ period: schema.monthCloses.period }).from(schema.monthCloses).where(eq(schema.monthCloses.status, "closed"));
  return rows.map((r) => r.period).sort();
}

type CampaignRow = { externalId: string; name: string; accountId: string; business: Business | null; bindingSource: BindingSource; platform: string };

async function loadCampaigns(runner: Tx | ReturnType<typeof db>): Promise<CampaignRow[]> {
  return (runner as Tx).select({ externalId: schema.adsObjects.externalId, name: schema.adsObjects.name, accountId: schema.adsObjects.accountId, business: schema.adsObjects.business, bindingSource: schema.adsObjects.bindingSource, platform: schema.adsObjects.platform })
    .from(schema.adsObjects).where(and(eq(schema.adsObjects.level, "campaign"), inArray(schema.adsObjects.platform, ["meta", "google"])));
}

export async function previewBinding(change: BindingChange, opts: { from?: string } = {}): Promise<BindingPreview> {
  const closed = await closedPeriods();
  const from = opts.from ?? firstOfMonth();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) throw new BindingError("Неверная дата пересчёта.");
  const [ctx, camps] = await Promise.all([loadBindingContext(), loadCampaigns(db())]);
  const next = applyChangeInMemory(ctx, change);
  const moved: MovedCampaign[] = [];
  let sourceOnly = 0;
  for (const c of camps) {
    const to = resolveBusiness({ externalId: c.externalId, name: c.name }, next.rules, next.accounts.get(c.accountId)?.defaultBusiness ?? null);
    if (to.business !== c.business) moved.push({ externalId: c.externalId, name: c.name, accountId: c.accountId, from: c.business, to: to.business, fromSource: c.bindingSource, toSource: to.source, spendCents: 0, days: 0 });
    else if (to.source !== c.bindingSource) sourceOnly++;
  }
  const spend = await rebindSpend(moved.map((m) => m.externalId), from, closed);
  let spendCents = 0, days = 0, fxMissingDays = 0;
  for (const m of moved) { const s = spend.get(m.externalId); if (s) { m.spendCents = s.spendCents; m.days = s.days; spendCents += s.spendCents; days += s.days; fxMissingDays += s.fxMissingDays; } }
  moved.sort((a, b) => b.spendCents - a.spendCents);
  const warnings: string[] = [];
  if (moved.length && closed.some((p) => p >= from.slice(0, 7))) warnings.push("Закрытые месяцы не пересчитываются: их данные остаются как были при закрытии.");
  if (fxMissingDays) warnings.push(`Для ${fxMissingDays} дн. нет курса валюты: их деньги в сумму не входят.`);
  let pattern: BindingPreview["pattern"];
  if (change.type === "rule_upsert") {
    const re = compilePattern(change.pattern);
    const matching = camps.filter((c) => re.test(c.name)).map((c) => c.name);
    pattern = { source: change.pattern.trim(), matching: matching.slice(0, 20), matchingCount: matching.length, total: camps.length };
    if (camps.length && matching.length === 0) warnings.push("Шаблон не подходит ни к одной из текущих кампаний.");
    if (camps.length > 2 && matching.length === camps.length) warnings.push("Шаблон подходит ко всем кампаниям: проверьте его.");
  }
  return { from, closedMonthsSkipped: closed.filter((p) => p >= from.slice(0, 7)), campaigns: camps.length, moved, sourceOnly, spendCents, days, fxMissingDays, pattern, warnings };
}

type Listener = (e: { campaignExternalIds: string[]; movedBusinesses: { externalId: string; from: Business | null; to: Business | null }[] }) => Promise<void> | void;
const listeners: Listener[] = [];
/** Assistant cards, notifications and the like: told after a commit that these campaigns changed owner. */
export function onBindingChanged(fn: Listener): () => void { listeners.push(fn); return () => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); }; }

export type BindingResult = BindingPreview & { cancelledApprovals: number; rowsRelabelled: number; objectsUpdated: number };

/**
 * Write the change and the recount in ONE transaction. `expectSpendCents` (the number the owner saw in the preview): when the data
 * moved in between, nothing is written and the owner is asked to look again.
 */
export async function applyBinding(change: BindingChange, o: { actor: Actor; from?: string; expectSpendCents?: number }): Promise<BindingResult> {
  const pre = await previewBinding(change, { from: o.from });
  if (o.expectSpendCents !== undefined && o.expectSpendCents !== pre.spendCents) throw new BindingError("Данные изменились с момента предпросмотра. Откройте предпросмотр заново.", 409);
  const closed = await closedPeriods();
  const result = await withTx(async (tx) => {
    // 1. the rule itself
    const by = o.actor.kind === "user" ? o.actor.id ?? null : null;
    let ruleBefore: unknown = null, ruleAfter: unknown = null;
    switch (change.type) {
      case "rule_upsert": {
        if (change.id) {
          const [b] = await tx.select().from(schema.adBindingRules).where(eq(schema.adBindingRules.id, change.id)).for("update");
          ruleBefore = b ? { pattern: b.pattern, business: b.business, priority: b.priority } : null;
          await tx.update(schema.adBindingRules).set({ pattern: change.pattern.trim(), business: change.business, ...(change.priority != null ? { priority: change.priority } : {}) }).where(eq(schema.adBindingRules.id, change.id));
        } else await tx.insert(schema.adBindingRules).values({ kind: "prefix", pattern: change.pattern.trim(), business: change.business, priority: change.priority ?? 100, createdBy: by });
        ruleAfter = { pattern: change.pattern.trim(), business: change.business };
        break;
      }
      case "rule_delete": {
        const [b] = await tx.select().from(schema.adBindingRules).where(eq(schema.adBindingRules.id, change.id));
        ruleBefore = b ? { pattern: b.pattern, business: b.business } : null;
        await tx.delete(schema.adBindingRules).where(eq(schema.adBindingRules.id, change.id));
        break;
      }
      case "manual_set": {
        const [b] = await tx.select().from(schema.adBindingRules).where(and(eq(schema.adBindingRules.kind, "manual"), eq(schema.adBindingRules.objectExternalId, change.campaignExternalId))).for("update");
        ruleBefore = b ? { business: b.business } : null;
        if (b) await tx.update(schema.adBindingRules).set({ business: change.business }).where(eq(schema.adBindingRules.id, b.id));
        else await tx.insert(schema.adBindingRules).values({ kind: "manual", objectExternalId: change.campaignExternalId, business: change.business, priority: 10, createdBy: by });
        ruleAfter = { campaign: change.campaignExternalId, business: change.business };
        break;
      }
      case "manual_clear": {
        const [b] = await tx.select().from(schema.adBindingRules).where(and(eq(schema.adBindingRules.kind, "manual"), eq(schema.adBindingRules.objectExternalId, change.campaignExternalId)));
        ruleBefore = b ? { business: b.business } : null;
        await tx.delete(schema.adBindingRules).where(and(eq(schema.adBindingRules.kind, "manual"), eq(schema.adBindingRules.objectExternalId, change.campaignExternalId)));
        break;
      }
      case "account_default": {
        const [b] = await tx.select().from(schema.adAccounts).where(eq(schema.adAccounts.externalId, change.accountId)).for("update");
        ruleBefore = b ? { account: change.accountId, business: b.defaultBusiness } : null;
        await tx.update(schema.adAccounts).set({ defaultBusiness: change.business }).where(eq(schema.adAccounts.externalId, change.accountId));
        ruleAfter = { account: change.accountId, business: change.business };
        break;
      }
    }
    // 2. recount from the stored rules (the same function the sync uses)
    const ctx = await loadBindingContext(tx);
    const camps = await loadCampaigns(tx);
    let objectsUpdated = 0, rowsRelabelled = 0;
    const changedIds: string[] = [];
    const movedIds: { externalId: string; from: Business | null; to: Business | null; platform: string; accountId: string }[] = [];
    for (const c of camps) {
      const to = resolveBusiness({ externalId: c.externalId, name: c.name }, ctx.rules, ctx.accounts.get(c.accountId)?.defaultBusiness ?? null);
      if (to.business === c.business && to.source === c.bindingSource) continue;
      // the platform of THIS campaign only: a Meta and a Google campaign with the same numeric id are two different campaigns (M2 review);
      // ids are unique inside a platform, so the account is not needed
      const r = await tx.update(schema.adsObjects).set({ business: to.business, bindingSource: to.source }).where(and(eq(schema.adsObjects.platform, c.platform as "meta" | "google"), eq(schema.adsObjects.campaignExternalId, c.externalId))).returning({ id: schema.adsObjects.id });
      objectsUpdated += r.length;
      if (to.business !== c.business) {
        changedIds.push(c.externalId);
        movedIds.push({ externalId: c.externalId, from: c.business, to: to.business, platform: c.platform, accountId: c.accountId });
      }
    }
    if (changedIds.length) {
      const notClosed = (col: AnyPgColumn) => closed.length ? sql`to_char(${col}, 'YYYY-MM') not in (${sql.join(closed.map((p) => sql`${p}`), sql`, `)})` : sql`true`;
      for (const m of movedIds) {
        const campaign = m.externalId, biz = m.to, plat = m.platform as "meta" | "google";
        const a = await tx.update(schema.adsStatsDaily).set({ business: biz }).where(and(eq(schema.adsStatsDaily.platform, plat), eq(schema.adsStatsDaily.source, "api"), eq(schema.adsStatsDaily.campaignExternalId, campaign), sql`${schema.adsStatsDaily.date} >= ${pre.from}`, notClosed(schema.adsStatsDaily.date))).returning({ id: schema.adsStatsDaily.id });
        const b = await tx.update(schema.adsBreakdownsDaily).set({ business: biz }).where(and(eq(schema.adsBreakdownsDaily.platform, plat), eq(schema.adsBreakdownsDaily.campaignExternalId, campaign), sql`${schema.adsBreakdownsDaily.date} >= ${pre.from}`, notClosed(schema.adsBreakdownsDaily.date))).returning({ id: schema.adsBreakdownsDaily.id });
        rowsRelabelled += a.length + b.length;
        if (plat !== "google") continue;
        // Google (M2): search terms and the Quality Score snapshots follow their campaign (history from `from`, closed months stay)
        const c1 = await tx.update(schema.adsSearchTermsDaily).set({ business: biz }).where(and(eq(schema.adsSearchTermsDaily.accountId, m.accountId), eq(schema.adsSearchTermsDaily.campaignExternalId, campaign), sql`${schema.adsSearchTermsDaily.date} >= ${pre.from}`, notClosed(schema.adsSearchTermsDaily.date))).returning({ id: schema.adsSearchTermsDaily.id });
        const c2 = await tx.update(schema.adsKeywordDaily).set({ business: biz }).where(and(eq(schema.adsKeywordDaily.accountId, m.accountId), eq(schema.adsKeywordDaily.campaignExternalId, campaign), sql`${schema.adsKeywordDaily.date} >= ${pre.from}`, notClosed(schema.adsKeywordDaily.date))).returning({ id: schema.adsKeywordDaily.id });
        // current state, not history: the negatives and Google's recommendations of the campaign (and of its ad groups) move at once,
        // otherwise the old business keeps reading them until the next sync
        const groups = (await tx.select({ id: schema.adsObjects.externalId }).from(schema.adsObjects).where(and(eq(schema.adsObjects.platform, "google"), eq(schema.adsObjects.accountId, m.accountId), eq(schema.adsObjects.campaignExternalId, campaign)))).map((x) => x.id);
        const targets = [...new Set([campaign, ...groups])];
        const c3 = await tx.update(schema.adsNegatives).set({ business: biz }).where(and(eq(schema.adsNegatives.accountId, m.accountId), inArray(schema.adsNegatives.level, ["campaign", "ad_group"]), inArray(schema.adsNegatives.targetExternalId, targets))).returning({ id: schema.adsNegatives.id });
        const c4 = await tx.update(schema.googleRecommendations).set({ business: biz }).where(and(eq(schema.googleRecommendations.accountId, m.accountId), inArray(schema.googleRecommendations.objectExternalId, targets))).returning({ id: schema.googleRecommendations.id });
        rowsRelabelled += c1.length + c2.length + c3.length + c4.length;
      }
    }
    // 3. open decisions of the moved campaigns: the old business must not decide them
    let cancelled = 0, cardsExpired = 0;
    if (changedIds.length) {
      const objIds = await tx.select({ id: schema.adsObjects.id }).from(schema.adsObjects).where(inArray(schema.adsObjects.campaignExternalId, changedIds));
      const ids = [...changedIds, ...objIds.map((x) => x.id)];
      const rows = await tx.update(schema.approvals).set({ status: "cancelled", closedReason: "Привязка кампании к бизнесу изменена: решение нужно создать заново." })
        .where(and(eq(schema.approvals.status, "pending"), sql`${schema.approvals.kind} like 'ads.%'`,
          sql`(${schema.approvals.entityId} in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)}) or ${schema.approvals.payload} ->> 'campaignExternalId' in (${sql.join(changedIds.map((i) => sql`${i}`), sql`, `)}))`)).returning({ id: schema.approvals.id });
      cancelled = rows.length;
      // the plan (M1-1 + P1-12): open assistant cards of the moved objects belong to the old business — they expire with the binding
      const extIds = (await tx.select({ id: schema.adsObjects.externalId }).from(schema.adsObjects).where(inArray(schema.adsObjects.campaignExternalId, changedIds))).map((x) => x.id);
      const objectIds = [...new Set([...changedIds, ...extIds])];
      const cards = await tx.update(schema.marketingCards).set({ status: "expired", dismissReason: "rebind", decidedAt: new Date() })
        .where(and(inArray(schema.marketingCards.status, ["queued", "active", "snoozed", "prepared"]), inArray(schema.marketingCards.objectExternalId, objectIds))).returning({ id: schema.marketingCards.id });
      cardsExpired = cards.length;
    }
    await mutate(tx, {
      entityType: "ad_binding", entityId: change.type === "account_default" ? change.accountId : change.type === "manual_set" || change.type === "manual_clear" ? change.campaignExternalId : "change", action: "update", actor: o.actor,
      changes: {
        change: [ruleBefore, ruleAfter ?? change.type], from: [null, pre.from], moved_campaigns: [0, movedIds.length], moved_spend_cents: [0, pre.spendCents],
        rows_relabelled: [0, rowsRelabelled], approvals_cancelled: [0, cancelled], cards_expired: [0, cardsExpired], closed_months_skipped: [null, pre.closedMonthsSkipped],
      },
    });
    return { objectsUpdated, rowsRelabelled, cancelled, movedIds, changedIds };
  });
  for (const fn of listeners) await Promise.resolve(fn({ campaignExternalIds: result.changedIds, movedBusinesses: result.movedIds })).catch(() => undefined);
  return { ...pre, cancelledApprovals: result.cancelled, rowsRelabelled: result.rowsRelabelled, objectsUpdated: result.objectsUpdated };
}

export const listRules = async (): Promise<AdBindingRule[]> => db().select().from(schema.adBindingRules).orderBy(schema.adBindingRules.kind, schema.adBindingRules.priority, schema.adBindingRules.createdAt);
