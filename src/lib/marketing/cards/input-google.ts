/** Google part of `RuleInput` (M2-5): terms with labels, campaign facts, ads, hours, Auto-Apply. Reads only our tables, no network. */
import { and, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { db, schema } from "../../db";
import type { Business } from "../../db/schema";
import { dayShift } from "../period";
import type { GoogleRuleInput } from "./types";

export async function loadGoogleRuleInput(business: Business, today: string): Promise<GoogleRuleInput | undefined> {
  const accounts = await db().select({ id: schema.adAccounts.externalId, meta: schema.adAccounts.meta }).from(schema.adAccounts).where(and(eq(schema.adAccounts.platform, "google"), eq(schema.adAccounts.syncEnabled, true)));
  if (!accounts.length) return undefined;
  const yesterday = dayShift(today, -1), from30 = dayShift(today, -30), from14 = dayShift(today, -14), from56 = dayShift(today, -56);
  const T = schema.adsSearchTermsDaily, S = schema.adsStatsDaily, O = schema.adsObjects;

  const termRows = await db().select({
    term: T.searchTerm, campaignId: T.campaignExternalId, matched: sql<string>`max(${T.matchedKeyword})`,
    clicks: sql<number>`sum(${T.clicks})::int`, impressions: sql<number>`sum(${T.impressions})::int`, cost: sql<number>`sum(${T.costCents})::int`, conv: sql<number>`sum(${T.conversions})::float`, crm: sql<number>`sum(${T.crmLeads})::int`,
    // human > dictionary > AI on the AGGREGATE too: `max(coalesce(...))` let an AI «unsure»/«relevant» of a newer day beat the human's «irrelevant»
    label: sql<string | null>`coalesce(max(${T.humanLabel}), max(${T.aiLabel}))`, reason: sql<string | null>`case when max(${T.humanLabel}) is not null then 'ваша метка' else max(${T.aiReason}) end`,
    added: sql<boolean>`bool_or(${T.termStatus} in ('ADDED','EXCLUDED'))`,
  }).from(T).where(and(eq(T.business, business), gte(T.date, from30), lte(T.date, yesterday))).groupBy(T.searchTerm, T.campaignExternalId);

  const camps = await db().select().from(O).where(and(eq(O.platform, "google"), eq(O.business, business), eq(O.level, "campaign"), isNull(O.removedAt)));
  const names = new Map(camps.map((c) => [c.externalId, c.name]));
  const campStats = await db().select({
    id: S.objectExternalId, conv30: sql<number>`coalesce(sum(case when ${S.date} >= ${from30} then ${S.conversions} end), 0)::float`,
    days14: sql<number>`count(distinct case when ${S.date} >= ${from14} and (${S.spendCents} > 0 or ${S.impressions} > 0) then ${S.date} end)::int`,
    spend14: sql<number>`coalesce(sum(case when ${S.date} >= ${from14} then ${S.spendCents} end), 0)::int`,
    lost: sql<number | null>`avg(case when ${S.date} >= ${from14} then ${S.searchBudgetLostIs} end)::float`, rank: sql<number | null>`avg(case when ${S.date} >= ${from14} then ${S.searchRankLostIs} end)::float`,
    first: sql<string | null>`min(${S.date})::text`,
  }).from(S).where(and(eq(S.platform, "google"), eq(S.level, "campaign"), eq(S.business, business), gte(S.date, from56), lte(S.date, yesterday))).groupBy(S.objectExternalId);
  const cs = new Map(campStats.map((c) => [c.id, c]));
  const broad = await db().select({ c: O.campaignExternalId, n: sql<number>`count(*)::int` }).from(O).where(and(eq(O.platform, "google"), eq(O.business, business), eq(O.level, "keyword"), eq(O.matchType, "BROAD"), eq(O.status, "ENABLED"), isNull(O.removedAt))).groupBy(O.campaignExternalId);
  const broadBy = new Map(broad.map((b) => [b.c ?? "", b.n]));

  const adObjs = await db().select({ id: O.externalId, name: O.name, group: O.parentExternalId, campaign: O.campaignExternalId }).from(O).where(and(eq(O.platform, "google"), eq(O.business, business), eq(O.level, "ad"), isNull(O.removedAt)));
  const adStats = adObjs.length ? await db().select({ id: S.objectExternalId, impressions: sql<number>`sum(${S.impressions})::int`, clicks: sql<number>`sum(${S.clicks})::int` }).from(S)
    .where(and(eq(S.platform, "google"), eq(S.level, "ad"), inArray(S.objectExternalId, adObjs.map((a) => a.id)), gte(S.date, from30), lte(S.date, yesterday))).groupBy(S.objectExternalId) : [];
  const adBy = new Map(adStats.map((a) => [a.id, a]));

  const H = schema.adsBreakdownsDaily;
  const hours = await db().select({ date: sql<string>`${H.date}::text`, value: H.value, campaignId: H.campaignExternalId, spend: sql<number>`sum(${H.spendCents})::int`, clicks: sql<number>`sum(${H.clicks})::int`, conv: sql<number>`sum(${H.leads})::int` }).from(H)
    .where(and(eq(H.platform, "google"), eq(H.dimension, "hour"), eq(H.business, business), gte(H.date, from56), lte(H.date, yesterday))).groupBy(H.date, H.value, H.campaignExternalId);

  const rec = await db().select({ type: schema.googleRecommendations.type, obj: schema.googleRecommendations.objectExternalId, reason: schema.googleRecommendations.reason }).from(schema.googleRecommendations)
    .where(and(eq(schema.googleRecommendations.business, business), eq(schema.googleRecommendations.ourVerdict, "ignore"))).orderBy(sql`${schema.googleRecommendations.fetchedAt} desc`).limit(20);

  const first = campStats.map((c) => c.first).filter((x): x is string => !!x).sort()[0];
  // A7 is per ACCOUNT: only accounts that hold a campaign of this business count (a HomeStory cabinet's Auto-Apply is not Polar's card)
  const mineAcc = new Set(camps.map((c) => c.accountId));
  const auto = accounts.filter((a) => mineAcc.has(a.id)).map((a) => (a.meta as { autoApply?: { on?: boolean; types?: string[] } } | null)?.autoApply).find((x) => x?.on);
  const hasCampaigns = camps.length > 0;
  return {
    terms: termRows.map((r) => ({ term: r.term, campaignId: r.campaignId, campaignName: names.get(r.campaignId) ?? r.campaignId, matchedKeyword: r.matched ?? "", clicks: r.clicks, impressions: r.impressions, costCents: r.cost, conversions: r.conv, crmLeads: r.crm, label: (r.label as "relevant" | "irrelevant" | "unsure" | null) ?? null, reason: r.reason, added: !!r.added })),
    campaigns: camps.map((c) => { const s = cs.get(c.externalId); return { id: c.externalId, name: c.name, channelType: c.objective ?? null, bidStrategy: c.bidStrategy ?? null, conversions30d: Math.round(s?.conv30 ?? 0), days14: s?.days14 ?? 0, spend14Cents: s?.spend14 ?? 0, budgetLostIs14: s?.lost ?? null, rankLostIs14: s?.rank ?? null, broadKeywords: broadBy.get(c.externalId) ?? 0 }; }),
    ads: adObjs.map((a) => ({ campaignId: a.campaign ?? "", adGroupId: a.group ?? "", adId: a.id, adName: a.name || a.id, impressions: adBy.get(a.id)?.impressions ?? 0, clicks: adBy.get(a.id)?.clicks ?? 0 })).filter((a) => a.adGroupId),
    hours: hours.map((h) => ({ date: h.date, hour: Number(h.value) || 0, spendCents: h.spend, clicks: h.clicks, conversions: h.conv, campaignId: h.campaignId })),
    dataDays: first ? Math.max(0, Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`)) / 86_400_000)) : 0,
    autoApply: hasCampaigns && auto ? { on: true, types: auto.types ?? [] } : null,
    ignoredRecommendations: rec.map((r) => ({ type: r.type, campaignId: r.obj, reason: r.reason })),
  };
}
