/**
 * Google Ads read-only tables (migration `m2_google`, MARKETING-PLAN §5.4, packages M2-2 / M2-3).
 * Daily money of Google lives in `ads_stats_daily` (platform = google; campaign rows carry the totals, ad_group / ad / keyword /
 * asset_group rows are detail and are NOT summed: the view `ads_daily_v` says so with `in_totals`). Here: search terms, the Quality Score
 * snapshot, negative keywords and Google's own recommendations. Everything has a `business` (null = «не распределено», owner only).
 * Nothing in this file is ever written back to a cabinet in M2.
 */
import { pgTable, uuid, text, integer, real, jsonb, date, boolean, uniqueIndex, index } from "drizzle-orm/pg-core";
import { businessEnum } from "./core";
import { ts } from "./_helpers";

/** Search terms: `search_term_view` (ad group) and `campaign_search_term_view` (PMax and Search by campaign). */
export type TermSourceView = "search_term_view" | "campaign_search_term_view";
export type TermLabel = "relevant" | "irrelevant" | "unsure";
export const adsSearchTermsDaily = pgTable("ads_search_terms_daily", {
  id: uuid("id").primaryKey().defaultRandom(),
  accountId: text("account_id").notNull(),
  campaignExternalId: text("campaign_external_id").notNull(),
  /** '' for PMax / campaign-level terms. */
  adGroupExternalId: text("ad_group_external_id").notNull().default(""),
  business: businessEnum("business"),
  date: date("date").notNull(),
  searchTerm: text("search_term").notNull(),
  /** Keyword that matched ('' when the view does not tell). */
  matchedKeyword: text("matched_keyword").notNull().default(""),
  matchType: text("match_type"),
  sourceView: text("source_view").$type<TermSourceView>().notNull().default("search_term_view"),
  /** ADDED / EXCLUDED / NONE: whether the term is already a keyword or a negative. */
  termStatus: text("term_status"),
  clicks: integer("clicks").notNull().default(0),
  impressions: integer("impressions").notNull().default(0),
  costCents: integer("cost_cents").notNull().default(0),
  currency: text("currency").notNull().default("EUR"),
  conversions: real("conversions").notNull().default(0),
  /** CRM deals that came with this term's gclid (filled by attribution; empty until the tracking lane writes it). */
  crmLeads: integer("crm_leads").notNull().default(0),
  /** Verdict of the `search_term_classifier` (validated) — null until the gateway ran. */
  aiLabel: text("ai_label").$type<TermLabel>(),
  aiReason: text("ai_reason"),
  /** The human's mark always wins over the model's. */
  humanLabel: text("human_label").$type<TermLabel>(),
  syncedAt: ts("synced_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("ads_search_terms_key_idx").on(t.accountId, t.campaignExternalId, t.adGroupExternalId, t.date, t.searchTerm, t.matchedKeyword),
  index("ads_search_terms_biz_idx").on(t.business, t.date),
  index("ads_search_terms_term_idx").on(t.accountId, t.searchTerm),
]);
export type AdsSearchTermRow = typeof adsSearchTermsDaily.$inferSelect;

/** Quality Score snapshot of a keyword per day (empty fields when the keyword has too few impressions). */
export const adsKeywordDaily = pgTable("ads_keyword_daily", {
  id: uuid("id").primaryKey().defaultRandom(),
  accountId: text("account_id").notNull(),
  business: businessEnum("business"),
  campaignExternalId: text("campaign_external_id").notNull(),
  adGroupExternalId: text("ad_group_external_id").notNull(),
  /** `<adGroupId>~<criterionId>` — the same id as `ads_objects.external_id` of level keyword. */
  objectExternalId: text("object_external_id").notNull(),
  keywordText: text("keyword_text").notNull().default(""),
  matchType: text("match_type"),
  date: date("date").notNull(),
  qualityScore: integer("quality_score"),
  /** BELOW_AVERAGE / AVERAGE / ABOVE_AVERAGE: expected CTR, ad relevance, landing page. */
  qsCtr: text("qs_ctr"),
  qsAdRelevance: text("qs_ad_relevance"),
  qsLanding: text("qs_landing"),
  cpcBidCents: integer("cpc_bid_cents"),
  syncedAt: ts("synced_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("ads_keyword_daily_key_idx").on(t.accountId, t.objectExternalId, t.date),
  index("ads_keyword_daily_biz_idx").on(t.business, t.date),
]);

export type NegativeLevel = "ad_group" | "campaign" | "shared_set";
export type NegativeStatus = "proposed" | "approved" | "applied" | "rejected" | "failed";
export type NegativeSource = "A1" | "A2" | "manual" | "start_list" | "google";
/** Negative keywords: what the account has (`source=google`, `applied`) and what the panel proposes (`proposed`; applied only in M3 through «Решения»). */
export const adsNegatives = pgTable("ads_negatives", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business"),
  platform: text("platform").notNull().default("google"),
  accountId: text("account_id").notNull().default(""),
  level: text("level").$type<NegativeLevel>().notNull(),
  /** Ad group / campaign id or the shared set id. */
  targetExternalId: text("target_external_id").notNull().default(""),
  text: text("text").notNull(),
  matchType: text("match_type").notNull().default("phrase"),
  status: text("status").$type<NegativeStatus>().notNull().default("proposed"),
  source: text("source").$type<NegativeSource>().notNull().default("manual"),
  /** The list of `kw_negative_lists` this item belongs to (starter lists). */
  listId: uuid("list_id"),
  cardId: uuid("card_id"),
  actionId: uuid("action_id"),
  /** Campaigns a shared list is attached to (level `shared_set` only): the conflict check needs them. */
  attachedCampaigns: jsonb("attached_campaigns").$type<string[]>().notNull().default([]),
  /** Name of the shared list in the account. */
  setName: text("set_name"),
  createdAt: ts("created_at").notNull().defaultNow(),
  syncedAt: ts("synced_at"),
}, (t) => [
  uniqueIndex("ads_negatives_key_idx").on(t.accountId, t.level, t.targetExternalId, t.text, t.matchType),
  index("ads_negatives_biz_idx").on(t.business, t.status),
]);
export type AdsNegative = typeof adsNegatives.$inferSelect;

export type RecVerdict = "safe" | "disputed" | "ignore";
/** Google's own recommendations with OUR verdict (A4, A5, A7, `05` §2.1): nothing is applied, `dismiss` is not called in M2 either. */
export const googleRecommendations = pgTable("google_recommendations", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business"),
  accountId: text("account_id").notNull().default(""),
  objectExternalId: text("object_external_id").notNull().default(""),
  resourceName: text("resource_name").notNull().default(""),
  type: text("type").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  signature: text("signature").notNull(),
  ourVerdict: text("our_verdict").$type<RecVerdict>().notNull().default("disputed"),
  reason: text("reason").notNull().default(""),
  fetchedAt: ts("fetched_at").notNull().defaultNow(),
  expiresAt: ts("expires_at"),
}, (t) => [
  uniqueIndex("google_recommendations_sig_idx").on(t.accountId, t.signature),
  index("google_recommendations_biz_idx").on(t.business, t.fetchedAt),
]);
export type GoogleRecommendation = typeof googleRecommendations.$inferSelect;
