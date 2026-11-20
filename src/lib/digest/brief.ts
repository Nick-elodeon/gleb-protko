/**
 * Утренний бриф и вечерний итог для Telegram (03-spec §10.3 П6, §4.2, §7.4): ОДНО сообщение вместо россыпи.
 *
 *   утро:  числа из `ownerLine` (у каждого существительное и период), топ-5 карточек решений кнопками,
 *          «ИИ за ночь сделал N, потратил X €», строка тени («ИИ предложил бы N, вы сделали похоже в M»),
 *          главная мысль дня от агента `daily_brief` (скилл `owner-brief` и правила Глеба через `lessonsFor` подключены в `run-agent`);
 *          без ключа ИИ или при отказе — без заголовка, числа те же.
 *   вечер: короткий итог в 4 строки.
 *
 * Здесь данные и тексты (без сети); отправка и кнопки — `tgpult/digest.ts`, `tgpult/render.ts`. Права внутри `ownerLine`:
 * нет `finance.read` — денег нет, нет `ads.read` — рекламы нет. Клиентов и их текстов в брифе нет вовсе.
 */
import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { db, schema } from "../db";
import type { Session } from "../auth";
import { sessionFromUser } from "../auth";
import type { User, Business } from "../db/schema";
import { can } from "../auth/can";
import type { Locale } from "../locale";
import { ownerLine, eurC, eur, NUM_LABELS, plural as pluralRu, leadsPhrase, adLeadsPhrase, type OwnerLine, type OwedFull } from "../numbers";
import { buildTodayFeed } from "../decisions/today-feed";
import { decisionsCount } from "../decisions/feed";
import { kindSpec } from "../approvals/registry";
import { journalUnion } from "../autopilot/journal-union";
import { lastShadowDay, shadowLine } from "../ai/loop/shadow";
import { addRigaDays, TZ, ymd } from "../time";
import { revenueCentsOf } from "../today/owner";
import { chatRoute } from "../tgpult/money";
import { moneyLimitCents } from "../tgpult/pin";
import { safeTexts } from "../tgpult/pii";
import { ACTIONS_WORD, plural as pluralL, tr } from "../tgpult/strings";

export const BRIEF_MAX_CARDS = 5;

export type BriefCard = {
  id: string; title: string; deadline: string | null; kind: string; business: Business | "all"; yesLabel: string | null;
  /** Только «Открыть» (деньги, текст клиенту, чужое решение, «сделайте сами»). */
  openOnly: boolean;
};
export type BriefData = {
  kind: "daily" | "evening";
  locale: Locale;
  headline: string | null;
  numbers: string[];
  decisions: number;
  cards: BriefCard[];
  more: number;
  green: number;
  night: { actions: number; costCents: number };
  nightLine: string;
  shadow: string | null;
  evening: string[];
};

/** Начало «ночи»: вчера 20:00 по Риге; для вечернего итога — полночь сегодня. */
export function windowStart(now: Date, kind: "daily" | "evening"): Date {
  const today = ymd(now);
  return kind === "evening" ? fromZonedTime(`${today}T00:00:00`, TZ) : fromZonedTime(`${ymd(addRigaDays(now, -1))}T20:00:00`, TZ);
}

/** Сколько действий сделали ИИ и правила сами за окно и сколько это стоило (без решений, которые принял человек). */
export async function aiActivity(from: Date, to: Date): Promise<{ actions: number; costCents: number }> {
  const [union, [cost]] = await Promise.all([
    journalUnion({ from, to, limit: 300 }, to),
    db().select({ c: sql<number>`coalesce(sum(${schema.aiRuns.costCents}), 0)::float8` }).from(schema.aiRuns)
      .where(and(eq(schema.aiRuns.mode, "ai"), gte(schema.aiRuns.createdAt, from), lt(schema.aiRuns.createdAt, to))),
  ]);
  const DONE = new Set(["done", "undo_window", "scheduled", "done_irreversible"]);
  const actions = union.filter((e) => e.source !== "human" && e.origin !== "approval" && e.exec && DONE.has(e.exec.state) && e.at >= from && e.at < to).length;
  return { actions, costCents: Number(cost?.c ?? 0) };
}

