/**
 * Marketing v2 foundation (MARKETING-PLAN §5.1, §5.3; migration `m0_scope_ads`, package M0-4).
 *  - `marketing_targets`: goals and unit-economics assumptions per business (cost of a lead / booking / measure, monthly budget, margin).
 *  - `ads_daily_v`: THE single read model of daily ad data. Union of the campaign-level API sync (`ad_insights_daily`) and the
 *    ad-level CSV / manual upload (`ads_ad_daily`). Readers go through `src/lib/ads/repo.ts`, never to the two tables directly.
 *    `in_totals` says whether a row takes part in sums: an API row always does; a CSV row does not when the API already has the same
 *    business on that date (or the same campaign): «API главнее для той же даты», no double counting. CSV rows stay readable
 *    (`in_totals = false`) as an ad-level drill-down. M1 (`ads_stats_daily`) will extend this view with a new migration.
 */
import { pgTable, pgView, uuid, text, integer, real, jsonb, date, boolean, uniqueIndex, index } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { businessEnum } from "./core";
import { ts } from "./_helpers";


/**
 * Secrets of marketing integrations (M0-2, MARKETING-PLAN §5.1 / §6.1). C4: only `encrypt()` (keyring, `secret_kid`),
 * decrypted in memory for one call; the browser sees `secret_hint` (last 4). Revoking deletes the ciphertext at once.
 */
export type IntegrationProvider = "meta_ads" | "google_ads" | "google_drive" | "google_oauth" | "serp" | "meta_capi" | "google_datamanager";
export type IntegrationAuthMode = "system_user_token" | "service_account" | "oauth_refresh" | "api_login";
export type IntegrationStatus = "pending" | "active" | "broken" | "revoked";

export const integrationCredentials = pgTable("integration_credentials", {
  id: uuid("id").primaryKey().defaultRandom(),
  provider: text("provider").$type<IntegrationProvider>().notNull(),
  business: businessEnum("business"),
  label: text("label").notNull().default(""),
  authMode: text("auth_mode").$type<IntegrationAuthMode>().notNull(),
  secretCipher: text("secret_cipher"),
  secretKid: text("secret_kid"),
  secretHint: text("secret_hint"),
  scopes: jsonb("scopes").$type<string[]>().notNull().default([]),
  /** Non-secret facts: service account e-mail, app id, access level. Never a secret (checked on save). */
  meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
  status: text("status").$type<IntegrationStatus>().notNull().default("pending"),
  /** ok | expiring | broken | unknown */
  health: text("health").notNull().default("unknown"),
  healthCheckedAt: ts("health_checked_at"),
  expiresAt: ts("expires_at"),
  connectedBy: uuid("connected_by"),
  approvalId: uuid("approval_id"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  revokedAt: ts("revoked_at"),
}, (t) => [index("integration_credentials_provider_status_idx").on(t.provider, t.status)]);
export type IntegrationCredential = typeof integrationCredentials.$inferSelect;


export const TARGET_METRICS = ["cpl", "cost_per_booking", "cost_per_measure", "cac", "roas", "budget"] as const;
export type TargetMetric = (typeof TARGET_METRICS)[number];

export type TargetAssumptions = {
  /** A7: cost of one measuring visit, cents (HomeStory). */
  measureCostCents?: number;
  /** Which assumptions the owner has confirmed (A3/A6/A7/A5/B1): the rest show the badge «допущение». */
  confirmed?: string[];
};

export const marketingTargets = pgTable("marketing_targets", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  /** null = all platforms. */
  platform: text("platform"),
  metric: text("metric").$type<TargetMetric>().notNull(),
  targetCents: integer("target_cents"),
  targetRatio: real("target_ratio"),
  avgCheckCents: integer("avg_check_cents"),
  marginPct: real("margin_pct"),
  monthlyBudgetCents: integer("monthly_budget_cents"),
  dailyCapCents: integer("daily_cap_cents"),
  assumptions: jsonb("assumptions").$type<TargetAssumptions>().notNull().default({}),
  validFrom: date("valid_from").notNull(),
  updatedBy: uuid("updated_by"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("marketing_targets_key_idx").on(t.business, t.metric, sql`coalesce(${t.platform}, '')`, t.validFrom),
  index("marketing_targets_biz_idx").on(t.business, t.metric, t.validFrom),
]);

export const ADS_DAILY_VIEW_SQL = sql`
  with api as (
    select 'api'::text as source, i.day as date, i.business::text as business, 'meta'::text as platform, ''::text as account_id, 'campaign'::text as level,
      i.campaign_id as campaign_id, i.campaign_name as campaign_name, null::text as adset_id, null::text as ad_id, null::text as ad_name, null::text as creative_name,
      round(i.spend * 100)::integer as spend_cents, 'EUR'::text as currency, i.impressions as impressions, i.reach as reach, i.clicks as clicks,
      (i.leads + i.messages) as leads, 0 as purchases, 0 as purchase_value_cents, null::real as frequency, null::timestamptz as synced_at
    from ad_insights_daily i
  ), csv as (
    select 'csv'::text as source, a.date as date, a.business::text as business, 'meta'::text as platform, a.account_id as account_id, 'ad'::text as level,
      a.campaign_id as campaign_id, a.campaign_name as campaign_name, a.adset_id as adset_id, a.ad_id as ad_id, a.ad_name as ad_name, a.creative_name as creative_name,
      a.spend_cents as spend_cents, a.currency as currency, a.impressions as impressions, a.reach as reach, a.clicks as clicks,
      a.leads as leads, a.purchases as purchases, a.purchase_value_cents as purchase_value_cents, a.frequency as frequency, a.synced_at as synced_at
    from ads_ad_daily a
  )
  select api.*, true as in_totals from api
  union all
  select csv.*, not exists (
    select 1 from api where api.date = csv.date and (api.business is not distinct from csv.business or api.campaign_id = csv.campaign_id)
  ) as in_totals from csv`;

/** Read-only: only `src/lib/ads/repo.ts` selects from it. */
export const adsDailyV = pgView("ads_daily_v", {
  source: text("source").$type<"api" | "csv">().notNull(),
  date: date("date").notNull(),
  business: text("business").$type<"polar" | "homestory">(),
  platform: text("platform").notNull(),
  accountId: text("account_id").notNull(),
  level: text("level").$type<"campaign" | "ad">().notNull(),
  campaignId: text("campaign_id").notNull(),
  campaignName: text("campaign_name"),
  adsetId: text("adset_id"),
  adId: text("ad_id"),
  adName: text("ad_name"),
  creativeName: text("creative_name"),
  spendCents: integer("spend_cents").notNull(),
  currency: text("currency").notNull(),
  impressions: integer("impressions").notNull(),
  reach: integer("reach"),
  clicks: integer("clicks").notNull(),
  leads: integer("leads").notNull(),
  purchases: integer("purchases").notNull(),
  purchaseValueCents: integer("purchase_value_cents").notNull(),
  frequency: real("frequency"),
  syncedAt: ts("synced_at"),
  inTotals: boolean("in_totals").notNull(),
}).as(ADS_DAILY_VIEW_SQL);

export const MKT_TABLES = ["marketing_targets"] as const;
