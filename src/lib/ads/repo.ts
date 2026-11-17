/**
 * ЕДИНАЯ ТОЧКА ЧТЕНИЯ рекламных данных (M0-4, MARKETING-PLAN §5.3). Всё читается из представления `ads_daily_v`:
 * API-синк (`ad_insights_daily`, уровень кампании) и загрузка из файла (`ads_ad_daily`, уровень объявления).
 * Для одного бизнеса и дня API главнее файла: строка файла помечена `in_totals = false` и в суммы не входит, поэтому расход не
 * считается дважды. Построчная детализация по объявлениям (`loadAdRows`) читает и такие строки: это разбивка, а не добавка к сумме.
 *
 * Права проверяются ДО запроса: функции с сессией (`loadAdReport`, `adsOverview`) сначала требуют `ads.read`, область (бизнесы,
 * «нераспределённые») задаётся только сессией. Системные функции без сессии (`systemTotals`, `adsDaySummary`) для метрик,
 * дайджестов и воркера: они не отдаются в интерфейс как есть.
 * Ни `metrics.ts`, ни `overview.ts`, ни страницы не читают `ad_insights_daily` и `ads_ad_daily` напрямую (тест `ads-repo.test.ts`).
 */
import { and, desc, gte, inArray, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { Session } from "../auth";
import { assertCan } from "../auth/can";
import { buildReport, type AdReport, type DailyRow } from "./core";

const V = schema.adsDailyV;

export const PERIODS = [7, 30, 90] as const;
export const clampDays = (n: unknown): 7 | 30 | 90 => ((PERIODS as readonly number[]).includes(Number(n)) ? Number(n) as 7 | 30 | 90 : 30);
export const dayAdd = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export type AdsScope = { biz: Business[]; unassigned: boolean };

/** Бизнесы, чьи строки видит сессия, и видны ли «нераспределённые» (только у тех, у кого оба бизнеса). */
export function adScope(s: Pick<Session, "businesses">, only?: Business | "all"): AdsScope {
  const mine = s.businesses;
  const biz = only && only !== "all" ? mine.filter((b) => b === only) : [...mine];
  return { biz, unassigned: mine.length >= 2 && (!only || only === "all") };
}

/** Права до запросов: деньги рекламы — `ads.read` (владелец, менеджер). */
export function assertAdsRead(s: Session): void {
  assertCan(s, "ads.read", {}, "Рекламные расходы видят владелец и менеджер.");
}

const scopeCond = (scope: AdsScope): SQL | undefined => or(scope.biz.length ? inArray(V.business, scope.biz) : undefined, scope.unassigned ? isNull(V.business) : undefined);
const empty = (scope: AdsScope) => !scope.biz.length && !scope.unassigned;
const range = (scope: AdsScope, from: string, to: string, extra?: SQL): SQL | undefined => and(gte(V.date, from), lte(V.date, to), scopeCond(scope), extra);
/** Только строки, входящие в суммы (API главнее файла для того же бизнеса и дня). */
const counted = sql`${V.inTotals}`;

// ------------------------------------------------------------------ ad level (drill-down, analysis)

/** Строки уровня объявления (файл Ads Manager). Для разбора и вердиктов; суммы по периоду берите из `adsTotals`. */
export async function loadAdRows(scope: AdsScope, from: string, to: string): Promise<DailyRow[]> {
  if (empty(scope)) return [];
  const rows = await db().select().from(V).where(range(scope, from, to, sql`${V.level} = 'ad'`)).orderBy(V.date).limit(60_000);
  return rows.map((r) => ({
    date: r.date, campaignId: r.campaignId, campaignName: r.campaignName, adsetId: r.adsetId, adId: r.adId ?? "", adName: r.adName, creativeName: r.creativeName,
    spendCents: r.spendCents, impressions: r.impressions, reach: r.reach, clicks: r.clicks, purchases: r.purchases, purchaseValueCents: r.purchaseValueCents,
    leads: r.leads, frequency: r.frequency, business: r.business, currency: r.currency,
  }));
}

export type LoadedReport = { report: AdReport; from: string; to: string; days: number; freshness: { lastDay: string | null; syncedAt: Date | null; source: "meta" | "manual" | "none" } };

export async function loadAdReport(s: Session, opts: { days?: number; business?: Business | "all"; today?: string } = {}): Promise<LoadedReport> {
  assertAdsRead(s);
  const days = clampDays(opts.days);
  const to = opts.today ?? new Date().toISOString().slice(0, 10);
  const from = dayAdd(to, -(days - 1));
  const scope = adScope(s, opts.business);
  const rows = await loadAdRows(scope, from, to);
  return { report: buildReport(rows), from, to, days, freshness: await freshness(scope) };
}

export async function freshness(scope: AdsScope): Promise<LoadedReport["freshness"]> {
  if (empty(scope)) return { lastDay: null, syncedAt: null, source: "none" };
  const [r] = await db().select({
    lastDay: sql<string | null>`max(${V.date})`, syncedAt: sql<Date | null>`max(${V.syncedAt})`,
    manual: sql<number>`count(*) filter (where ${V.source} = 'csv' and ${V.accountId} = 'manual')::int`, n: sql<number>`count(*)::int`,
  }).from(V).where(scopeCond(scope));
  if (!r || r.n === 0) return { lastDay: null, syncedAt: null, source: "none" };
  return { lastDay: r.lastDay, syncedAt: r.syncedAt ? new Date(r.syncedAt) : null, source: r.manual === r.n ? "manual" : "meta" };
}

/** Есть ли вообще данные (для пустого состояния и переключателя вкладки). */
export async function hasAdData(scope: AdsScope): Promise<boolean> {
  return (await freshness(scope)).source !== "none";
}

// ------------------------------------------------------------------ totals (one number for «Обзор», «Реклама», «Сводка»)

export type AdsTotals = { spendCents: number; impressions: number; clicks: number; leads: number };
const zero = (): AdsTotals => ({ spendCents: 0, impressions: 0, clicks: 0, leads: 0 });
const sums = {
  spendCents: sql<number>`coalesce(sum(${V.spendCents}), 0)::int`,
  impressions: sql<number>`coalesce(sum(${V.impressions}), 0)::int`,
  clicks: sql<number>`coalesce(sum(${V.clicks}), 0)::int`,
  leads: sql<number>`coalesce(sum(${V.leads}), 0)::int`,
};

export async function adsTotals(scope: AdsScope, from: string, to: string): Promise<AdsTotals> {
  if (empty(scope)) return zero();
  const [r] = await db().select(sums).from(V).where(range(scope, from, to, counted));
  return r ?? zero();
}

/** Итоги по бизнесам и отдельно «не распределено» (для вида «Оба»). Только входящие в суммы строки. */
export async function adsTotalsByBusiness(scope: AdsScope, from: string, to: string): Promise<{ byBusiness: Record<Business, AdsTotals>; unassigned: AdsTotals }> {
  const out = { byBusiness: { polar: zero(), homestory: zero() } as Record<Business, AdsTotals>, unassigned: zero() };
  if (empty(scope)) return out;
  const rows = await db().select({ business: V.business, ...sums }).from(V).where(range(scope, from, to, counted)).groupBy(V.business);
  for (const r of rows) { const { business, ...t } = r; if (business) out.byBusiness[business] = t; else out.unassigned = t; }
  return out;
}

export type CampaignTotals = AdsTotals & { campaignId: string; name: string; business: Business | null };
export async function adsCampaigns(scope: AdsScope, from: string, to: string, limit = 100): Promise<CampaignTotals[]> {
  if (empty(scope)) return [];
  return db().select({ campaignId: V.campaignId, name: sql<string>`coalesce(max(${V.campaignName}), ${V.campaignId})`, business: V.business, ...sums })
    .from(V).where(range(scope, from, to, counted)).groupBy(V.campaignId, V.business).orderBy(desc(sql`sum(${V.spendCents})`)).limit(limit);
}

export async function adsByDay(scope: AdsScope, from: string, to: string): Promise<{ day: string; spendCents: number; leads: number }[]> {
  if (empty(scope)) return [];
  return db().select({ day: sql<string>`${V.date}::text`, spendCents: sums.spendCents, leads: sums.leads })
    .from(V).where(range(scope, from, to, counted)).groupBy(V.date).orderBy(V.date);
}

// ------------------------------------------------------------------ system readers (no session: metrics, digests, worker)

const ALL: AdsScope = { biz: ["polar", "homestory"], unassigned: true };

/** Расход за период всех бизнесов (метрики и дайджесты). `to` включительно. */
export async function systemTotals(from: string, to: string, business?: Business): Promise<AdsTotals> {
  return adsTotals(business ? { biz: [business], unassigned: false } : ALL, from, to);
}

export async function systemSpendByDay(from: string, to: string): Promise<{ day: string; spendCents: number }[]> {
  return (await adsByDay(ALL, from, to)).map((d) => ({ day: d.day, spendCents: d.spendCents }));
}

/** Расход и заявки бизнеса за день для метрик. API главнее файла (`in_totals`), поэтому один и тот же расход не считается дважды. */
export async function adsDaySummary(business: Business, day: string): Promise<{ spendCents: number; leads: number; source: "ads" | "campaigns" | "none" }> {
  const [r] = await db().select({ n: sql<number>`count(*)::int`, api: sql<number>`count(*) filter (where ${V.source} = 'api')::int`, spend: sums.spendCents, leads: sums.leads })
    .from(V).where(and(inArray(V.business, [business]), gte(V.date, day), lte(V.date, day), counted));
  if (!r || r.n === 0) return { spendCents: 0, leads: 0, source: "none" };
  return { spendCents: r.spend, leads: r.leads, source: r.api > 0 ? "campaigns" : "ads" };
}

/** Последние кампании без бизнеса, для блока «Нераспределённые». */
export async function unassignedCampaigns(limit = 50) {
  return db().select({ campaignId: V.campaignId, name: sql<string>`max(${V.campaignName})`, spendCents: sql<number>`sum(${V.spendCents})::int`, lastDay: sql<string>`max(${V.date})` })
    .from(V).where(isNull(V.business)).groupBy(V.campaignId).orderBy(desc(sql`sum(${V.spendCents})`)).limit(limit);
}

/** Последний день данных по каждому бизнесу (правила Автопилота: «нет свежих данных», недельный анализ). */
export async function adsLastDayByBusiness(): Promise<{ business: Business; last: string }[]> {
  const rows = await db().select({ business: V.business, last: sql<string>`max(${V.date})::text` }).from(V).groupBy(V.business);
  return rows.flatMap((r) => (r.business ? [{ business: r.business, last: r.last }] : []));
}
