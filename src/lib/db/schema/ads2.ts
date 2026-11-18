/**
 * Ads core (MARKETING-PLAN §5.3, migration `m1_meta`, packages M1-1 / M1-2). Meta first; the same tables take Google in M2.
 *  - `ad_accounts`: cabinets found by the token (`credential_id`), their currency / time zone / payer; `default_business` and `sync_enabled`
 *    are the owner's binding choice (B.3).
 *  - `ad_binding_rules`: manual (object) and prefix (regex on the campaign name) rules. Order: manual > prefix > account > «Не распределено».
 *  - `ads_objects`: campaign / adset / ad tree with status, budgets (CBO / ABO / lifetime), learning state and a fingerprint.
 *  - `ads_stats_daily`: ONE row per ad per day in the ACCOUNT time zone (plus aux `level=campaign` rows that carry reach / frequency only,
 *    they are not summed). `spend_cents` is 1/100 of the account currency; the view `ads_daily_v` converts to EUR with `fx_daily`.
 *    `business` is written once at insert; it changes only through a re-binding (`src/lib/ads/binding.ts`), never by a re-sync,
 *    so a closed month stays as it was closed.
 *  - `ads_breakdowns_daily`, `ads_api_usage` (BUC throttle log), `fx_daily` (ECB reference rates, units of currency per 1 EUR).
 */
import { pgTable, uuid, text, integer, real, jsonb, date, boolean, numeric, primaryKey, uniqueIndex, index } from "drizzle-orm/pg-core";

import { businessEnum } from "./core";
import { ts } from "./_helpers";

export type AdPlatform = "meta" | "google";
export type AdAccountStatus = "active" | "disabled" | "unsettled" | "pending" | "closed";
export type SyncKind = "structure" | "today" | "backfill" | "breakdowns" | "activities" | "search_terms" | "change_event" | "recommendations" | "hourly";
export type SyncState = Partial<Record<SyncKind, { at: string; ok: boolean; rows?: number; error?: string }>>;

