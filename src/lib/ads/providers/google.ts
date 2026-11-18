/**
 * Google Ads adapter (M2-2, MARKETING-PLAN C.3 / C.4, `03` §2). READ ONLY: GAQL over `searchStream`, nothing else. Same `AdProvider`
 * as Meta (`./meta.ts`) plus the Google-only reads (search terms, recommendations, negatives, Quality Score, auto-apply status).
 *  - money: `cost_micros` → cents (`microsToCents`, one rounding per row); days are in the time zone of the account;
 *  - PMax has NO ad_group / ad_group_ad / keyword rows: it is campaign + asset_group only (the queries simply return nothing for it);
 *  - ids: ad group and campaign ids are global; an ad / keyword is `<adGroupId>~<id>` (the same string in structure and stats);
 *  - texts of ads and queries are UNTRUSTED (shortened, shown as text only, never an instruction);
 *  - fields marked [П] (IS / QS in v26, invalid_clicks with segments, geo views) are checked on a live account (DEFERRED L6).
 */
import { createHash } from "node:crypto";
import { digits } from "@/lib/integrations/google/auth";
import { GoogleAdsError, GoogleQuotaStop, isProductionAccessError } from "@/lib/integrations/google/errors";
import type { BreakdownDimension } from "@/lib/db/schema";
import { microsToCents, num, numOrNull } from "../google-units";
import { gaql, gaqlFor, listAccessibleCustomers, type GRow } from "./google-api";
import type { AdProvider, CabinetRef, ProviderAccount, ProviderActivity, ProviderBreakdown, ProviderCtx, ProviderHourly, ProviderObject, ProviderStat, Throttle, TokenInfo } from "./types";

const sha = (v: unknown) => createHash("sha1").update(JSON.stringify(v)).digest("hex").slice(0, 16);

// ------------------------------------------------------------------ public types of the Google-only reads

export type ProviderNegative = { level: "ad_group" | "campaign" | "shared_set"; targetExternalId: string; campaignExternalId: string; text: string; matchType: string; attachedCampaigns?: string[]; setName?: string };
export type ProviderQuality = { keywordExternalId: string; campaignExternalId: string; adGroupExternalId: string; text: string; matchType: string; qualityScore: number | null; ctr: string | null; adRelevance: string | null; landing: string | null; cpcBidCents: number | null };
export type ProviderSearchTerm = { campaignExternalId: string; adGroupExternalId: string; date: string; term: string; matchedKeyword: string; matchType: string | null; view: "search_term_view" | "campaign_search_term_view"; status: string | null; clicks: number; impressions: number; costCents: number; conversions: number };
export type ProviderRecommendation = { resourceName: string; type: string; campaignExternalId: string; adGroupExternalId: string; payload: Record<string, unknown>; dismissed: boolean };
export type ProviderAutoApply = { type: string; enabled: boolean };
export type StructureFull = { objects: ProviderObject[]; adGroupNegatives: ProviderNegative[]; quality: ProviderQuality[] };

export type GoogleCreds = { loginCustomerId?: string | null; developerToken?: string | null };
export interface GoogleAdsProvider extends AdProvider {
  inspectToken(token: string, thr: Throttle, g?: GoogleCreds): Promise<TokenInfo>;
  listAccounts(token: string, thr: Throttle, g?: GoogleCreds): Promise<ProviderAccount[]>;
  fetchStructureFull(ctx: ProviderCtx): Promise<StructureFull>;
  fetchNegatives(ctx: ProviderCtx): Promise<ProviderNegative[]>;
  fetchSearchTerms(ctx: ProviderCtx, q: { from: string; to: string }): Promise<ProviderSearchTerm[]>;
  fetchRecommendations(ctx: ProviderCtx): Promise<ProviderRecommendation[]>;
  fetchAutoApply(ctx: ProviderCtx): Promise<ProviderAutoApply[]>;
}

// ------------------------------------------------------------------ mapping

const METRICS = "metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value";
const CAMPAIGN_ONLY = "metrics.invalid_clicks, metrics.search_impression_share, metrics.search_budget_lost_impression_share, metrics.search_rank_lost_impression_share, metrics.top_impression_percentage, metrics.absolute_top_impression_percentage";

const lc = (s: unknown) => (typeof s === "string" ? s.toLowerCase() : null);
const matchOf = (s: unknown) => (typeof s === "string" ? s.toUpperCase() : null);