const costText = (cents: number) => eur(cents / 100);

export const nightLine = (locale: Locale, n: { actions: number; costCents: number }): string =>
  n.actions === 0 && n.costCents === 0 ? tr(locale, "brief.night.none")
    : tr(locale, "brief.night", { n: pluralL(locale, n.actions, ACTIONS_WORD), cost: costText(n.costCents) });

const clientsWait = (n: number) => `${n} ${pluralRu(n, "клиент ждёт", "клиента ждут", "клиентов ждут")} ответа`;

/** Числа строки-итога: «Получено (01.11–20.11): 12 340 €». У каждого есть существительное или единица и период. */
export function numberLines(d: OwnerLine, locale: Locale = "ru"): string[] {
  const out: string[] = [];
  const lab = (k: keyof typeof NUM_LABELS) => NUM_LABELS[k][locale];
  if (d.received && d.received.value != null) {
    out.push(`${lab("received")} (${d.received.period.label}): ${eurC(d.received.value)}`);
  }
  if (d.altegioEstimate?.value) out.push(`${lab("altegioEstimate")} (${d.altegioEstimate.period.label}): ${eurC(d.altegioEstimate.value)}, ${locale === "lv" ? "novērtējums" : "оценка, не в «Получено»"}`);
  if (d.owed && d.owed.value != null) {
    const o = d.owed as Partial<OwedFull> & { value: number; lateCents: number };
    const who = o.phrase ? ` (${o.phrase})` : "";
    out.push(`${lab("owed")}: ${eurC(o.value)}${who}${o.lateCents > 0 ? `, ${locale === "lv" ? "nokavēts" : "просрочено"} ${eurC(o.lateCents)}` : ""}`);
  }
  if (d.leads && d.leads.value != null) {
    const wait = d.leads.unanswered ?? 0;
    out.push(`${lab("newLeads")} (${d.leads.period.label}): ${locale === "lv" ? String(d.leads.value) : leadsPhrase(d.leads.value)}${wait > 0 && locale === "ru" ? `, ${clientsWait(wait)}` : wait > 0 ? `, ${wait} gaida atbildi` : ""}`);
  }
  if (d.ads && d.ads.spend.value != null) {
    const leads = d.ads.leads.value;
    out.push(`${locale === "lv" ? "Reklāma" : "Реклама"} (${d.ads.spend.period.label}): ${locale === "lv" ? "iztērēts" : "потрачено"} ${eurC(d.ads.spend.value)}${leads != null ? ` → ${locale === "lv" ? `${leads} pieteikumi no reklāmas` : adLeadsPhrase(leads)}` : ""}`);
  }
  if (d.profit && d.profit.value != null) {
    out.push(`${lab("profit")} ≈ (${d.profit.period.label}): ${eurC(d.profit.value)}${d.profit.label ? `. ${d.profit.label[0].toUpperCase()}${d.profit.label.slice(1)}` : ""}`);
  }
  return out;
}

/** Числа для агента `daily_brief`: он вправе называть только их (валидатор). Деньги в центах. */
function factsOf(d: OwnerLine, extra: Record<string, number>): Record<string, number> {
  const f: Record<string, number> = { ...extra };
  if (d.received?.value != null) f["received"] = d.received.value;
  if (d.owed?.value != null) { f["owed"] = d.owed.value; f["owed.late"] = d.owed.lateCents; }
  if (d.leads?.value != null) { f["leads"] = d.leads.value; f["leads.unanswered"] = d.leads.unanswered ?? 0; }
  if (d.ads?.spend.value != null) f["ads.spend"] = d.ads.spend.value;
  if (d.ads?.leads.value != null) f["ads.leads"] = d.ads.leads.value;
  if (d.profit?.value != null) f["profit"] = d.profit.value;
  return f;
}