export const adAccounts = pgTable("ad_accounts", {
  id: uuid("id").primaryKey().defaultRandom(),
  platform: text("platform").$type<AdPlatform>().notNull(),
  /** `act_123…` (Meta) / customer id (Google). */
  externalId: text("external_id").notNull(),
  loginCustomerId: text("login_customer_id"),
  name: text("name").notNull().default(""),
  currency: text("currency").notNull().default("EUR"),
  timezone: text("timezone").notNull().default("Europe/Riga"),
  defaultBusiness: businessEnum("default_business"),
  credentialId: uuid("credential_id"),
  accessLevel: text("access_level"),
  status: text("status").$type<AdAccountStatus>().notNull().default("active"),
  /** Legal entity that pays the cabinet (M1-8 / P1-14); free text of the owner. */
  payerEntity: text("payer_entity"),
  /** Sync only the cabinets the owner has bound (or marked «по префиксу»). A found cabinet starts disabled. */
  syncEnabled: boolean("sync_enabled").notNull().default(false),
  /** Non-secret facts from the platform: business portfolio id / name, owner name. */
  meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
  syncState: jsonb("sync_state").$type<SyncState>().notNull().default({}),
  lastError: text("last_error"),
  syncedAt: ts("synced_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
  // ---- M3-13 / M3-1: cabinet mutations. Off by default; `test` = only a test cabinet or a campaign flagged «тест»; `live` needs a passed
  // test mutation on the platform and the owner's step-up with 2FA (src/lib/ads/actions/arming.ts).
  isTest: boolean("is_test").notNull().default(false),
  mutationsMode: text("mutations_mode").$type<"off" | "test" | "live">().notNull().default("off"),
  mutationsArmedBy: uuid("mutations_armed_by"),
  mutationsArmedAt: ts("mutations_armed_at"),
}, (t) => [uniqueIndex("ad_accounts_ext_idx").on(t.platform, t.externalId)]);
export type AdAccount = typeof adAccounts.$inferSelect;

export type BindingKind = "manual" | "prefix" | "account";
export const adBindingRules = pgTable("ad_binding_rules", {
  id: uuid("id").primaryKey().defaultRandom(),
  platform: text("platform").$type<AdPlatform>(),
  accountId: text("account_id"),
  kind: text("kind").$type<BindingKind>().notNull(),
  /** Regex (case-insensitive) for `prefix`. */
  pattern: text("pattern"),
  /** Campaign external id for `manual` (applies to the object and all its children). */
  objectExternalId: text("object_external_id"),
  business: businessEnum("business").notNull(),
  priority: integer("priority").notNull().default(100),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("ad_binding_rules_kind_idx").on(t.kind, t.priority)]);
export type AdBindingRule = typeof adBindingRules.$inferSelect;

export type AdLevel = "campaign" | "adset" | "ad_group" | "ad" | "keyword" | "asset_group";
export type BindingSource = "manual" | "prefix" | "account" | "none";
/** What the card shows of an ad creative. The text is UNTRUSTED (it comes from the cabinet): never an instruction for an agent. */
export type AdCreativeInfo = { id?: string; name?: string; thumbnailUrl?: string; format?: "video" | "image" | "carousel" | "other"; title?: string; body?: string; videoId?: string };

export const adsObjects = pgTable("ads_objects", {
  id: uuid("id").primaryKey().defaultRandom(),
  platform: text("platform").$type<AdPlatform>().notNull(),
  accountId: text("account_id").notNull(),
  level: text("level").$type<AdLevel>().notNull(),
  externalId: text("external_id").notNull(),
  parentExternalId: text("parent_external_id"),
  campaignExternalId: text("campaign_external_id"),
  business: businessEnum("business"),
  bindingSource: text("binding_source").$type<BindingSource>().notNull().default("none"),
  name: text("name").notNull().default(""),
  status: text("status"),
  effectiveStatus: text("effective_status"),
  objective: text("objective"),
  bidStrategy: text("bid_strategy"),
  budgetDailyCents: integer("budget_daily_cents"),
  budgetLifetimeCents: integer("budget_lifetime_cents"),
  /** Where the budget lives: `campaign` (CBO), `adset` (ABO) or `none`. */
  budgetResource: text("budget_resource"),
  budgetShared: boolean("budget_shared").notNull().default(false),
  /** learning | success | limited | fail | unknown (adset). */
  learningState: text("learning_state"),
  lang: text("lang"),
  intent: text("intent"),
  namingOk: boolean("naming_ok").notNull().default(false),
  creative: jsonb("creative").$type<AdCreativeInfo>(),
  materialId: uuid("material_id"),
  keywordText: text("keyword_text"),
  matchType: text("match_type"),
  fingerprint: text("fingerprint"),
  flags: jsonb("flags").$type<Record<string, unknown>>().notNull().default({}),
  firstSeenAt: ts("first_seen_at").notNull().defaultNow(),
  syncedAt: ts("synced_at").notNull().defaultNow(),
  removedAt: ts("removed_at"),
}, (t) => [
  uniqueIndex("ads_objects_ext_idx").on(t.platform, t.externalId, t.level),
  index("ads_objects_biz_idx").on(t.business, t.level, t.status),
  index("ads_objects_campaign_idx").on(t.campaignExternalId),
]);
export type AdsObject = typeof adsObjects.$inferSelect;

export type StatsSource = "api" | "csv" | "manual";
export const adsStatsDaily = pgTable("ads_stats_daily", {
  id: uuid("id").primaryKey().defaultRandom(),
  platform: text("platform").$type<AdPlatform>().notNull(),
  accountId: text("account_id").notNull(),
  /** `ad` (additive, summed) or `campaign` (aux: reach / frequency only, not summed). */
  level: text("level").$type<AdLevel>().notNull(),
  objectExternalId: text("object_external_id").notNull(),
  campaignExternalId: text("campaign_external_id").notNull(),
  business: businessEnum("business"),
  /** Day in the time zone of the cabinet. */
  date: date("date").notNull(),
  source: text("source").$type<StatsSource>().notNull().default("api"),
  spendCents: integer("spend_cents").notNull().default(0),
  currency: text("currency").notNull().default("EUR"),
  impressions: integer("impressions").notNull().default(0),
  reach: integer("reach"),
  frequency: real("frequency"),
  clicks: integer("clicks").notNull().default(0),
  linkClicks: integer("link_clicks").notNull().default(0),
  /** leads + messaging conversations (what Meta calls results for lead / message objectives). */
  platformResults: integer("platform_results").notNull().default(0),
  leads: integer("leads").notNull().default(0),
  messages: integer("messages").notNull().default(0),
  purchases: integer("purchases").notNull().default(0),
  purchaseValueCents: integer("purchase_value_cents").notNull().default(0),
  video3s: integer("video_3s"),
  videoThruplay: integer("video_thruplay"),
  videoP25: integer("video_p25"),
  videoP50: integer("video_p50"),
  videoP75: integer("video_p75"),
  videoP100: integer("video_p100"),
  invalidClicks: integer("invalid_clicks"),
  /** Google (M2-2): conversions of the platform (fractional), their value in 1/100, Search impression share (0..1) and what was lost. */
  conversions: real("conversions"),
  conversionsValueCents: integer("conversions_value_cents"),
  searchIs: real("search_is"),
  searchBudgetLostIs: real("search_budget_lost_is"),
  searchRankLostIs: real("search_rank_lost_is"),
  topImpPct: real("top_imp_pct"),
  absTopImpPct: real("abs_top_imp_pct"),
  qualityRanking: text("quality_ranking"),
  engagementRanking: text("engagement_ranking"),
  conversionRanking: text("conversion_ranking"),
  /** action_type → value, so counters can be re-derived without another API call. */
  actions: jsonb("actions").$type<Record<string, number>>().notNull().default({}),
  syncedAt: ts("synced_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("ads_stats_daily_key_idx").on(t.platform, t.level, t.objectExternalId, t.date, t.source),
  index("ads_stats_daily_biz_idx").on(t.business, t.date),
  index("ads_stats_daily_campaign_idx").on(t.campaignExternalId, t.date),
]);
export type AdsStatsDaily = typeof adsStatsDaily.$inferSelect;

export const BREAKDOWN_DIMENSIONS = ["age_gender", "placement", "device", "region", "dow", "hour", "geo"] as const;
export type BreakdownDimension = (typeof BREAKDOWN_DIMENSIONS)[number];
export const adsBreakdownsDaily = pgTable("ads_breakdowns_daily", {
  id: uuid("id").primaryKey().defaultRandom(),
  platform: text("platform").$type<AdPlatform>().notNull(),
  accountId: text("account_id").notNull(),
  level: text("level").$type<AdLevel>().notNull().default("campaign"),
  objectExternalId: text("object_external_id").notNull(),
  campaignExternalId: text("campaign_external_id").notNull(),
  business: businessEnum("business"),
  date: date("date").notNull(),
  dimension: text("dimension").$type<BreakdownDimension>().notNull(),
  value: text("value").notNull(),
  currency: text("currency").notNull().default("EUR"),
  spendCents: integer("spend_cents").notNull().default(0),
  impressions: integer("impressions").notNull().default(0),
  reach: integer("reach"),
  clicks: integer("clicks").notNull().default(0),
  leads: integer("leads").notNull().default(0),
  syncedAt: ts("synced_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("ads_breakdowns_key_idx").on(t.platform, t.level, t.objectExternalId, t.date, t.dimension, t.value),
  index("ads_breakdowns_biz_idx").on(t.business, t.dimension, t.date),
]);

export const adsApiUsage = pgTable("ads_api_usage", {
  platform: text("platform").$type<AdPlatform>().notNull(),
  accountId: text("account_id").notNull(),
  date: date("date").notNull(),
  ops: integer("ops").notNull().default(0),
  errors: integer("errors").notNull().default(0),
  throttlePctMax: real("throttle_pct_max").notNull().default(0),
}, (t) => [primaryKey({ columns: [t.platform, t.accountId, t.date] })]);

/** ECB reference rates: `rate` = units of `currency` per 1 EUR (EUR amount = amount / rate). `manual` rows are the owner's own. */
export const fxDaily = pgTable("fx_daily", {
  day: date("day").notNull(),
  currency: text("currency").notNull(),
  rate: numeric("rate", { precision: 18, scale: 8 }).notNull(),
  source: text("source").$type<"ecb" | "manual">().notNull().default("ecb"),
  fetchedAt: ts("fetched_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.day, t.currency] })]);

export const ADS2_TABLES = ["ad_accounts", "ad_binding_rules", "ads_objects", "ads_stats_daily", "ads_breakdowns_daily", "ads_api_usage", "fx_daily"] as const;