export function mapGoogleStat(r: GRow, level: ProviderStat["level"], currency: string): ProviderStat {
  const m = r.metrics ?? {};
  const camp = String(r.campaign?.id ?? "");
  const adGroup = r.adGroup?.id != null ? String(r.adGroup.id) : null;
  let object = camp;
  if (level === "ad_group") object = String(r.adGroup?.id);
  else if (level === "ad") object = `${adGroup}~${r.adGroupAd?.ad?.id}`;
  else if (level === "keyword") object = `${adGroup}~${r.adGroupCriterion?.criterionId}`;
  else if (level === "asset_group") object = String(r.assetGroup?.id);
  const conv = numOrNull(m.conversions);
  return {
    level, objectExternalId: object, campaignExternalId: camp, adsetExternalId: adGroup,
    names: { campaign: r.campaign?.name, adset: r.adGroup?.name, ad: r.adGroupAd?.ad?.name ?? r.adGroupCriterion?.keyword?.text ?? r.assetGroup?.name },
    date: String(r.segments?.date ?? ""), currency: currency.toUpperCase(),
    spendCents: microsToCents(m.costMicros), impressions: Math.round(num(m.impressions)), reach: null, frequency: null,
    clicks: Math.round(num(m.clicks)), linkClicks: Math.round(num(m.clicks)), leads: 0, messages: 0, purchases: 0, purchaseValueCents: 0,
    video3s: null, videoThruplay: null, videoP25: null, videoP50: null, videoP75: null, videoP100: null,
    qualityRanking: null, engagementRanking: null, conversionRanking: null, actions: {},
    conversions: conv, conversionsValueCents: m.conversionsValue != null ? Math.round(num(m.conversionsValue) * 100) : null,
    invalidClicks: m.invalidClicks != null ? Math.round(num(m.invalidClicks)) : null,
    searchIs: numOrNull(m.searchImpressionShare), searchBudgetLostIs: numOrNull(m.searchBudgetLostImpressionShare), searchRankLostIs: numOrNull(m.searchRankLostImpressionShare),
    topImpPct: numOrNull(m.topImpressionPercentage), absTopImpPct: numOrNull(m.absoluteTopImpressionPercentage),
  };
}

const between = (from: string, to: string) => `segments.date BETWEEN '${from}' AND '${to}'`;

/** Fields that some accounts / segment combinations refuse next to the metrics [П, DEFERRED L6]: ask again without them. */
const isFieldCompat = (e: unknown) => e instanceof GoogleAdsError && /PROHIBITED_METRIC_COMBINATION|PROHIBITED_SEGMENT|PROHIBITED_FIELD_COMBINATION|UNRECOGNIZED_FIELD|INVALID_FIELD|QUERY_ERROR|BAD_ENUM|REQUEST_ERROR/i.test(`${e.code ?? ""} ${e.message}`) && e.status === 400;

const STATUS_ACCOUNT: Record<string, ProviderAccount["status"]> = { ENABLED: "active", CANCELED: "closed", CLOSED: "closed", SUSPENDED: "disabled", UNSPECIFIED: "pending", UNKNOWN: "pending" };

export function mapCustomerRow(r: GRow, loginCustomerId: string | null): ProviderAccount & { manager: boolean } {
  const c = r.customer ?? {};
  const test = c.testAccount === true;
  return {
    externalId: digits(String(c.id)), name: c.descriptiveName || `Google Ads ${c.id}`, currency: String(c.currencyCode ?? "EUR").toUpperCase(), timezone: String(c.timeZone || "Europe/Riga"),
    status: STATUS_ACCOUNT[String(c.status ?? "ENABLED")] ?? "active", accessLevel: test ? "test" : "production", manager: c.manager === true,
    meta: { manager: c.manager === true, testAccount: test, loginCustomerId, autoTaggingEnabled: c.autoTaggingEnabled ?? null, trackingUrlTemplate: c.trackingUrlTemplate ? "set" : null },
  };
}
const CUSTOMER_Q = "SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.time_zone, customer.status, customer.manager, customer.test_account, customer.auto_tagging_enabled FROM customer";

// ------------------------------------------------------------------ provider

