/**
 * Рекламные данные уровня объявления: чтение по области (бизнес пользователя), привязка кампаний к брендам, свежесть.
 * Кампании без бренда видят только те, у кого есть оба бизнеса (владелец, управляющий): они отвечают за распределение.
 */
import { and, desc, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { Session } from "../auth";
import { UserError } from "../crm/errors";
import { userActor, withTx, mutate } from "../mutate";
import { buildReport, type AdReport, type DailyRow } from "./core";

const T = schema.adsAdDaily;

export const PERIODS = [7, 30, 90] as const;
export const clampDays = (n: unknown): 7 | 30 | 90 => ((PERIODS as readonly number[]).includes(Number(n)) ? Number(n) as 7 | 30 | 90 : 30);

const dayAdd = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Бизнесы, чьи строки видит сессия, и видны ли «нераспределённые». */
export function adScope(s: Pick<Session, "businesses">, only?: Business | "all"): { biz: Business[]; unassigned: boolean } {
  const mine = s.businesses;
  const biz = only && only !== "all" ? mine.filter((b) => b === only) : [...mine];
  return { biz, unassigned: mine.length >= 2 && (!only || only === "all") };
}

export async function loadAdRows(scope: { biz: Business[]; unassigned: boolean }, from: string, to: string): Promise<DailyRow[]> {
  if (!scope.biz.length && !scope.unassigned) return [];
  const where = and(gte(T.date, from), lte(T.date, to), or(scope.biz.length ? inArray(T.business, scope.biz) : undefined, scope.unassigned ? isNull(T.business) : undefined));
  const rows = await db().select().from(T).where(where).orderBy(T.date).limit(60_000);
  return rows.map((r) => ({
    date: r.date, campaignId: r.campaignId, campaignName: r.campaignName, adsetId: r.adsetId, adId: r.adId, adName: r.adName, creativeName: r.creativeName,
    spendCents: r.spendCents, impressions: r.impressions, reach: r.reach, clicks: r.clicks, purchases: r.purchases, purchaseValueCents: r.purchaseValueCents,
    leads: r.leads, frequency: r.frequency, business: r.business, currency: r.currency,
  }));
}

export type LoadedReport = { report: AdReport; from: string; to: string; days: number; freshness: { lastDay: string | null; syncedAt: Date | null; source: "meta" | "manual" | "none" } };

export async function loadAdReport(s: Pick<Session, "businesses">, opts: { days?: number; business?: Business | "all"; today?: string } = {}): Promise<LoadedReport> {
  const days = clampDays(opts.days);
  const to = opts.today ?? new Date().toISOString().slice(0, 10);
  const from = dayAdd(to, -(days - 1));
  const scope = adScope(s, opts.business);
  const rows = await loadAdRows(scope, from, to);
  return { report: buildReport(rows), from, to, days, freshness: await freshness(scope) };
}

export async function freshness(scope: { biz: Business[]; unassigned: boolean }): Promise<LoadedReport["freshness"]> {
  if (!scope.biz.length && !scope.unassigned) return { lastDay: null, syncedAt: null, source: "none" };
  const where = or(scope.biz.length ? inArray(T.business, scope.biz) : undefined, scope.unassigned ? isNull(T.business) : undefined);
  const [r] = await db().select({ lastDay: sql<string | null>`max(${T.date})`, syncedAt: sql<Date | null>`max(${T.syncedAt})`, manual: sql<number>`count(*) filter (where ${T.accountId} = 'manual')::int`, n: sql<number>`count(*)::int` }).from(T).where(where);
  if (!r || r.n === 0) return { lastDay: null, syncedAt: null, source: "none" };
  return { lastDay: r.lastDay, syncedAt: r.syncedAt ? new Date(r.syncedAt) : null, source: r.manual === r.n ? "manual" : "meta" };
}

/** Есть ли вообще данные уровня объявления (для пустого состояния и для переключателя вкладки). */
export async function hasAdData(scope: { biz: Business[]; unassigned: boolean }): Promise<boolean> {
  return (await freshness(scope)).source !== "none";
}

/**
 * Привязать кампанию к бренду (или снять привязку). Не угадывается по имени: решает человек.
 * Только владелец/управляющий с обоими бизнесами; запись в журнал.
 */
export async function assignCampaign(s: Pick<Session, "businesses" | "userId" | "role">, campaignId: string, business: Business | null): Promise<number> {
  if (s.businesses.length < 2 || (s.role !== "owner" && s.role !== "manager")) throw new UserError("Привязывать кампании к брендам могут владелец и управляющий.", 403);
  if (business && !s.businesses.includes(business)) throw new UserError("Нет доступа к этому бренду.", 403);
  if (!campaignId || campaignId.length > 200) throw new UserError("Не указана кампания.");
  return withTx(async (tx) => {
    const res = await tx.update(T).set({ business }).where(eq(T.campaignId, campaignId)).returning({ id: T.id });
    if (res.length) await mutate(tx, { entityType: "ads_campaign", entityId: campaignId, action: "update", actor: userActor(s.userId), changes: { business: [null, business] } });
    return res.length;
  });
}

/** Последние кампании без бренда, для блока «Нераспределённые». */
export async function unassignedCampaigns(limit = 50) {
  return db().select({ campaignId: T.campaignId, name: sql<string>`max(${T.campaignName})`, spendCents: sql<number>`sum(${T.spendCents})::int`, lastDay: sql<string>`max(${T.date})` })
    .from(T).where(isNull(T.business)).groupBy(T.campaignId).orderBy(desc(sql`sum(${T.spendCents})`)).limit(limit);
}
export { dayAdd };

/**
 * Расход и заявки бизнеса за день для метрик. Берётся отчёт по объявлениям, а если за этот день его нет — отчёт по кампаниям
 * (`ad_insights_daily`): так один и тот же расход не считается дважды.
 */
export async function adsDaySummary(business: Business, day: string): Promise<{ spendCents: number; leads: number; source: "ads" | "campaigns" | "none" }> {
  const [a] = await db().select({ n: sql<number>`count(*)::int`, spend: sql<number>`coalesce(sum(${T.spendCents}), 0)::int`, leads: sql<number>`coalesce(sum(${T.leads}), 0)::int` })
    .from(T).where(and(eq(T.business, business), eq(T.date, day)));
  if (a.n > 0) return { spendCents: a.spend, leads: a.leads, source: "ads" };
  const I = schema.adInsightsDaily;
  const [c] = await db().select({ n: sql<number>`count(*)::int`, spend: sql<number>`coalesce(sum(${I.spend}), 0)::float`, leads: sql<number>`coalesce(sum(${I.leads} + ${I.messages}), 0)::int` })
    .from(I).where(and(eq(I.business, business), eq(I.day, day)));
  if (c.n > 0) return { spendCents: Math.round(c.spend * 100), leads: c.leads, source: "campaigns" };
  return { spendCents: 0, leads: 0, source: "none" };
}
