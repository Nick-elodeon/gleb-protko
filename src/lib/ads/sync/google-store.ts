/**
 * Writes of the Google sync (M2-2). Idempotent: the same window written twice gives the same rows. `business` is set once on insert
 * (from the binding of the campaign) and changes only through a re-binding (`binding.ts`), never by a re-sync, so a closed month stays.
 * Money is the cabinet's currency in 1/100; the view `ads_daily_v` converts to EUR. Rows of the levels below `campaign` are DETAIL
 * (the view keeps them out of the sums), campaign rows are the totals (they include Performance Max, which has nothing below).
 */
import { and, eq, gte, inArray, lt, lte, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { AdAccount, Business } from "@/lib/db/schema";
import { resolveBusiness, type BindingContext } from "../binding";
import { parseCampaignName } from "../naming";
import type { ProviderBreakdown, ProviderStat } from "../providers/types";
import type { ProviderNegative, ProviderQuality, ProviderRecommendation, ProviderSearchTerm } from "../providers/google";
import { classifyRecommendation } from "../google-recommendations";

const chunks = <T>(a: T[], n = 400): T[][] => { const o: T[][] = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o; };

/** Stats name objects the structure pass has not listed (removed objects keep history): a placeholder keeps their names in the screens. */
export async function ensureGoogleObjects(account: AdAccount, stats: ProviderStat[], ctx: BindingContext): Promise<void> {
  const camp = new Map<string, string>();
  const rows = new Map<string, typeof schema.adsObjects.$inferInsert>();
  for (const s of stats) if (s.names?.campaign) camp.set(s.campaignExternalId, s.names.campaign); else if (!camp.has(s.campaignExternalId)) camp.set(s.campaignExternalId, "");
  const mk = (level: "campaign" | "ad_group" | "ad" | "keyword" | "asset_group", externalId: string, name: string, parent: string | null, campaign: string, extra: Partial<typeof schema.adsObjects.$inferInsert> = {}) => {
    const cname = camp.get(campaign) ?? "";
    const r = resolveBusiness({ externalId: campaign, name: cname }, ctx.rules, account.defaultBusiness);
    const n = parseCampaignName(cname);
    rows.set(`${level}:${externalId}`, { platform: "google", accountId: account.externalId, level, externalId, parentExternalId: parent, campaignExternalId: campaign, business: r.business, bindingSource: r.source, name, lang: n.lang, intent: n.goal, namingOk: n.namingOk, ...extra });
  };
  for (const [id, name] of camp) mk("campaign", id, name, null, id);
  for (const s of stats) {
    if (s.level === "campaign") continue;
    const nm = s.names ?? {};
    if (s.level === "ad_group") mk("ad_group", s.objectExternalId, nm.adset ?? "", s.campaignExternalId, s.campaignExternalId);
    else if (s.level === "ad") mk("ad", s.objectExternalId, nm.ad ?? "", s.adsetExternalId ?? null, s.campaignExternalId);
    else if (s.level === "keyword") mk("keyword", s.objectExternalId, nm.ad ?? "", s.adsetExternalId ?? null, s.campaignExternalId, { keywordText: nm.ad ?? null });
    else if (s.level === "asset_group") mk("asset_group", s.objectExternalId, nm.ad ?? "", s.campaignExternalId, s.campaignExternalId);
  }
  const t = schema.adsObjects;
  for (const part of chunks([...rows.values()], 300)) if (part.length)
    await db().insert(t).values(part).onConflictDoUpdate({ target: [t.platform, t.externalId, t.level], set: { name: sql`case when ${t.name} = '' then excluded.name else ${t.name} end` } });
}

export async function upsertGoogleStats(account: AdAccount, stats: ProviderStat[], business: Map<string, Business | null>, now = new Date()): Promise<number> {
  const t = schema.adsStatsDaily;
  const uniq = new Map<string, ProviderStat>();
  for (const s of stats) uniq.set(`${s.level}|${s.objectExternalId}|${s.date}`, s);
  let n = 0;
  for (const part of chunks([...uniq.values()], 300)) {
    const rows = part.map((s) => ({
      platform: "google" as const, accountId: account.externalId, level: s.level, objectExternalId: s.objectExternalId, campaignExternalId: s.campaignExternalId,
      business: business.get(s.campaignExternalId) ?? null, date: s.date, source: "api" as const, spendCents: s.spendCents, currency: s.currency,
      impressions: s.impressions, clicks: s.clicks, linkClicks: s.clicks, platformResults: Math.round(s.conversions ?? 0), leads: 0, messages: 0, purchases: 0, purchaseValueCents: 0,
      invalidClicks: s.invalidClicks ?? null, conversions: s.conversions ?? null, conversionsValueCents: s.conversionsValueCents ?? null,
      searchIs: s.searchIs ?? null, searchBudgetLostIs: s.searchBudgetLostIs ?? null, searchRankLostIs: s.searchRankLostIs ?? null, topImpPct: s.topImpPct ?? null, absTopImpPct: s.absTopImpPct ?? null,
      actions: {}, syncedAt: now,
    }));
    if (!rows.length) continue;
    await db().insert(t).values(rows).onConflictDoUpdate({
      target: [t.platform, t.level, t.objectExternalId, t.date, t.source],
      // `business` is deliberately absent: a re-sync (even of a closed month) never re-labels history
      set: {
        campaignExternalId: sql`excluded.campaign_external_id`, spendCents: sql`excluded.spend_cents`, currency: sql`excluded.currency`, impressions: sql`excluded.impressions`, clicks: sql`excluded.clicks`,
        linkClicks: sql`excluded.link_clicks`, platformResults: sql`excluded.platform_results`, invalidClicks: sql`excluded.invalid_clicks`, conversions: sql`excluded.conversions`,
        conversionsValueCents: sql`excluded.conversions_value_cents`, searchIs: sql`excluded.search_is`, searchBudgetLostIs: sql`excluded.search_budget_lost_is`, searchRankLostIs: sql`excluded.search_rank_lost_is`,
        topImpPct: sql`excluded.top_imp_pct`, absTopImpPct: sql`excluded.abs_top_imp_pct`, syncedAt: sql`excluded.synced_at`,
      },
    });
    n += rows.length;
  }
  return n;
}

/** After a COMPLETE pass of a window and level: API rows Google no longer returns (the value became zero) go; closed months stay. */
export async function pruneGoogleStats(account: AdAccount, level: ProviderStat["level"], from: string, to: string, stats: ProviderStat[], closed: string[]): Promise<number> {
  const t = schema.adsStatsDaily;
  const keep = new Set(stats.filter((s) => s.level === level).map((s) => `${s.objectExternalId}|${s.date}`));
  const existing = await db().select({ id: t.id, obj: t.objectExternalId, date: t.date }).from(t)
    .where(and(eq(t.platform, "google"), eq(t.accountId, account.externalId), eq(t.source, "api"), eq(t.level, level), gte(t.date, from), lte(t.date, to)));
  const drop = existing.filter((r) => !keep.has(`${r.obj}|${r.date}`) && !closed.includes(String(r.date).slice(0, 7))).map((r) => r.id);
  for (const part of chunks(drop, 500)) if (part.length) await db().delete(t).where(inArray(t.id, part));
  return drop.length;
}

export async function upsertGoogleBreakdowns(account: AdAccount, rows: ProviderBreakdown[], business: Map<string, Business | null>, now = new Date()): Promise<number> {
  const t = schema.adsBreakdownsDaily;
  const uniq = new Map<string, ProviderBreakdown>();
  for (const r of rows) {
    const k = `${r.objectExternalId}|${r.date}|${r.dimension}|${r.value}`, ex = uniq.get(k);
    uniq.set(k, ex ? { ...ex, spendCents: ex.spendCents + r.spendCents, impressions: ex.impressions + r.impressions, clicks: ex.clicks + r.clicks, leads: ex.leads + r.leads } : r);
  }
  let n = 0;
  for (const part of chunks([...uniq.values()], 400)) {
    const vals = part.map((r) => ({
      platform: "google" as const, accountId: account.externalId, level: "campaign" as const, objectExternalId: r.objectExternalId, campaignExternalId: r.campaignExternalId,
      business: business.get(r.campaignExternalId) ?? null, date: r.date, dimension: r.dimension, value: r.value, currency: r.currency, spendCents: r.spendCents,
      impressions: r.impressions, reach: r.reach, clicks: r.clicks, leads: r.leads, syncedAt: now,
    }));
    if (!vals.length) continue;
    await db().insert(t).values(vals).onConflictDoUpdate({
      target: [t.platform, t.level, t.objectExternalId, t.date, t.dimension, t.value],
      set: { currency: sql`excluded.currency`, spendCents: sql`excluded.spend_cents`, impressions: sql`excluded.impressions`, clicks: sql`excluded.clicks`, leads: sql`excluded.leads`, syncedAt: sql`excluded.synced_at` },
    });
    n += vals.length;
  }
  return n;
}

export async function upsertSearchTerms(account: AdAccount, terms: ProviderSearchTerm[], business: Map<string, Business | null>, now = new Date()): Promise<number> {
  const t = schema.adsSearchTermsDaily;
  const uniq = new Map<string, ProviderSearchTerm>();
  for (const x of terms) {
    const k = `${x.campaignExternalId}|${x.adGroupExternalId}|${x.date}|${x.term}|${x.matchedKeyword}`, ex = uniq.get(k);
    uniq.set(k, ex ? { ...ex, clicks: ex.clicks + x.clicks, impressions: ex.impressions + x.impressions, costCents: ex.costCents + x.costCents, conversions: ex.conversions + x.conversions } : x);
  }
  let n = 0;
  for (const part of chunks([...uniq.values()], 400)) {
    const vals = part.map((x) => ({
      accountId: account.externalId, campaignExternalId: x.campaignExternalId, adGroupExternalId: x.adGroupExternalId, business: business.get(x.campaignExternalId) ?? null, date: x.date,
      searchTerm: x.term.slice(0, 300), matchedKeyword: x.matchedKeyword.slice(0, 300), matchType: x.matchType, sourceView: x.view, termStatus: x.status, clicks: x.clicks, impressions: x.impressions,
      costCents: x.costCents, currency: account.currency, conversions: x.conversions, syncedAt: now,
    }));
    if (!vals.length) continue;
    // the labels (ai_label / human_label) and crm_leads are NOT overwritten by a re-sync
    await db().insert(t).values(vals).onConflictDoUpdate({
      target: [t.accountId, t.campaignExternalId, t.adGroupExternalId, t.date, t.searchTerm, t.matchedKeyword],
      set: { matchType: sql`excluded.match_type`, termStatus: sql`excluded.term_status`, clicks: sql`excluded.clicks`, impressions: sql`excluded.impressions`, costCents: sql`excluded.cost_cents`, currency: sql`excluded.currency`, conversions: sql`excluded.conversions`, syncedAt: sql`excluded.synced_at` },
    });
    n += vals.length;
  }
  return n;
}

/** Terms older than `days` go (they can hold personal data typed by a stranger). */
export async function pruneSearchTerms(account: AdAccount, today: string, days = 90): Promise<number> {
  const cut = new Date(Date.parse(`${today}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
  const r = await db().delete(schema.adsSearchTermsDaily).where(and(eq(schema.adsSearchTermsDaily.accountId, account.externalId), lt(schema.adsSearchTermsDaily.date, cut))).returning({ id: schema.adsSearchTermsDaily.id });
  return r.length;
}

export async function upsertKeywordQuality(account: AdAccount, rows: ProviderQuality[], business: Map<string, Business | null>, day: string, now = new Date()): Promise<number> {
  const t = schema.adsKeywordDaily;
  let n = 0;
  for (const part of chunks(rows, 400)) {
    const vals = part.map((q) => ({
      accountId: account.externalId, business: business.get(q.campaignExternalId) ?? null, campaignExternalId: q.campaignExternalId, adGroupExternalId: q.adGroupExternalId,
      objectExternalId: q.keywordExternalId, keywordText: q.text, matchType: q.matchType, date: day, qualityScore: q.qualityScore, qsCtr: q.ctr, qsAdRelevance: q.adRelevance, qsLanding: q.landing, cpcBidCents: q.cpcBidCents, syncedAt: now,
    }));
    if (!vals.length) continue;
    await db().insert(t).values(vals).onConflictDoUpdate({
      target: [t.accountId, t.objectExternalId, t.date],
      set: { keywordText: sql`excluded.keyword_text`, matchType: sql`excluded.match_type`, qualityScore: sql`excluded.quality_score`, qsCtr: sql`excluded.qs_ctr`, qsAdRelevance: sql`excluded.qs_ad_relevance`, qsLanding: sql`excluded.qs_landing`, cpcBidCents: sql`excluded.cpc_bid_cents`, syncedAt: sql`excluded.synced_at` },
    });
    n += vals.length;
  }
  return n;
}

/**
 * What the ACCOUNT has (`source=google`, `applied`). Current state, not history: `business` follows the campaign's binding on every pass. Rows of the covered levels that this pass did not see are removed; the panel's own
 * proposals (`proposed`, other sources) are never touched.
 */
export async function replaceNegatives(account: AdAccount, levels: ("ad_group" | "campaign" | "shared_set")[], negs: ProviderNegative[], business: Map<string, Business | null>, now = new Date()): Promise<number> {
  const t = schema.adsNegatives;
  const uniq = new Map<string, ProviderNegative>();
  for (const x of negs) uniq.set(`${x.level}|${x.targetExternalId}|${x.text.toLowerCase()}|${x.matchType}`, x);
  let n = 0;
  for (const part of chunks([...uniq.values()], 400)) {
    const vals = part.map((x) => ({
      business: x.level === "shared_set" ? (account.defaultBusiness ?? null) : business.get(x.campaignExternalId) ?? null, platform: "google", accountId: account.externalId, level: x.level,
      targetExternalId: x.targetExternalId, text: x.text, matchType: x.matchType.toLowerCase(), status: "applied" as const, source: "google" as const,
      attachedCampaigns: x.attachedCampaigns ?? [], setName: x.setName ?? null, syncedAt: now,
    }));
    if (!vals.length) continue;
    await db().insert(t).values(vals).onConflictDoUpdate({ target: [t.accountId, t.level, t.targetExternalId, t.text, t.matchType], set: { business: sql`excluded.business`, status: "applied", source: "google", attachedCampaigns: sql`excluded.attached_campaigns`, setName: sql`excluded.set_name`, syncedAt: sql`excluded.synced_at` } });
    n += vals.length;
  }
  await db().delete(t).where(and(eq(t.accountId, account.externalId), eq(t.source, "google"), inArray(t.level, levels), lt(t.syncedAt, now)));
  return n;
}

const sigOf = (r: ProviderRecommendation) => `${r.type}|${r.campaignExternalId}|${r.adGroupExternalId}|${String((r.payload.keyword as { text?: string } | null)?.text ?? "")}`;

export async function upsertRecommendations(account: AdAccount, recs: ProviderRecommendation[], business: Map<string, Business | null>, o: { conversions30d: number; now?: Date }): Promise<number> {
  const t = schema.googleRecommendations, now = o.now ?? new Date();
  let n = 0;
  for (const r of recs) {
    const v = classifyRecommendation(r.type, r.payload, { conversions30d: o.conversions30d });
    const biz = business.get(r.campaignExternalId) ?? account.defaultBusiness ?? null;
    await db().insert(t).values({
      business: biz, accountId: account.externalId, objectExternalId: r.adGroupExternalId || r.campaignExternalId, resourceName: r.resourceName, type: r.type, payload: r.payload, signature: sigOf(r),
      ourVerdict: v.verdict, reason: v.reason, fetchedAt: now, expiresAt: new Date(now.getTime() + 7 * 86_400_000),
    }).onConflictDoUpdate({ target: [t.accountId, t.signature], set: { business: sql`excluded.business`, resourceName: sql`excluded.resource_name`, payload: sql`excluded.payload`, ourVerdict: sql`excluded.our_verdict`, reason: sql`excluded.reason`, fetchedAt: sql`excluded.fetched_at`, expiresAt: sql`excluded.expires_at` } });
    n++;
  }
  // a recommendation Google no longer offers (applied or dismissed in the cabinet) disappears
  await db().delete(t).where(and(eq(t.accountId, account.externalId), lt(t.fetchedAt, now)));
  return n;
}

export const campaignBusinessIds = async (account: AdAccount, ids: string[], bc: BindingContext, names: Map<string, string> = new Map()): Promise<Map<string, Business | null>> => {
  const rows = await db().select({ id: schema.adsObjects.externalId, business: schema.adsObjects.business }).from(schema.adsObjects)
    .where(and(eq(schema.adsObjects.platform, "google"), eq(schema.adsObjects.level, "campaign"), eq(schema.adsObjects.accountId, account.externalId)));
  const m = new Map<string, Business | null>(rows.map((r) => [r.id, r.business]));
  for (const id of ids) if (!m.has(id)) m.set(id, resolveBusiness({ externalId: id, name: names.get(id) ?? "" }, bc.rules, account.defaultBusiness).business);
  return m;
};
