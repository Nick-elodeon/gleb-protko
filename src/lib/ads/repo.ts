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
import { and, desc, eq, gte, inArray, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { Session } from "../auth";
import { assertCan } from "../auth/can";
import { buildReport, type AdReport, type DailyRow } from "./core";
import { ymd } from "../time";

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

/**
 * Строки уровня объявления (файл Ads Manager). Для разбора и вердиктов; суммы по периоду берите из `adsTotals`.
 * `opts.counted` (B2): только строки, входящие в суммы (`in_totals`). Строки файла за дни, где есть данные API Meta, в них не входят,
 * иначе расход и заявки считаются дважды. `opts.fileOnly`: наоборот, только строки файла, которых нет в суммах (показать отдельно).
 */
export async function loadAdRows(scope: AdsScope, from: string, to: string, opts: { counted?: boolean; fileOnly?: boolean } = {}): Promise<DailyRow[]> {
  if (empty(scope)) return [];
  // `in_detail`: a file row that an API row of the same ad and day shadows is not shown twice (M1-2)
  const extra = opts.fileOnly ? sql` and not ${V.inTotals} and ${V.source} <> 'api'` : opts.counted ? sql` and ${V.inTotals}` : sql``;
  const rows = await db().select().from(V).where(range(scope, from, to, sql`${V.level} = 'ad' and ${V.inDetail} and ${V.platform} <> 'google'${extra}`)).orderBy(V.date).limit(60_000);
  return rows.map((r) => ({
    date: r.date, campaignId: r.campaignId, campaignName: r.campaignName, adsetId: r.adsetId, adId: r.adId ?? "", adName: r.adName, creativeName: r.creativeName,
    spendCents: r.spendCents, impressions: r.impressions, reach: r.reach, clicks: r.clicks, purchases: r.purchases, purchaseValueCents: r.purchaseValueCents,
    leads: r.leads, frequency: r.frequency, business: r.business, currency: r.currency,
  }));
}

/** Rows of the uploaded file that are NOT in the totals (the API covers the same days): shown apart as «из файла, не входит в итог». */
export type FileOnlyBlock = { spendCents: number; leads: number; rows: number };
export type LoadedReport = {
  report: AdReport; from: string; to: string; days: number; freshness: { lastDay: string | null; syncedAt: Date | null; source: "meta" | "manual" | "none" };
  /** B2: file rows left out of `report` because the API already counts those days. */
  fileOnly: FileOnlyBlock;
};

export async function loadAdReport(s: Session, opts: { days?: number; business?: Business | "all"; today?: string } = {}): Promise<LoadedReport> {
  assertAdsRead(s);
  const days = clampDays(opts.days);
  const to = opts.today ?? ymd(new Date()); // Riga calendar day, as the header of the page (was the UTC date)
  const from = dayAdd(to, -(days - 1));
  const scope = adScope(s, opts.business);
  // B2: the report sums only rows that are in the totals; the file rows shadowed by the API are returned apart
  const [rows, fileRows] = await Promise.all([loadAdRows(scope, from, to, { counted: true }), loadAdRows(scope, from, to, { fileOnly: true })]);
  const fileOnly: FileOnlyBlock = { spendCents: fileRows.reduce((a, r) => a + r.spendCents, 0), leads: fileRows.reduce((a, r) => a + r.leads, 0), rows: fileRows.length };
  return { report: buildReport(rows), from, to, days, freshness: await freshness(scope), fileOnly };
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

export async function adsTotals(scope: AdsScope, from: string, to: string, platform?: "meta" | "google"): Promise<AdsTotals> {
  if (empty(scope)) return zero();
  const [r] = await db().select(sums).from(V).where(range(scope, from, to, platform ? and(counted, sql`${V.platform} = ${platform}`) : counted));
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
export async function systemTotals(from: string, to: string, business?: Business, platform?: "meta" | "google"): Promise<AdsTotals> {
  return adsTotals(business ? { biz: [business], unassigned: false } : ALL, from, to, platform);
}

/**
 * B1: platform «results» are not one measure: Meta counts forms and chats, Google counts «conversions» of its own model. They are returned
 * apart and never added up (`leads` of `adsTotals` without a platform is a sum of both: do not show it as «заявки»).
 */
export async function adsTotalsByPlatform(scope: AdsScope, from: string, to: string): Promise<{ meta: AdsTotals; google: AdsTotals }> {
  const [meta, google] = await Promise.all([adsTotals(scope, from, to, "meta"), adsTotals(scope, from, to, "google")]);
  return { meta, google };
}

export async function systemSpendByDay(from: string, to: string): Promise<{ day: string; spendCents: number }[]> {
  return (await adsByDay(ALL, from, to)).map((d) => ({ day: d.day, spendCents: d.spendCents }));
}

/** Расход и заявки бизнеса за день для метрик. API главнее файла (`in_totals`), поэтому один и тот же расход не считается дважды. */
export async function adsDaySummary(business: Business, day: string): Promise<{ spendCents: number; leads: number; metaSpendCents: number; source: "ads" | "campaigns" | "none" }> {
  const meta = sql`${V.platform} = 'meta'`;
  const [r] = await db().select({
    n: sql<number>`count(*)::int`, api: sql<number>`count(*) filter (where ${V.source} = 'api')::int`, spend: sums.spendCents,
    // B1: `leads` are the results of META only (Google «conversions» are another measure); `metaSpendCents` is the matching numerator for a price
    leads: sql<number>`coalesce(sum(${V.leads}) filter (where ${meta}), 0)::int`, metaSpend: sql<number>`coalesce(sum(${V.spendCents}) filter (where ${meta}), 0)::int`,
  }).from(V).where(and(inArray(V.business, [business]), gte(V.date, day), lte(V.date, day), counted));
  if (!r || r.n === 0) return { spendCents: 0, leads: 0, metaSpendCents: 0, source: "none" };
  return { spendCents: r.spend, leads: r.leads, metaSpendCents: r.metaSpend, source: r.api > 0 ? "campaigns" : "ads" };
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

// ------------------------------------------------------------------ M1-1 / M1-2: re-binding, currency

/** Spend (EUR) and days of API rows of campaigns from a date, outside closed months: what a re-binding would move. */
export async function rebindSpend(campaignIds: string[], from: string, closedPeriods: string[]): Promise<Map<string, { spendCents: number; days: number; fxMissingDays: number }>> {
  const out = new Map<string, { spendCents: number; days: number; fxMissingDays: number }>();
  if (!campaignIds.length) return out;
  const rows = await db().select({
    campaignId: V.campaignId, spend: sql<number>`coalesce(sum(${V.spendCents}), 0)::int`, days: sql<number>`count(distinct ${V.date})::int`,
    fx: sql<number>`count(distinct ${V.date}) filter (where ${V.fxMissing})::int`,
  }).from(V).where(and(inArray(V.campaignId, campaignIds), sql`${V.source} = 'api' and ((${V.platform} = 'google' and ${V.level} = 'campaign') or (${V.platform} <> 'google' and ${V.level} = 'ad'))`, gte(V.date, from),
    closedPeriods.length ? sql`to_char(${V.date}, 'YYYY-MM') not in (${sql.join(closedPeriods.map((p) => sql`${p}`), sql`, `)})` : undefined)).groupBy(V.campaignId);
  for (const r of rows) out.set(r.campaignId, { spendCents: r.spend, days: r.days, fxMissingDays: r.fx });
  return out;
}

/** Cabinets of the scope whose rows are out of the sums for want of an exchange rate («нужен курс USD»). */
export async function adsFxBlocked(scope: AdsScope): Promise<{ currency: string; days: number }[]> {
  if (empty(scope)) return [];
  return db().select({ currency: V.nativeCurrency, days: sql<number>`count(distinct ${V.date})::int` }).from(V)
    .where(and(sql`${V.fxMissing}`, scopeCond(scope))).groupBy(V.nativeCurrency).orderBy(V.nativeCurrency);
}

// ------------------------------------------------------------------ M1-3: Meta screen (tree, creatives, day of week)

export type AdLeafRow = {
  campaignId: string; adsetId: string | null; adId: string; business: Business | null; campaignName: string | null; adName: string | null;
  spendCents: number; impressions: number; clicks: number; linkClicks: number; leads: number; days: number; lastDay: string | null; video3s: number; videoThruplay: number; hasVideo: boolean;
};

/** Ad-level sums of the period (Meta only; API rows and file rows not shadowed by an API row). The tree is built from them. */
export async function adsLeafRows(scope: AdsScope, from: string, to: string): Promise<AdLeafRow[]> {
  if (empty(scope)) return [];
  const rows = await db().select({
    campaignId: V.campaignId, adsetId: V.adsetId, adId: sql<string>`${V.adId}`, business: V.business, campaignName: sql<string | null>`max(${V.campaignName})`, adName: sql<string | null>`max(${V.adName})`,
    spendCents: sums.spendCents, impressions: sums.impressions, clicks: sums.clicks, linkClicks: sql<number>`coalesce(sum(${V.linkClicks}), 0)::int`, leads: sums.leads,
    days: sql<number>`count(distinct ${V.date}) filter (where ${V.impressions} > 0 or ${V.spendCents} > 0)::int`, lastDay: sql<string | null>`max(${V.date})::text`,
    video3s: sql<number>`coalesce(sum(${V.video3s}), 0)::int`, videoThruplay: sql<number>`coalesce(sum(${V.videoThruplay}), 0)::int`, hasVideo: sql<boolean>`coalesce(bool_or(${V.video3s} is not null), false)`,
  }).from(V).where(range(scope, from, to, sql`${V.platform} = 'meta' and ${V.level} = 'ad' and ${V.inDetail} and ${V.adId} is not null`))
    .groupBy(V.campaignId, V.adsetId, V.adId, V.business).orderBy(desc(sql`sum(${V.spendCents})`)).limit(5000);
  return rows as AdLeafRow[];
}

/** Daily reach and frequency of campaigns (aux API rows; reach does not add up across days, so the average per day is shown). */
export async function adsFrequency(scope: AdsScope, from: string, to: string): Promise<{ overall: number | null; byCampaign: Map<string, number> }> {
  if (empty(scope)) return { overall: null, byCampaign: new Map() };
  const rows = await db().select({ campaignId: V.campaignId, freq: sql<number | null>`avg(${V.frequency}) filter (where ${V.frequency} > 0)` })
    .from(V).where(range(scope, from, to, sql`${V.platform} = 'meta' and ${V.source} = 'api' and ${V.level} = 'campaign'`)).groupBy(V.campaignId);
  const by = new Map<string, number>();
  let n = 0, s = 0;
  for (const r of rows) if (r.freq != null) { by.set(r.campaignId, Number(r.freq)); s += Number(r.freq); n++; }
  return { overall: n ? s / n : null, byCampaign: by };
}

/** Spend by day of week (0 = Sunday … 6 = Saturday) from the daily rows. */
export async function adsByDow(scope: AdsScope, from: string, to: string): Promise<{ dow: number; spendCents: number; impressions: number; clicks: number; leads: number }[]> {
  if (empty(scope)) return [];
  return db().select({ dow: sql<number>`extract(dow from ${V.date})::int`, ...sums }).from(V)
    .where(range(scope, from, to, sql`${V.platform} = 'meta' and ${counted}`)).groupBy(sql`extract(dow from ${V.date})`).orderBy(sql`extract(dow from ${V.date})`);
}

/** Last day and sync time of the Meta API rows of the scope (the connection strip). */
export async function metaFreshness(scope: AdsScope): Promise<{ apiLastDay: string | null; apiSyncedAt: Date | null; csvLastDay: string | null }> {
  if (empty(scope)) return { apiLastDay: null, apiSyncedAt: null, csvLastDay: null };
  const [r] = await db().select({
    apiLastDay: sql<string | null>`max(${V.date}) filter (where ${V.source} = 'api')::text`, apiSyncedAt: sql<Date | null>`max(${V.syncedAt}) filter (where ${V.source} = 'api')`,
    csvLastDay: sql<string | null>`max(${V.date}) filter (where ${V.source} <> 'api')::text`,
  }).from(V).where(and(scopeCond(scope), sql`${V.platform} = 'meta'`));
  return { apiLastDay: r?.apiLastDay ?? null, apiSyncedAt: r?.apiSyncedAt ? new Date(r.apiSyncedAt) : null, csvLastDay: r?.csvLastDay ?? null };
}

// ------------------------------------------------------------------ M1-5: campaign-day rows for the rule engine (system reader: the engine applies the business scope itself)

export type CampaignDay = { date: string; business: Business | null; platform: string; campaignId: string; campaignName: string; spendCents: number; impressions: number; clicks: number; leads: number };

/** One row per (day, campaign): only rows that take part in the sums (API before file for the same business and day). */
export async function adsCampaignDays(scope: AdsScope, from: string, to: string): Promise<CampaignDay[]> {
  if (empty(scope)) return [];
  const rows = await db().select({
    date: sql<string>`${V.date}::text`, business: V.business, platform: V.platform, campaignId: V.campaignId, campaignName: sql<string>`coalesce(max(${V.campaignName}), ${V.campaignId})`, ...sums,
  }).from(V).where(range(scope, from, to, counted)).groupBy(V.date, V.business, V.platform, V.campaignId).orderBy(V.date).limit(100_000);
  return rows;
}

/** Last day with ad data and the number of campaign days per source, for the «данные устарели» strip. */
export async function adsLastDay(scope: AdsScope, platform?: "meta" | "google"): Promise<{ lastDay: string | null; hasApi: boolean }> {
  if (empty(scope)) return { lastDay: null, hasApi: false };
  const [r] = await db().select({ lastDay: sql<string | null>`max(${V.date})::text`, api: sql<number>`count(*) filter (where ${V.source} = 'api')::int` }).from(V).where(platform ? and(scopeCond(scope), sql`${V.platform} = ${platform}`) : scopeCond(scope));
  return { lastDay: r?.lastDay ?? null, hasApi: (r?.api ?? 0) > 0 };
}

/** M6-6 (R2): spend of the CSV / manual upload (`ads_ad_daily`) per business for one day — the reconciliation reads the raw upload only here. */
export async function csvSpendByBusiness(date: string): Promise<{ business: Business | null; cents: number }[]> {
  const A = schema.adsAdDaily;
  return db().select({ business: A.business, cents: sql<number>`coalesce(sum(${A.spendCents}), 0)::int` }).from(A).where(eq(A.date, date)).groupBy(A.business);
}