export const googleProvider: GoogleAdsProvider = {
  platform: "google",

  /** `token` here is the ACCESS token already minted from the stored key; «valid» = the API answers `listAccessibleCustomers`. */
  async inspectToken(token, thr: Throttle, g?: GoogleCreds): Promise<TokenInfo> {
    try {
      const ids = await listAccessibleCustomers(thr, { token, google: g });
      return { valid: true, scopes: ["https://www.googleapis.com/auth/adwords"], expiresAt: null, type: "google", issuedFor: String(ids.length) };
    } catch (e) {
      if (e instanceof GoogleAdsError && (e.status === 401 || e.status === 403) && !isProductionAccessError(e)) return { valid: false, scopes: [], expiresAt: null, error: e.message };
      throw e;
    }
  },

  /** Accounts the credential reaches: direct ones, plus the clients of a manager account (one `customer_client` query per manager). */
  async listAccounts(token, thr, g?: GoogleCreds): Promise<ProviderAccount[]> {
    const base = { token, google: g };
    const login = g?.loginCustomerId ? digits(g.loginCustomerId) : null;
    const direct = await listAccessibleCustomers(thr, base);
    const ids = [...new Set([...direct, ...(login ? [login] : [])])];
    const out = new Map<string, ProviderAccount>();
    for (const id of ids) {
      let rows: GRow[] | null = null;
      for (const lg of id === login ? [login] : login ? [null, login] : [null]) {
        try { rows = await gaqlFor(thr, base, id, CUSTOMER_Q, lg); break; } catch (e) {
          if (isProductionAccessError(e)) throw e;
          if (e instanceof GoogleQuotaStop) throw e;
        }
      }
      if (!rows) continue; // an account we cannot read (no role): skipped, the owner sees the others
      for (const r of rows) {
        const a = mapCustomerRow(r, null);
        if (!a.manager) { out.set(a.externalId, a); continue; }
        // a manager (MCC): its enabled client accounts, reached with login-customer-id = the manager
        const clients = await gaqlFor(thr, base, a.externalId, "SELECT customer_client.id, customer_client.descriptive_name, customer_client.currency_code, customer_client.time_zone, customer_client.status, customer_client.manager, customer_client.test_account, customer_client.level FROM customer_client WHERE customer_client.level <= 1", a.externalId).catch((e) => { if (e instanceof GoogleQuotaStop) throw e; return [] as GRow[]; });
        for (const c of clients) {
          const cc = c.customerClient ?? {};
          if (cc.manager === true || String(cc.id) === a.externalId) continue;
          out.set(digits(String(cc.id)), mapCustomerRow({ customer: { id: cc.id, descriptiveName: cc.descriptiveName, currencyCode: cc.currencyCode, timeZone: cc.timeZone, status: cc.status, manager: false, testAccount: cc.testAccount } }, a.externalId));
        }
      }
    }
    return [...out.values()];
  },

  async fetchStructure(ctx) { return (await this.fetchStructureFull(ctx)).objects; },

  async fetchStructureFull(ctx): Promise<StructureFull> {
    const a = ctx.account;
    const campaigns = await gaql(ctx, "SELECT campaign.id, campaign.name, campaign.status, campaign.primary_status, campaign.serving_status, campaign.advertising_channel_type, campaign.bidding_strategy_type, campaign.start_date, campaign.end_date, campaign_budget.id, campaign_budget.amount_micros, campaign_budget.explicitly_shared, campaign_budget.period FROM campaign WHERE campaign.status != 'REMOVED'");
    const groups = await gaql(ctx, "SELECT ad_group.id, ad_group.name, ad_group.status, ad_group.type, ad_group.cpc_bid_micros, campaign.id FROM ad_group WHERE ad_group.status != 'REMOVED'");
    const ads = await gaql(ctx, "SELECT ad_group_ad.ad.id, ad_group_ad.ad.name, ad_group_ad.ad.type, ad_group_ad.ad.final_urls, ad_group_ad.ad.responsive_search_ad.headlines, ad_group_ad.ad.responsive_search_ad.descriptions, ad_group_ad.status, ad_group_ad.policy_summary.approval_status, ad_group_ad.policy_summary.review_status, ad_group_ad.ad_strength, ad_group.id, campaign.id FROM ad_group_ad WHERE ad_group_ad.status != 'REMOVED'");
    const crit = await gaql(ctx, "SELECT ad_group_criterion.criterion_id, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type, ad_group_criterion.status, ad_group_criterion.negative, ad_group_criterion.quality_info.quality_score, ad_group_criterion.quality_info.creative_quality_score, ad_group_criterion.quality_info.post_click_quality_score, ad_group_criterion.quality_info.search_predicted_ctr, ad_group_criterion.effective_cpc_bid_micros, ad_group_criterion.final_urls, ad_group.id, campaign.id FROM ad_group_criterion WHERE ad_group_criterion.type = 'KEYWORD' AND ad_group_criterion.status != 'REMOVED'");
    const assets = await gaql(ctx, "SELECT asset_group.id, asset_group.name, asset_group.status, asset_group.ad_strength, campaign.id FROM asset_group WHERE asset_group.status != 'REMOVED'");

    const out: ProviderObject[] = [];
    for (const r of campaigns) {
      const c = r.campaign ?? {}, b = r.campaignBudget ?? {};
      const daily = b.period === undefined || b.period === "DAILY" ? microsToCents(b.amountMicros) : null;
      out.push({
        level: "campaign", externalId: String(c.id), parentExternalId: null, campaignExternalId: String(c.id), name: c.name ?? "", status: c.status ?? null, effectiveStatus: c.primaryStatus ?? c.servingStatus ?? null,
        objective: c.advertisingChannelType ?? null, bidStrategy: c.biddingStrategyType ?? null, budgetDailyCents: daily, budgetLifetimeCents: null, budgetResource: "campaign", learningState: null, creative: null,
        fingerprint: sha([c.status, b.amountMicros, c.biddingStrategyType, b.id]),
        flags: { channelType: c.advertisingChannelType ?? null, pmax: c.advertisingChannelType === "PERFORMANCE_MAX", budgetId: b.id != null ? String(b.id) : null, startDate: c.startDate ?? null, endDate: c.endDate ?? null, servingStatus: c.servingStatus ?? null },
        budgetShared: b.explicitlyShared === true,
      });
    }
    for (const r of groups) {
      const g = r.adGroup ?? {};
      out.push({
        level: "ad_group", externalId: String(g.id), parentExternalId: String(r.campaign.id), campaignExternalId: String(r.campaign.id), name: g.name ?? "", status: g.status ?? null, effectiveStatus: g.status ?? null,
        objective: g.type ?? null, bidStrategy: null, budgetDailyCents: null, budgetLifetimeCents: null, budgetResource: "none", learningState: null, creative: null,
        fingerprint: sha([g.status, g.cpcBidMicros]), flags: { cpcBidCents: g.cpcBidMicros != null ? microsToCents(g.cpcBidMicros) : null },
      });
    }
    for (const r of ads) {
      const ad = r.adGroupAd?.ad ?? {}, pol = r.adGroupAd?.policySummary ?? {}, rsa = ad.responsiveSearchAd ?? {};
      out.push({
        level: "ad", externalId: `${r.adGroup.id}~${ad.id}`, parentExternalId: String(r.adGroup.id), campaignExternalId: String(r.campaign.id), name: ad.name || `Объявление ${ad.id}`, status: r.adGroupAd?.status ?? null,
        effectiveStatus: pol.approvalStatus ?? r.adGroupAd?.status ?? null, objective: ad.type ?? null, bidStrategy: null, budgetDailyCents: null, budgetLifetimeCents: null, budgetResource: "none", learningState: null,
        // the texts of an ad are UNTRUSTED: short, as text only
        creative: { id: String(ad.id), name: ad.name, format: "other", title: String(rsa.headlines?.[0]?.text ?? "").slice(0, 200) || undefined, body: String(rsa.descriptions?.[0]?.text ?? "").slice(0, 500) || undefined },
        fingerprint: sha([r.adGroupAd?.status, ad.id, ad.finalUrls]),
        flags: { approval: pol.approvalStatus ?? null, review: pol.reviewStatus ?? null, adStrength: r.adGroupAd?.adStrength ?? null, finalUrls: (ad.finalUrls ?? []).slice(0, 3), headlines: (rsa.headlines ?? []).slice(0, 15).map((h: { text?: string }) => String(h.text ?? "").slice(0, 60)), descriptions: (rsa.descriptions ?? []).slice(0, 4).map((h: { text?: string }) => String(h.text ?? "").slice(0, 120)) },
      });
    }
    const negatives: ProviderNegative[] = [];
    const quality: ProviderQuality[] = [];
    for (const r of crit) {
      const k = r.adGroupCriterion ?? {}, text = String(k.keyword?.text ?? ""), mt = matchOf(k.keyword?.matchType) ?? "BROAD";
      if (k.negative === true) { negatives.push({ level: "ad_group", targetExternalId: String(r.adGroup.id), campaignExternalId: String(r.campaign.id), text, matchType: mt }); continue; }
      const ext = `${r.adGroup.id}~${k.criterionId}`;
      const qi = k.qualityInfo ?? {};
      out.push({
        level: "keyword", externalId: ext, parentExternalId: String(r.adGroup.id), campaignExternalId: String(r.campaign.id), name: text, status: k.status ?? null, effectiveStatus: k.status ?? null,
        objective: null, bidStrategy: null, budgetDailyCents: null, budgetLifetimeCents: null, budgetResource: "none", learningState: null, creative: null,
        fingerprint: sha([k.status, k.effectiveCpcBidMicros, k.finalUrls]), flags: { qualityScore: qi.qualityScore ?? null, finalUrls: (k.finalUrls ?? []).slice(0, 2) }, keywordText: text, matchType: mt,
      });
      quality.push({
        keywordExternalId: ext, campaignExternalId: String(r.campaign.id), adGroupExternalId: String(r.adGroup.id), text, matchType: mt,
        qualityScore: qi.qualityScore != null ? Math.round(num(qi.qualityScore)) : null, ctr: qi.searchPredictedCtr ?? null, adRelevance: qi.creativeQualityScore ?? null, landing: qi.postClickQualityScore ?? null,
        cpcBidCents: k.effectiveCpcBidMicros != null ? microsToCents(k.effectiveCpcBidMicros) : null,
      });
    }
    for (const r of assets) {
      const g = r.assetGroup ?? {};
      out.push({
        level: "asset_group", externalId: String(g.id), parentExternalId: String(r.campaign.id), campaignExternalId: String(r.campaign.id), name: g.name ?? "", status: g.status ?? null, effectiveStatus: g.status ?? null,
        objective: null, bidStrategy: null, budgetDailyCents: null, budgetLifetimeCents: null, budgetResource: "none", learningState: null, creative: null, fingerprint: sha([g.status, g.adStrength]), flags: { adStrength: g.adStrength ?? null },
      });
    }
    void a;
    return { objects: out, adGroupNegatives: negatives, quality };
  },

  async fetchInsights(ctx, q): Promise<ProviderStat[]> {
    const cur = ctx.account.currency;
    const w = `${between(q.from, q.to)} AND `;
    const run = async (query: (extra: string) => string, withExtra: boolean): Promise<GRow[]> => {
      try { return await gaql(ctx, query(withExtra ? `, ${CAMPAIGN_ONLY}` : "")); } catch (e) {
        // IS / invalid_clicks that the account or the combination refuses [П]: ask again without them, once
        if (withExtra && isFieldCompat(e)) return gaql(ctx, query(""));
        throw e;
      }
    };
    let rows: GRow[];
    switch (q.level) {
      case "campaign":
        rows = await run((x) => `SELECT campaign.id, campaign.name, segments.date, ${METRICS}${x} FROM campaign WHERE ${w}campaign.status != 'REMOVED'`, true); break;
      case "ad_group":
        rows = await run((_x) => `SELECT ad_group.id, ad_group.name, campaign.id, campaign.name, segments.date, ${METRICS} FROM ad_group WHERE ${w}ad_group.status != 'REMOVED'`, false); break;
      case "ad":
        rows = await run((_x) => `SELECT ad_group_ad.ad.id, ad_group_ad.ad.name, ad_group.id, ad_group.name, campaign.id, campaign.name, segments.date, ${METRICS} FROM ad_group_ad WHERE ${w}ad_group_ad.status != 'REMOVED'`, false); break;
      case "keyword":
        rows = await run((_x) => `SELECT ad_group_criterion.criterion_id, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type, ad_group.id, ad_group.name, campaign.id, campaign.name, segments.date, ${METRICS} FROM keyword_view WHERE ${w}ad_group_criterion.status != 'REMOVED'`, false); break;
      case "asset_group":
        rows = await run((_x) => `SELECT asset_group.id, asset_group.name, campaign.id, campaign.name, segments.date, ${METRICS} FROM asset_group WHERE ${w}asset_group.status != 'REMOVED'`, false); break;
    }
    return rows.map((r) => mapGoogleStat(r, q.level, cur)).filter((s) => s.date && s.objectExternalId && !s.objectExternalId.includes("undefined"));
  },

  /** device / hour / geo of a campaign per day (hour: the heat map and G11; dow comes from the daily rows). */
  async fetchBreakdowns(ctx, q): Promise<ProviderBreakdown[]> {
    const spec: Partial<Record<BreakdownDimension, { select: string; from: string; value: (r: GRow) => string }>> = {
      device: { select: "segments.device", from: "campaign", value: (r) => String(r.segments?.device ?? "?") },
      hour: { select: "segments.hour", from: "campaign", value: (r) => String(r.segments?.hour ?? "?").padStart(2, "0") },
      geo: { select: "segments.geo_target_region", from: "geographic_view", value: (r) => String(r.segments?.geoTargetRegion ?? "?").replace(/^geoTargetConstants\//, "") }, // [П]
    };
    const s = spec[q.dimension];
    if (!s) return [];
    const rows = await gaql(ctx, `SELECT campaign.id, segments.date, ${s.select}, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions FROM ${s.from} WHERE ${between(q.from, q.to)}${s.from === "campaign" ? " AND campaign.status != 'REMOVED'" : ""}`);
    return rows.map((r) => ({
      objectExternalId: String(r.campaign?.id), campaignExternalId: String(r.campaign?.id), date: String(r.segments?.date), dimension: q.dimension, value: s.value(r), currency: ctx.account.currency.toUpperCase(),
      spendCents: microsToCents(r.metrics?.costMicros), impressions: Math.round(num(r.metrics?.impressions)), reach: null, clicks: Math.round(num(r.metrics?.clicks)), leads: Math.round(num(r.metrics?.conversions)),
    }));
  },

  /** M4-1: campaign × `segments.hour` (account time zone) with invalid clicks [П: the combination with `invalid_clicks` is retried without it]. */
  async fetchHourly(ctx, q): Promise<ProviderHourly[]> {
    const query = (inv: boolean) => `SELECT campaign.id, segments.date, segments.hour, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions${inv ? ", metrics.invalid_clicks" : ""} FROM campaign WHERE ${between(q.from, q.to)} AND campaign.status != 'REMOVED'`;
    let rows: GRow[];
    try { rows = await gaql(ctx, query(true)); } catch (e) { if (!isFieldCompat(e)) throw e; rows = await gaql(ctx, query(false)); }
    return rows.flatMap((r) => {
      const h = Number(r.segments?.hour);
      if (!Number.isInteger(h) || h < 0 || h > 23 || r.campaign?.id == null) return [];
      return [{ campaignExternalId: String(r.campaign.id), date: String(r.segments.date), hour: h, currency: ctx.account.currency.toUpperCase(), spendCents: microsToCents(r.metrics?.costMicros), impressions: Math.round(num(r.metrics?.impressions)), clicks: Math.round(num(r.metrics?.clicks)), conversions: numOrNull(r.metrics?.conversions), invalidClicks: r.metrics?.invalidClicks != null ? Math.round(num(r.metrics.invalidClicks)) : null }];
    });
  },

  /** `change_event`: the last 30 days at most, LIMIT 10 000, up to 3 minutes late (03 §2.1). Whoever changed it, we only read. */
  async fetchActivities(ctx, q): Promise<ProviderActivity[]> {
    const from = q.since.toISOString().slice(0, 10), to = new Date(q.since.getTime() + 31 * 86_400_000).toISOString().slice(0, 10);
    const rows = await gaql(ctx, `SELECT change_event.change_date_time, change_event.change_resource_type, change_event.change_resource_name, change_event.client_type, change_event.user_email, change_event.resource_change_operation, change_event.changed_fields, change_event.campaign, change_event.ad_group FROM change_event WHERE change_event.change_date_time >= '${from}' AND change_event.change_date_time <= '${to}' ORDER BY change_event.change_date_time DESC LIMIT 10000`);
    return rows.map((r) => {
      const e = r.changeEvent ?? {};
      const type = String(e.changeResourceType ?? "UNKNOWN"), op = String(e.resourceChangeOperation ?? "UPDATE"), fields = String(e.changedFields ?? "");
      const campaignId = String(e.campaign ?? "").split("/").pop() || null;
      const adGroupId = String(e.adGroup ?? "").split("/").pop() || null;
      return {
        externalId: `${e.changeDateTime}:${e.changeResourceName}:${op}`, category: googleActivityCategory(type, fields), eventType: `${type}:${op}`, objectType: type.toLowerCase(),
        objectId: adGroupId ?? campaignId, objectName: null, occurredAt: parseGoogleTime(String(e.changeDateTime)),
        data: { actor: e.userEmail ?? null, label: `${type} ${op}`, extra: fields.slice(0, 300), clientType: e.clientType ?? null, autoApplied: e.clientType === "GOOGLE_ADS_RECOMMENDATIONS", source: "google" },
      };
    });
  },

  async fetchNegatives(ctx): Promise<ProviderNegative[]> {
    const out: ProviderNegative[] = [];
    for (const r of await gaql(ctx, "SELECT campaign.id, campaign_criterion.criterion_id, campaign_criterion.keyword.text, campaign_criterion.keyword.match_type FROM campaign_criterion WHERE campaign_criterion.type = 'KEYWORD' AND campaign_criterion.negative = TRUE"))
      out.push({ level: "campaign", targetExternalId: String(r.campaign.id), campaignExternalId: String(r.campaign.id), text: String(r.campaignCriterion?.keyword?.text ?? ""), matchType: matchOf(r.campaignCriterion?.keyword?.matchType) ?? "BROAD" });
    const sets = new Map<string, { name: string }>();
    for (const r of await gaql(ctx, "SELECT shared_set.id, shared_set.name FROM shared_set WHERE shared_set.type = 'NEGATIVE_KEYWORDS' AND shared_set.status = 'ENABLED'")) sets.set(String(r.sharedSet.id), { name: String(r.sharedSet.name ?? "") });
    const attached = new Map<string, string[]>();
    for (const r of await gaql(ctx, "SELECT campaign.id, shared_set.id FROM campaign_shared_set WHERE shared_set.type = 'NEGATIVE_KEYWORDS' AND campaign_shared_set.status = 'ENABLED'")) {
      const id = String(r.sharedSet.id); attached.set(id, [...(attached.get(id) ?? []), String(r.campaign.id)]);
    }
    for (const r of await gaql(ctx, "SELECT shared_criterion.keyword.text, shared_criterion.keyword.match_type, shared_set.id FROM shared_criterion WHERE shared_set.type = 'NEGATIVE_KEYWORDS'")) {
      const id = String(r.sharedSet.id);
      if (!sets.has(id)) continue;
      out.push({ level: "shared_set", targetExternalId: id, campaignExternalId: "", text: String(r.sharedCriterion?.keyword?.text ?? ""), matchType: matchOf(r.sharedCriterion?.keyword?.matchType) ?? "BROAD", attachedCampaigns: attached.get(id) ?? [], setName: sets.get(id)!.name });
    }
    return out;
  },

  async fetchSearchTerms(ctx, q): Promise<ProviderSearchTerm[]> {
    const w = `${between(q.from, q.to)} AND metrics.impressions > 0`;
    const out: ProviderSearchTerm[] = [];
    for (const r of await gaql(ctx, `SELECT search_term_view.search_term, search_term_view.status, segments.keyword.info.text, segments.keyword.info.match_type, segments.date, campaign.id, ad_group.id, metrics.clicks, metrics.impressions, metrics.cost_micros, metrics.conversions FROM search_term_view WHERE ${w}`))
      out.push({ campaignExternalId: String(r.campaign.id), adGroupExternalId: String(r.adGroup?.id ?? ""), date: String(r.segments.date), term: String(r.searchTermView?.searchTerm ?? ""), matchedKeyword: String(r.segments?.keyword?.info?.text ?? ""), matchType: matchOf(r.segments?.keyword?.info?.matchType), view: "search_term_view", status: r.searchTermView?.status ?? null, clicks: Math.round(num(r.metrics?.clicks)), impressions: Math.round(num(r.metrics?.impressions)), costCents: microsToCents(r.metrics?.costMicros), conversions: num(r.metrics?.conversions) });
    // Performance Max has no ad group: its terms come from the campaign view
    for (const r of await gaql(ctx, `SELECT campaign_search_term_view.search_term, campaign.id, segments.date, metrics.clicks, metrics.impressions, metrics.cost_micros, metrics.conversions FROM campaign_search_term_view WHERE ${w} AND campaign.advertising_channel_type = 'PERFORMANCE_MAX'`))
      out.push({ campaignExternalId: String(r.campaign.id), adGroupExternalId: "", date: String(r.segments.date), term: String(r.campaignSearchTermView?.searchTerm ?? ""), matchedKeyword: "", matchType: null, view: "campaign_search_term_view", status: null, clicks: Math.round(num(r.metrics?.clicks)), impressions: Math.round(num(r.metrics?.impressions)), costCents: microsToCents(r.metrics?.costMicros), conversions: num(r.metrics?.conversions) });
    return out.filter((t) => t.term);
  },

  async fetchRecommendations(ctx): Promise<ProviderRecommendation[]> {
    const rows = await gaql(ctx, "SELECT recommendation.resource_name, recommendation.type, recommendation.campaign, recommendation.ad_group, recommendation.dismissed, recommendation.impact.base_metrics.impressions, recommendation.impact.base_metrics.clicks, recommendation.impact.base_metrics.cost_micros, recommendation.impact.potential_metrics.impressions, recommendation.impact.potential_metrics.clicks, recommendation.impact.potential_metrics.cost_micros, recommendation.impact.potential_metrics.conversions, recommendation.campaign_budget_recommendation.current_budget_amount_micros, recommendation.campaign_budget_recommendation.recommended_budget_amount_micros, recommendation.keyword_recommendation.keyword.text, recommendation.keyword_recommendation.keyword.match_type, recommendation.target_cpa_opt_in_recommendation.recommended_target_cpa_micros FROM recommendation WHERE recommendation.dismissed = FALSE");
    return rows.map((r) => {
      const x = r.recommendation ?? {}, imp = x.impact ?? {};
      return {
        resourceName: String(x.resourceName ?? ""), type: String(x.type ?? "UNKNOWN"), campaignExternalId: String(x.campaign ?? "").split("/").pop() ?? "", adGroupExternalId: String(x.adGroup ?? "").split("/").pop() ?? "", dismissed: x.dismissed === true,
        payload: {
          impact: { baseClicks: numOrNull(imp.baseMetrics?.clicks), potentialClicks: numOrNull(imp.potentialMetrics?.clicks), potentialConversions: numOrNull(imp.potentialMetrics?.conversions), potentialCostCents: imp.potentialMetrics?.costMicros != null ? microsToCents(imp.potentialMetrics.costMicros) : null },
          budget: x.campaignBudgetRecommendation ? { currentCents: microsToCents(x.campaignBudgetRecommendation.currentBudgetAmountMicros), recommendedCents: microsToCents(x.campaignBudgetRecommendation.recommendedBudgetAmountMicros) } : null,
          keyword: x.keywordRecommendation?.keyword ? { text: String(x.keywordRecommendation.keyword.text ?? "").slice(0, 80), matchType: matchOf(x.keywordRecommendation.keyword.matchType) } : null,
          targetCpaCents: x.targetCpaOptInRecommendation?.recommendedTargetCpaMicros != null ? microsToCents(x.targetCpaOptInRecommendation.recommendedTargetCpaMicros) : null,
        },
      };
    }).filter((r) => r.resourceName);
  },

  /** Auto-apply of recommendations (A7): which types are switched ON in the account. */
  async fetchAutoApply(ctx): Promise<ProviderAutoApply[]> {
    const rows = await gaql(ctx, "SELECT recommendation_subscription.type, recommendation_subscription.status FROM recommendation_subscription");
    return rows.map((r) => ({ type: String(r.recommendationSubscription?.type ?? ""), enabled: r.recommendationSubscription?.status === "ENABLED" })).filter((x) => x.type);
  },
};

export function googleActivityCategory(type: string, fields: string): string {
  const t = type.toUpperCase(), f = fields.toLowerCase();
  if (t === "CAMPAIGN_BUDGET" || f.includes("amount_micros") || f.includes("budget")) return "budget";
  if (t === "AD_GROUP_AD" || t === "AD" || t === "ASSET" || t === "ASSET_GROUP") return "creative";
  if (t === "AD_GROUP_CRITERION" || t === "CAMPAIGN_CRITERION" || t === "SHARED_CRITERION" || t === "CUSTOMER_NEGATIVE_CRITERION") return f.includes("location") || f.includes("audience") ? "audience" : "keyword";
  if (f.includes("bid") || f.includes("target_cpa") || f.includes("target_roas")) return "bid";
  if (f.includes("schedule")) return "schedule";
  if (f.includes("status")) return "status";
  return "other";
}

/** `2026-11-18 14:03:22.123456` (time of the account) → Date. The zone is not in the string: UTC is close enough for a journal. */
export function parseGoogleTime(s: string): Date {
  const d = new Date(`${s.replace(" ", "T").replace(/\.\d+$/, "")}Z`);
  return Number.isNaN(d.getTime()) ? new Date(0) : d;
}

export const googleCabinet = (a: { externalId: string; currency: string; timezone: string }): CabinetRef => ({ externalId: digits(a.externalId), currency: a.currency, timezone: a.timezone });