async function headlineOf(lines: string[], facts: Record<string, number>, now: Date): Promise<string | null> {
  try {
    const { dailyBrief } = await import("../ai");
    const b = await dailyBrief({ kind: "daily", at: now, lines: lines.map((text, i) => ({ key: `n${i}`, text })), facts });
    return b?.headline?.trim() || null;
  } catch { return null; }
}

/** Карточки для брифа: топ-N ленты «Сегодня» (тот же порядок и те же фильтры), без клиента Polar в заголовке. */
async function topCards(s: Session, now: Date, locale: Locale, money: { limitCents: number; pinSet: boolean }): Promise<{ cards: BriefCard[]; total: number; green: number }> {
  const feed = await buildTodayFeed(s, { now });
  const cards = feed.cards.slice(0, BRIEF_MAX_CARDS).map((c): BriefCard => {
    const m = c.model;
    const t = safeTexts({ business: m.business, kind: m.kind, title: m.title }, locale);
    // D11: деньги в пределах лимита решаются в чате (с PIN), если PIN задан; остальное и без PIN — «Открыть».
    const r = chatRoute({ kind: m.kind, amountCents: m.amountCents ?? null, telegramButtons: kindSpec(m.kind).telegramButtons === true, risk: m.risk === "bad" ? "high" : null }, money.limitCents, { manual: m.type === "manual" });
    const open = r.mode === "panel" || (r.mode === "money" && !money.pinSet);
    return { id: c.approvalId, title: t.title, deadline: m.deadlineLabel ?? null, kind: m.kind, business: m.business, yesLabel: t.hidden ? null : m.yesLabel ?? null, openOnly: open };
  });
  return { cards, total: feed.cards.length, green: feed.safe.length };
}

export async function buildBrief(user: User, kind: "daily" | "evening", locale: Locale, now = new Date()): Promise<BriefData> {
  const s = await sessionFromUser(user);
  const from = windowStart(now, kind);
  const [{ cards, total, green }, night, count] = await Promise.all([topCards(s, now, locale, { limitCents: await moneyLimitCents(), pinSet: !!user.tgPinHash }), aiActivity(from, now), decisionsCount(s, { hideUnmet: true })]);
  const decisions = Math.max(total, count);
  if (kind === "evening") {
    const A = schema.approvals;
    const [done] = await db().select({ n: sql<number>`count(*)::int` }).from(A).where(and(eq(A.decidedBy, s.userId), inArray(A.status, ["approved", "rejected"]), gte(A.decidedAt, from), lt(A.decidedAt, now)));
    const evening: string[] = [];
    if (can(s, "finance.read")) evening.push(`${locale === "lv" ? "Saņemts šodien" : "Получено сегодня"}: ${eurC(await revenueCentsOf(s.businesses, from, now))}`);
    evening.push(tr(locale, "evening.done", { n: done?.n ?? 0 }), tr(locale, "evening.waiting", { n: decisions }));
    evening.push(night.actions === 0 && night.costCents === 0 ? tr(locale, "evening.ai.none") : tr(locale, "evening.ai", { actions: pluralL(locale, night.actions, ACTIONS_WORD), cost: costText(night.costCents) }));
    return { kind, locale, headline: null, numbers: [], decisions, cards: [], more: 0, green: 0, night, nightLine: nightLine(locale, night), shadow: null, evening };
  }
  const line = await ownerLine(s, ymd(now));
  const numbers = numberLines(line, locale);
  const sd = await lastShadowDay().catch(() => null);
  // Тень старше двух дней не показываем: «вчера» было бы неправдой.
  const shadow = sd && sd.date >= ymd(addRigaDays(now, -2)) ? shadowLine(sd) : null;
  const headline = await headlineOf([...numbers, nightLine(locale, night)], factsOf(line, { decisions, "night.actions": night.actions, "night.cost": Math.round(night.costCents) }), now);
  return { kind, locale, headline, numbers, decisions, cards, more: Math.max(0, total - cards.length), green, night, nightLine: nightLine(locale, night), shadow, evening: [] };
}
