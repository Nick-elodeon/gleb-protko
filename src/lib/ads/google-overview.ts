/**
 * «Реклама → Google → Обзор / кампания / разрезы» (порт уровня раздела Meta из Social Assist). READ ONLY: nothing here writes to a cabinet.
 * Every loader reads ONE business (`biz`): the screens draw each business on its own, sums of two businesses are never made here.
 * Source: `ads_stats_daily` (Google rows of the API sync and of the Google Ads Script; campaign rows are the totals, lower levels the detail),
 * `ads_breakdowns_daily` (device / hour), `ads_keyword_daily` (Quality Score), `ads_search_terms_daily` (terms). Money is in 1/100 of the
 * cabinet currency (the cabinets are in EUR; another currency is reported in `currencies`, never converted silently).
 * Conversions and their value are GOOGLE'S model (conversion actions of the cabinet), not confirmed sales: the screens say so.
 */
import { and, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import type { TermLabel } from "@/lib/db/schema/ads-google";
import { ymd } from "@/lib/time";
import { dayAdd } from "./repo";
import { META_PERIODS, PERIOD_LABEL, resolvePeriod, type MetaPeriod, type Period } from "./meta-view";
import { effectiveLabel } from "./search-terms";
import { conflictsWith } from "./negatives";

// ------------------------------------------------------------------ period

export const G_PERIODS = [...META_PERIODS, "90d", "lastmonth"] as const;
export type GPeriodKey = (typeof G_PERIODS)[number];
export const G_PERIOD_LABEL: Record<GPeriodKey, string> = { ...PERIOD_LABEL, "90d": "90 дней", lastmonth: "Прошлый месяц" };
export type GPeriod = Omit<Period, "key"> & { key: GPeriodKey; label: string };

/** The periods of the Meta screen plus 90 days and the previous calendar month; the comparison window has the same length right before. */
export function resolveGPeriod(p: string | undefined, today = ymd(new Date()), fallback: GPeriodKey = "30d"): GPeriod {
  const key = (G_PERIODS as readonly string[]).includes(p ?? "") ? (p as GPeriodKey) : fallback;
  if ((META_PERIODS as readonly string[]).includes(key)) { const r = resolvePeriod(key as MetaPeriod, today); return { ...r, key, label: G_PERIOD_LABEL[key] }; }
  let from: string, to: string;
  if (key === "90d") { to = today; from = dayAdd(today, -89); }
  else { const first = `${today.slice(0, 8)}01`; to = dayAdd(first, -1); from = `${to.slice(0, 8)}01`; }
  const days = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
  return { key, from, to, prevFrom: dayAdd(from, -days), prevTo: dayAdd(from, -1), days, label: G_PERIOD_LABEL[key] };
}

// ------------------------------------------------------------------ pure metrics

export type GTotals = { spendCents: number; impressions: number; clicks: number; conversions: number; conversionsValueCents: number };
export type GDerived = { ctr: number | null; cpcCents: number | null; convRate: number | null; cpaCents: number | null; roas: number | null; cpmCents: number | null };
export const zeroTotals = (): GTotals => ({ spendCents: 0, impressions: 0, clicks: 0, conversions: 0, conversionsValueCents: 0 });

export function derive(t: GTotals): GDerived {
  return {
    ctr: t.impressions > 0 ? t.clicks / t.impressions : null,
    cpcCents: t.clicks > 0 ? t.spendCents / t.clicks : null,
    convRate: t.clicks > 0 ? t.conversions / t.clicks : null,
    cpaCents: t.conversions > 0 ? t.spendCents / t.conversions : null,
    roas: t.spendCents > 0 && t.conversionsValueCents > 0 ? t.conversionsValueCents / t.spendCents : null,
    cpmCents: t.impressions > 0 ? (t.spendCents / t.impressions) * 1000 : null,
  };
}

/** Relative change (0.12 = +12 %); null when the previous value is 0 or missing. */
export const change = (cur: number | null, prev: number | null | undefined): number | null => (cur == null || prev == null || prev === 0 ? null : (cur - prev) / prev);

export type DayPoint = GTotals & { day: string };
/** Every day of the window, missing days as zeros (a gap in the feed is visible as zeros and listed in `missingDays`). */
export function fillDays(rows: DayPoint[], from: string, to: string): DayPoint[] {
  const by = new Map(rows.map((r) => [r.day, r]));
  const out: DayPoint[] = [];
  for (let d = from; d <= to; d = dayAdd(d, 1)) out.push(by.get(d) ?? { day: d, ...zeroTotals() });
  return out;
}

export type FunnelStep = { key: "impressions" | "clicks" | "conversions"; label: string; value: number; ofStart: number | null; ofPrev: number | null };
export function funnel(t: GTotals): FunnelStep[] {
  const steps: [FunnelStep["key"], string, number][] = [["impressions", "Показы", t.impressions], ["clicks", "Клики", t.clicks], ["conversions", "Конверсии Google", t.conversions]];
  return steps.map(([key, label, value], i) => ({ key, label, value, ofStart: t.impressions > 0 ? value / t.impressions : null, ofPrev: i === 0 ? null : steps[i - 1][2] > 0 ? value / steps[i - 1][2] : null }));
}

// ------------------------------------------------------------------ queries (one business)

const S = () => schema.adsStatsDaily;
const sums = () => ({
  spendCents: sql<number>`coalesce(sum(${S().spendCents}), 0)::int`,
  impressions: sql<number>`coalesce(sum(${S().impressions}), 0)::int`,
  clicks: sql<number>`coalesce(sum(${S().clicks}), 0)::int`,
  conversions: sql<number>`coalesce(sum(${S().conversions}), 0)::float`,
  conversionsValueCents: sql<number>`coalesce(sum(${S().conversionsValueCents}), 0)::float`,
});
const campaignRows = (biz: Business, from: string, to: string) => and(eq(S().platform, "google"), eq(S().source, "api"), eq(S().level, "campaign"), eq(S().business, biz), gte(S().date, from), lte(S().date, to));

export async function totalsOf(biz: Business, from: string, to: string): Promise<GTotals> {
  const [r] = await db().select(sums()).from(S()).where(campaignRows(biz, from, to));
  return r ? { ...r, conversionsValueCents: Math.round(r.conversionsValueCents) } : zeroTotals();
}

export async function seriesOf(biz: Business, from: string, to: string): Promise<DayPoint[]> {
  const rows = await db().select({ day: sql<string>`${S().date}::text`, ...sums() }).from(S()).where(campaignRows(biz, from, to)).groupBy(S().date).orderBy(S().date);
  return fillDays(rows.map((r) => ({ ...r, conversionsValueCents: Math.round(r.conversionsValueCents) })), from, to);
}

export type ShareStats = { searchIs: number | null; budgetLostIs: number | null; rankLostIs: number | null; topImpPct: number | null; absTopImpPct: number | null };
const shareSql = () => ({
  searchIs: sql<number | null>`(sum(${S().searchIs} * ${S().impressions}) filter (where ${S().searchIs} is not null))::float / nullif(sum(${S().impressions}) filter (where ${S().searchIs} is not null), 0)`,
  budgetLostIs: sql<number | null>`(sum(${S().searchBudgetLostIs} * ${S().impressions}) filter (where ${S().searchBudgetLostIs} is not null))::float / nullif(sum(${S().impressions}) filter (where ${S().searchBudgetLostIs} is not null), 0)`,
  rankLostIs: sql<number | null>`(sum(${S().searchRankLostIs} * ${S().impressions}) filter (where ${S().searchRankLostIs} is not null))::float / nullif(sum(${S().impressions}) filter (where ${S().searchRankLostIs} is not null), 0)`,
  topImpPct: sql<number | null>`(sum(${S().topImpPct} * ${S().impressions}) filter (where ${S().topImpPct} is not null))::float / nullif(sum(${S().impressions}) filter (where ${S().topImpPct} is not null), 0)`,
  absTopImpPct: sql<number | null>`(sum(${S().absTopImpPct} * ${S().impressions}) filter (where ${S().absTopImpPct} is not null))::float / nullif(sum(${S().impressions}) filter (where ${S().absTopImpPct} is not null), 0)`,
});

export type CampaignSummary = GTotals & ShareStats & {
  externalId: string; objectId: string | null; name: string; status: string | null; channelType: string | null; bidStrategy: string | null;
  budgetDailyCents: number | null; prev: GTotals; crmLeads: number; shareOfSpend: number | null;
};

/** Campaigns of one business with this and the previous period (a campaign with spend only before is listed too: it stopped). */
export async function campaignsOf(biz: Business, period: Pick<Period, "from" | "to" | "prevFrom" | "prevTo">, crmBy: Map<string, number> = new Map()): Promise<CampaignSummary[]> {
  const cur = await db().select({ id: S().objectExternalId, ...sums(), ...shareSql() }).from(S()).where(campaignRows(biz, period.from, period.to)).groupBy(S().objectExternalId);
  const prev = await db().select({ id: S().objectExternalId, ...sums() }).from(S()).where(campaignRows(biz, period.prevFrom, period.prevTo)).groupBy(S().objectExternalId);
  const ids = [...new Set([...cur.map((r) => r.id), ...prev.map((r) => r.id)])];
  if (!ids.length) return [];
  const O = schema.adsObjects;
  const objs = new Map((await db().select().from(O).where(and(eq(O.platform, "google"), eq(O.level, "campaign"), inArray(O.externalId, ids)))).map((o) => [o.externalId, o]));
  const prevBy = new Map(prev.map((r) => [r.id, { spendCents: r.spendCents, impressions: r.impressions, clicks: r.clicks, conversions: r.conversions, conversionsValueCents: Math.round(r.conversionsValueCents) }]));
  const curBy = new Map(cur.map((r) => [r.id, r]));
  const total = cur.reduce((a, r) => a + r.spendCents, 0);
  return ids.map((id) => {
    const o = objs.get(id), c = curBy.get(id);
    const t: GTotals = c ? { spendCents: c.spendCents, impressions: c.impressions, clicks: c.clicks, conversions: c.conversions, conversionsValueCents: Math.round(c.conversionsValueCents) } : zeroTotals();
    return {
      ...t, externalId: id, objectId: o?.id ?? null, name: o?.name || id, status: o?.status ?? null, channelType: o?.objective ?? null, bidStrategy: o?.bidStrategy ?? null,
      budgetDailyCents: o?.budgetDailyCents ?? null, prev: prevBy.get(id) ?? zeroTotals(), crmLeads: crmBy.get(id) ?? 0, shareOfSpend: total > 0 ? t.spendCents / total : null,
      searchIs: c?.searchIs ?? null, budgetLostIs: c?.budgetLostIs ?? null, rankLostIs: c?.rankLostIs ?? null, topImpPct: c?.topImpPct ?? null, absTopImpPct: c?.absTopImpPct ?? null,
    };
  }).sort((a, b) => b.spendCents - a.spendCents || b.prev.spendCents - a.prev.spendCents || a.name.localeCompare(b.name));
}

export async function shareOf(biz: Business, from: string, to: string): Promise<ShareStats> {
  const [r] = await db().select(shareSql()).from(S()).where(campaignRows(biz, from, to));
  return r ?? { searchIs: null, budgetLostIs: null, rankLostIs: null, topImpPct: null, absTopImpPct: null };
}

export type FeedInfo = { lastDay: string | null; firstDay: string | null; missingDays: string[]; currencies: string[] };
/** Days of the window without any Google campaign row of the business (a gap of the feed, or simply no spend that day). */
export async function feedInfo(biz: Business, from: string, to: string, today = ymd(new Date())): Promise<FeedInfo> {
  const rows = await db().select({ day: sql<string>`${S().date}::text`, cur: sql<string>`max(${S().currency})` }).from(S()).where(campaignRows(biz, from, to)).groupBy(S().date);
  const [all] = await db().select({ last: sql<string | null>`max(${S().date})::text`, first: sql<string | null>`min(${S().date})::text` }).from(S()).where(and(eq(S().platform, "google"), eq(S().level, "campaign"), eq(S().business, biz)));
  const have = new Set(rows.map((r) => r.day));
  const missing: string[] = [];
  const start = all?.first && all.first > from ? all.first : from;
  for (let d = start; d <= to && d <= today; d = dayAdd(d, 1)) if (!have.has(d)) missing.push(d);
  return { lastDay: all?.last ?? null, firstDay: all?.first ?? null, missingDays: all?.first ? missing : [], currencies: [...new Set(rows.map((r) => r.cur).filter(Boolean))] };
}

/** CRM deals that name a Google campaign of the business (counts only, by campaign). */
export async function crmByCampaign(biz: Business, from: string, to: string): Promise<Map<string, number>> {
  const { crmLeadsForMeta } = await import("./meta-view");
  const names = await db().select({ id: schema.adsObjects.externalId, name: schema.adsObjects.name }).from(schema.adsObjects)
    .where(and(eq(schema.adsObjects.platform, "google"), eq(schema.adsObjects.level, "campaign"), eq(schema.adsObjects.business, biz)));
  return (await crmLeadsForMeta([biz], from, to, names)).byCampaign;
}

// ------------------------------------------------------------------ overview

export type GoogleOverview = {
  business: Business; period: GPeriod; compare: boolean;
  totals: GTotals; prev: GTotals | null; derived: GDerived; prevDerived: GDerived | null;
  series: DayPoint[]; prevSeries: DayPoint[] | null;
  campaigns: CampaignSummary[]; share: ShareStats; feed: FeedInfo; crmLeads: number;
  quality: QualitySummary; terms: TermsSummary;
};

export async function loadGoogleOverview(biz: Business, q: { p?: string; cmp?: string }, today = ymd(new Date())): Promise<GoogleOverview> {
  const period = resolveGPeriod(q.p, today);
  const compare = q.cmp !== "off";
  const crm = await crmByCampaign(biz, period.from, period.to);
  const [totals, prev, series, prevSeries, campaigns, share, feed, quality, terms] = await Promise.all([
    totalsOf(biz, period.from, period.to), compare ? totalsOf(biz, period.prevFrom, period.prevTo) : Promise.resolve(null),
    seriesOf(biz, period.from, period.to), compare ? seriesOf(biz, period.prevFrom, period.prevTo) : Promise.resolve(null),
    campaignsOf(biz, period, crm), shareOf(biz, period.from, period.to), feedInfo(biz, period.from, period.to, today),
    qualitySummary(biz, period.to), termsSummary(biz, period.from, period.to),
  ]);
  return {
    business: biz, period, compare, totals, prev, derived: derive(totals), prevDerived: prev ? derive(prev) : null, series, prevSeries, campaigns, share, feed,
    crmLeads: [...crm.values()].reduce((a, b) => a + b, 0), quality, terms,
  };
}

// ------------------------------------------------------------------ Quality Score

export type QualitySummary = { keywords: number; withScore: number; avgScore: number | null; low: number; lowSpendCents: number; below: { ctr: number; relevance: number; landing: number } };
/** The latest Quality Score of each keyword (last 14 days of the feed), weighted by its spend of the last 30 days. */
export async function qualitySummary(biz: Business, to: string): Promise<QualitySummary> {
  const K = schema.adsKeywordDaily;
  const rows = await db().select().from(K).where(and(eq(K.business, biz), gte(K.date, dayAdd(to, -14)), lte(K.date, to))).orderBy(desc(K.date)).limit(20_000);
  const latest = new Map<string, (typeof rows)[number]>();
  for (const r of rows) if (!latest.has(r.objectExternalId)) latest.set(r.objectExternalId, r);
  const spend = new Map((await db().select({ id: S().objectExternalId, s: sql<number>`sum(${S().spendCents})::int` }).from(S())
    .where(and(eq(S().platform, "google"), eq(S().level, "keyword"), eq(S().business, biz), gte(S().date, dayAdd(to, -29)), lte(S().date, to))).groupBy(S().objectExternalId)).map((r) => [r.id, r.s]));
  let w = 0, ws = 0, low = 0, lowSpend = 0, withScore = 0;
  const below = { ctr: 0, relevance: 0, landing: 0 };
  for (const [id, r] of latest) {
    if (r.qualityScore == null) continue;
    withScore++;
    const sp = spend.get(id) ?? 0;
    w += sp > 0 ? sp : 1; ws += r.qualityScore * (sp > 0 ? sp : 1);
    if (r.qualityScore <= 5) { low++; lowSpend += sp; }
    if (r.qsCtr === "BELOW_AVERAGE") below.ctr++;
    if (r.qsAdRelevance === "BELOW_AVERAGE") below.relevance++;
    if (r.qsLanding === "BELOW_AVERAGE") below.landing++;
  }
  return { keywords: latest.size, withScore, avgScore: w > 0 ? ws / w : null, low, lowSpendCents: lowSpend, below };
}

// ------------------------------------------------------------------ search terms and «add as negative» suggestions

export type TermsSummary = { terms: number; costCents: number; wasteCostCents: number; wasteTerms: number; irrelevantCostCents: number };
export const WASTE_CLICKS = 15;

export type SuggestInput = { term: string; clicks: number; costCents: number; conversions: number; crmLeads: number; label: TermLabel | null; labelBy: "human" | "ai" | null; added: boolean };
export type NegativeSuggestion = { state: "suggest" | "blocked"; text: string; matchType: "EXACT" | "PHRASE"; reason: string; conflicts: string[] } | null;

/**
 * Pure: should this search term become a negative keyword? Only a suggestion: the change goes through «Подготовить решение»
 * (approval, emergency stop, test mode). Never for a term that brought a Google conversion or a CRM lead, a term a person marked
 * relevant, or a term that is already a keyword / negative. A negative that would cut an active keyword of the business is BLOCKED.
 */
export function suggestNegative(t: SuggestInput, ctx: { protectedKeywords: string[]; cpaCents: number | null }): NegativeSuggestion {
  if (t.added || t.conversions > 0 || t.crmLeads > 0) return null;
  if (t.label === "relevant" && t.labelBy === "human") return null;
  const text = t.term.trim().replace(/\s+/gu, " ");
  if (!text) return null;
  let reason: string | null = null;
  if (t.label === "irrelevant" && t.costCents > 0) reason = t.labelBy === "human" ? "вы отметили запрос как нерелевантный" : "запрос похож на нерелевантный (автометка)";
  else if (t.clicks >= WASTE_CLICKS) reason = `${t.clicks} кликов без конверсий и заявок`;
  else if (ctx.cpaCents != null && ctx.cpaCents > 0 && t.costCents >= ctx.cpaCents && t.clicks >= 3) reason = "потрачено больше средней цены конверсии, конверсий нет";
  if (!reason) return null;
  if (text.length > 80) return { state: "blocked", text, matchType: "EXACT", reason: `${reason}; запрос длиннее 80 знаков — минус-слово задайте короче вручную`, conflicts: [] };
  const conflicts = conflictsWith(text, ctx.protectedKeywords);
  if (conflicts.length) return { state: "blocked", text, matchType: "EXACT", reason: `${reason}, но минус-слово отрежет активные ключи`, conflicts: conflicts.slice(0, 3) };
  return { state: "suggest", text, matchType: "EXACT", reason, conflicts: [] };
}

export async function termsSummary(biz: Business, from: string, to: string): Promise<TermsSummary> {
  const T = schema.adsSearchTermsDaily;
  const rows = await db().select({
    term: T.searchTerm, cost: sql<number>`sum(${T.costCents})::int`, clicks: sql<number>`sum(${T.clicks})::int`, conv: sql<number>`sum(${T.conversions})::float`, crm: sql<number>`sum(${T.crmLeads})::int`,
    human: sql<string | null>`max(${T.humanLabel})`, ai: sql<string | null>`max(${T.aiLabel})`,
  }).from(T).where(and(eq(T.business, biz), gte(T.date, from), lte(T.date, to))).groupBy(T.searchTerm).limit(20_000);
  let cost = 0, waste = 0, wasteN = 0, irr = 0;
  for (const r of rows) {
    cost += r.cost;
    if (r.conv === 0 && r.crm === 0 && r.clicks >= WASTE_CLICKS) { waste += r.cost; wasteN++; }
    if (effectiveLabel({ humanLabel: r.human as TermLabel | null, aiLabel: r.ai as TermLabel | null }) === "irrelevant" && r.conv === 0) irr += r.cost;
  }
  return { terms: rows.length, costCents: cost, wasteCostCents: waste, wasteTerms: wasteN, irrelevantCostCents: irr };
}

export type CampaignTerm = SuggestInput & { impressions: number; matchedKeyword: string; matchType: string | null; sourceView: string; adGroupId: string; suggestion: NegativeSuggestion };

export async function campaignTerms(biz: Business, campaignId: string | null, from: string, to: string, ctx: { protectedKeywords: string[]; cpaCents: number | null }, limit = 300): Promise<CampaignTerm[]> {
  const T = schema.adsSearchTermsDaily;
  const rows = await db().select({
    term: T.searchTerm, adGroupId: sql<string>`max(${T.adGroupExternalId})`, matched: sql<string>`max(${T.matchedKeyword})`, matchType: sql<string | null>`max(${T.matchType})`, view: sql<string>`max(${T.sourceView})`,
    clicks: sql<number>`sum(${T.clicks})::int`, impressions: sql<number>`sum(${T.impressions})::int`, cost: sql<number>`sum(${T.costCents})::int`, conv: sql<number>`sum(${T.conversions})::float`, crm: sql<number>`sum(${T.crmLeads})::int`,
    human: sql<string | null>`max(${T.humanLabel})`, ai: sql<string | null>`max(${T.aiLabel})`, added: sql<boolean>`bool_or(${T.termStatus} in ('ADDED','EXCLUDED'))`,
  }).from(T).where(and(eq(T.business, biz), campaignId ? eq(T.campaignExternalId, campaignId) : undefined, gte(T.date, from), lte(T.date, to)))
    .groupBy(T.searchTerm).orderBy(desc(sql`sum(${T.costCents})`)).limit(limit);
  return rows.map((r) => {
    const label = effectiveLabel({ humanLabel: r.human as TermLabel | null, aiLabel: r.ai as TermLabel | null });
    const base: SuggestInput = { term: r.term, clicks: r.clicks, costCents: r.cost, conversions: r.conv, crmLeads: r.crm, label, labelBy: r.human ? "human" : r.ai ? "ai" : null, added: !!r.added };
    return { ...base, impressions: r.impressions, matchedKeyword: r.matched ?? "", matchType: r.matchType, sourceView: r.view, adGroupId: r.adGroupId ?? "", suggestion: suggestNegative(base, ctx) };
  });
}

// ------------------------------------------------------------------ campaign page

export type KeywordRow = GTotals & {
  id: string; text: string; matchType: string | null; status: string | null;
  qs: number | null; qsCtr: string | null; qsRelevance: string | null; qsLanding: string | null; cpcBidCents: number | null; qsDate: string | null;
};
export type AdGroupRow = GTotals & { id: string; name: string; status: string | null; keywords: KeywordRow[] };
export type CampaignDetail = {
  business: Business; period: GPeriod; campaign: CampaignSummary; series: DayPoint[]; prevSeries: DayPoint[];
  adGroups: AdGroupRow[]; assetGroups: (GTotals & { id: string; name: string })[]; terms: CampaignTerm[]; derived: GDerived; prevDerived: GDerived;
};

export async function loadCampaignDetail(biz: Business, campaignId: string, q: { p?: string }, today = ymd(new Date())): Promise<CampaignDetail | null> {
  const period = resolveGPeriod(q.p, today);
  const O = schema.adsObjects;
  const [obj] = await db().select().from(O).where(and(eq(O.platform, "google"), eq(O.level, "campaign"), eq(O.externalId, campaignId)));
  if (!obj || obj.business !== biz) return null;
  const crm = await crmByCampaign(biz, period.from, period.to);
  const camp = (await campaignsOf(biz, period, crm)).find((c) => c.externalId === campaignId) ?? {
    ...zeroTotals(), ...{ searchIs: null, budgetLostIs: null, rankLostIs: null, topImpPct: null, absTopImpPct: null }, externalId: campaignId, objectId: obj.id, name: obj.name || campaignId, status: obj.status,
    channelType: obj.objective, bidStrategy: obj.bidStrategy, budgetDailyCents: obj.budgetDailyCents, prev: zeroTotals(), crmLeads: 0, shareOfSpend: null,
  };
  const daily = async (from: string, to: string) => {
    const rows = await db().select({ day: sql<string>`${S().date}::text`, ...sums() }).from(S())
      .where(and(campaignRows(biz, from, to), eq(S().objectExternalId, campaignId))).groupBy(S().date).orderBy(S().date);
    return fillDays(rows.map((r) => ({ ...r, conversionsValueCents: Math.round(r.conversionsValueCents) })), from, to);
  };
  const lower = (level: "ad_group" | "keyword" | "asset_group") => db().select({ id: S().objectExternalId, ...sums() }).from(S())
    .where(and(eq(S().platform, "google"), eq(S().source, "api"), eq(S().level, level), eq(S().business, biz), eq(S().campaignExternalId, campaignId), gte(S().date, period.from), lte(S().date, period.to)))
    .groupBy(S().objectExternalId);
  const [series, prevSeries, groups, kws, assets] = await Promise.all([daily(period.from, period.to), daily(period.prevFrom, period.prevTo), lower("ad_group"), lower("keyword"), lower("asset_group")]);
  const ids = [...groups.map((g) => g.id), ...kws.map((k) => k.id), ...assets.map((a) => a.id)];
  const objs = new Map<string, typeof O.$inferSelect>();
  for (let i = 0; i < ids.length; i += 800) for (const o of await db().select().from(O).where(and(eq(O.platform, "google"), inArray(O.externalId, ids.slice(i, i + 800))))) objs.set(`${o.level}:${o.externalId}`, o);
  const K = schema.adsKeywordDaily;
  const qsRows = kws.length ? await db().select().from(K).where(and(eq(K.business, biz), eq(K.campaignExternalId, campaignId), gte(K.date, dayAdd(period.to, -14)))).orderBy(desc(K.date)) : [];
  const qsBy = new Map<string, (typeof qsRows)[number]>();
  for (const r of qsRows) if (!qsBy.has(r.objectExternalId)) qsBy.set(r.objectExternalId, r);
  const tot = (r: { spendCents: number; impressions: number; clicks: number; conversions: number; conversionsValueCents: number }): GTotals => ({ spendCents: r.spendCents, impressions: r.impressions, clicks: r.clicks, conversions: r.conversions, conversionsValueCents: Math.round(r.conversionsValueCents) });
  const groupMap = new Map<string, AdGroupRow>();
  for (const g of groups) { const o = objs.get(`ad_group:${g.id}`); groupMap.set(g.id, { ...tot(g), id: g.id, name: o?.name || g.id, status: o?.status ?? null, keywords: [] }); }
  for (const k of kws) {
    const o = objs.get(`keyword:${k.id}`), q = qsBy.get(k.id);
    const gid = o?.parentExternalId ?? k.id.split("~")[0];
    const row: KeywordRow = {
      ...tot(k), id: k.id, text: o?.keywordText ?? q?.keywordText ?? (o?.name || k.id), matchType: o?.matchType ?? q?.matchType ?? null, status: o?.status ?? null,
      qs: q?.qualityScore ?? null, qsCtr: q?.qsCtr ?? null, qsRelevance: q?.qsAdRelevance ?? null, qsLanding: q?.qsLanding ?? null, cpcBidCents: q?.cpcBidCents ?? null, qsDate: q?.date ? String(q.date) : null,
    };
    if (!groupMap.has(gid)) groupMap.set(gid, { ...zeroTotals(), id: gid, name: objs.get(`ad_group:${gid}`)?.name || gid, status: null, keywords: [] });
    groupMap.get(gid)!.keywords.push(row);
  }
  const adGroups = [...groupMap.values()].sort((a, b) => b.spendCents - a.spendCents);
  for (const g of adGroups) g.keywords.sort((a, b) => b.spendCents - a.spendCents || b.clicks - a.clicks);
  const { protectedKeywords } = await import("./negatives");
  const cpa = derive(camp).cpaCents;
  const terms = await campaignTerms(biz, campaignId, period.from, period.to, { protectedKeywords: await protectedKeywords(biz), cpaCents: cpa });
  return {
    business: biz, period, campaign: camp, series, prevSeries, adGroups,
    assetGroups: assets.map((a) => ({ ...tot(a), id: a.id, name: objs.get(`asset_group:${a.id}`)?.name || a.id })).sort((a, b) => b.spendCents - a.spendCents),
    terms, derived: derive(camp), prevDerived: derive(camp.prev),
  };
}

// ------------------------------------------------------------------ breakdowns (day of week, hour, device)

export type SliceRow = GTotals & { value: string; days?: number };
export type Breakdowns = { dow: SliceRow[]; hour: SliceRow[]; device: SliceRow[]; heat: { dow: number; hour: number; spendCents: number; clicks: number; conversions: number }[]; hasScriptBreakdowns: boolean };

/** Day of week comes from the daily campaign rows (always there); hour and device from `ads_breakdowns_daily` (API sync or the updated script). */
export async function loadBreakdowns(biz: Business, from: string, to: string): Promise<Breakdowns> {
  const dowRows = await db().select({ dow: sql<number>`extract(isodow from ${S().date})::int`, days: sql<number>`count(distinct ${S().date})::int`, ...sums() }).from(S())
    .where(campaignRows(biz, from, to)).groupBy(sql`extract(isodow from ${S().date})`);
  const H = schema.adsBreakdownsDaily;
  const by = async (dim: "hour" | "device") => db().select({
    value: H.value, spendCents: sql<number>`sum(${H.spendCents})::int`, impressions: sql<number>`sum(${H.impressions})::int`, clicks: sql<number>`sum(${H.clicks})::int`, conversions: sql<number>`sum(${H.leads})::float`,
  }).from(H).where(and(eq(H.platform, "google"), eq(H.business, biz), eq(H.dimension, dim), gte(H.date, from), lte(H.date, to))).groupBy(H.value);
  const [hour, device] = await Promise.all([by("hour"), by("device")]);
  const heat = await db().select({ dow: sql<number>`extract(isodow from ${H.date})::int`, hour: sql<number>`${H.value}::int`, spendCents: sql<number>`sum(${H.spendCents})::int`, clicks: sql<number>`sum(${H.clicks})::int`, conversions: sql<number>`sum(${H.leads})::float` })
    .from(H).where(and(eq(H.platform, "google"), eq(H.business, biz), eq(H.dimension, "hour"), gte(H.date, from), lte(H.date, to), sql`${H.value} ~ '^[0-9]{1,2}$'`)).groupBy(sql`extract(isodow from ${H.date})`, H.value);
  const fullHours: SliceRow[] = Array.from({ length: 24 }, (_, h) => {
    const r = hour.find((x) => Number(x.value) === h);
    return { value: String(h).padStart(2, "0"), spendCents: r?.spendCents ?? 0, impressions: r?.impressions ?? 0, clicks: r?.clicks ?? 0, conversions: r?.conversions ?? 0, conversionsValueCents: 0 };
  });
  const dow: SliceRow[] = [1, 2, 3, 4, 5, 6, 7].map((d) => {
    const r = dowRows.find((x) => x.dow === d);
    return { value: String(d), days: r?.days ?? 0, spendCents: r?.spendCents ?? 0, impressions: r?.impressions ?? 0, clicks: r?.clicks ?? 0, conversions: r?.conversions ?? 0, conversionsValueCents: Math.round(r?.conversionsValueCents ?? 0) };
  });
  return {
    dow, hour: hour.length ? fullHours : [], device: device.map((d) => ({ ...d, conversionsValueCents: 0 })).sort((a, b) => b.spendCents - a.spendCents),
    heat, hasScriptBreakdowns: hour.length > 0 || device.length > 0,
  };
}

export const DOW_RU: Record<string, string> = { "1": "Пн", "2": "Вт", "3": "Ср", "4": "Чт", "5": "Пт", "6": "Сб", "7": "Вс" };
export const DEVICE_RU: Record<string, string> = { MOBILE: "Телефон", DESKTOP: "Компьютер", TABLET: "Планшет", CONNECTED_TV: "ТВ", OTHER: "Другое", UNKNOWN: "Не определено" };

/** Business of a Google campaign (null: unknown campaign or not bound to a business). */
export async function campaignBusiness(campaignId: string): Promise<Business | null> {
  const O = schema.adsObjects;
  const [o] = await db().select({ b: O.business }).from(O).where(and(eq(O.platform, "google"), eq(O.level, "campaign"), eq(O.externalId, campaignId)));
  return o?.b ?? null;
}
