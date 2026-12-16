/**
 * Marketing v2 foundation (MARKETING-PLAN §5.1, §5.3; migration `m0_scope_ads`, package M0-4).
 *  - `marketing_targets`: goals and unit-economics assumptions per business (cost of a lead / booking / measure, monthly budget, margin).
 *  - `ads_daily_v`: THE single read model of daily ad data. Union of the campaign-level API sync (`ad_insights_daily`) and the
 *    ad-level CSV / manual upload (`ads_ad_daily`). Readers go through `src/lib/ads/repo.ts`, never to the two tables directly.
 *    `in_totals` says whether a row takes part in sums: an API row always does; a CSV row does not when the API already has the same
 *    business on that date (or the same campaign): «API главнее для той же даты», no double counting. CSV rows stay readable
 *    (`in_totals = false`) as an ad-level drill-down. M1 (`m1_meta`) extends it with `ads_stats_daily` (Meta API), `fx_daily` (EUR conversion) and the detail / FX flags.
 */
import { pgTable, pgView, uuid, text, integer, real, jsonb, date, boolean, uniqueIndex, index } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { businessEnum } from "./core";
import { ts } from "./_helpers";


/**
 * Secrets of marketing integrations (M0-2, MARKETING-PLAN §5.1 / §6.1). C4: only `encrypt()` (keyring, `secret_kid`),
 * decrypted in memory for one call; the browser sees `secret_hint` (last 4). Revoking deletes the ciphertext at once.
 */
export type IntegrationProvider = "meta_ads" | "google_ads" | "google_sa" | "google_drive" | "google_oauth" | "serp" | "meta_capi" | "google_datamanager" | "meta_ad_library" | "altegio" | "mail_box" | "whatsapp" | "bitrix" | "stt";
export type IntegrationAuthMode = "system_user_token" | "service_account" | "oauth_refresh" | "api_login" | "app_password" | "webhook_url" | "api_key";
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
  with api_old as (
    select 'api'::text as source, i.day as date, i.business::text as business, 'meta'::text as platform, ''::text as account_id, 'campaign'::text as level,
      i.campaign_id as campaign_id, i.campaign_name as campaign_name, null::text as adset_id, null::text as ad_id, null::text as ad_name, null::text as creative_name,
      round(i.spend * 100)::integer as spend_cents, 'EUR'::text as currency, i.impressions as impressions, i.reach as reach, i.clicks as clicks,
      (i.leads + i.messages) as leads, 0 as purchases, 0 as purchase_value_cents, null::real as frequency, null::timestamptz as synced_at,
      0 as link_clicks, null::integer as video_3s, null::integer as video_thruplay,
      round(i.spend * 100)::integer as spend_native_cents, 'EUR'::text as native_currency, false as fx_missing
    from ad_insights_daily i
  ), st as (
    select s.source, s.date, s.business::text as business, s.platform, s.account_id, s.level, s.campaign_external_id as campaign_id,
      oc.name as campaign_name, oa.parent_external_id as adset_id, case when s.level = 'ad' then s.object_external_id end as ad_id,
      oa.name as ad_name, oa.creative ->> 'name' as creative_name,
      case when s.currency = 'EUR' then s.spend_cents when fx.rate is not null then round(s.spend_cents / fx.rate)::integer else 0 end as spend_cents,
      case when s.currency = 'EUR' or fx.rate is not null then 'EUR' else s.currency end as currency,
      s.impressions, s.reach, s.clicks, (s.leads + s.messages) as leads, s.purchases, s.purchase_value_cents, s.frequency, s.synced_at,
      s.link_clicks, s.video_3s, s.video_thruplay, s.spend_cents as spend_native_cents, s.currency as native_currency,
      (s.currency <> 'EUR' and fx.rate is null) as fx_missing, s.object_external_id as object_id
    from ads_stats_daily s
    left join lateral (select f.rate from fx_daily f where f.currency = s.currency and f.day <= s.date and f.day >= s.date - 10 order by f.day desc limit 1) fx on true
    left join ads_objects oc on oc.platform = s.platform and oc.level = 'campaign' and oc.external_id = s.campaign_external_id
    left join ads_objects oa on oa.platform = s.platform and oa.level = 'ad' and oa.external_id = s.object_external_id and s.level = 'ad'
  ), csv as (
    select 'csv'::text as source, a.date as date, a.business::text as business, 'meta'::text as platform, a.account_id as account_id, 'ad'::text as level,
      a.campaign_id as campaign_id, a.campaign_name as campaign_name, a.adset_id as adset_id, a.ad_id as ad_id, a.ad_name as ad_name, a.creative_name as creative_name,
      a.spend_cents as spend_cents, a.currency as currency, a.impressions as impressions, a.reach as reach, a.clicks as clicks,
      a.leads as leads, a.purchases as purchases, a.purchase_value_cents as purchase_value_cents, a.frequency as frequency, a.synced_at as synced_at,
      0 as link_clicks, null::integer as video_3s, null::integer as video_thruplay,
      a.spend_cents as spend_native_cents, a.currency as native_currency, false as fx_missing
    from ads_ad_daily a
  ), api_new as (
    select distinct s.platform, s.date, s.business::text as business, s.campaign_external_id as campaign_id
    from ads_stats_daily s where s.source = 'api' and ((s.platform = 'google' and s.level = 'campaign') or (s.platform <> 'google' and s.level = 'ad'))
      and (s.currency = 'EUR' or exists (select 1 from fx_daily f where f.currency = s.currency and f.day <= s.date and f.day >= s.date - 10))
  )
  select o.source, o.date, o.business, o.platform, o.account_id, o.level, o.campaign_id, o.campaign_name, o.adset_id, o.ad_id, o.ad_name, o.creative_name,
    o.spend_cents, o.currency, o.impressions, o.reach, o.clicks, o.leads, o.purchases, o.purchase_value_cents, o.frequency, o.synced_at,
    not exists (select 1 from api_new n where n.platform = 'meta' and n.date = o.date and (n.business is not distinct from o.business or n.campaign_id = o.campaign_id)) as in_totals,
    o.link_clicks, o.video_3s, o.video_thruplay, o.spend_native_cents, o.native_currency, o.fx_missing, true as in_detail
  from api_old o
  union all
  select c.source, c.date, c.business, c.platform, c.account_id, c.level, c.campaign_id, c.campaign_name, c.adset_id, c.ad_id, c.ad_name, c.creative_name,
    c.spend_cents, c.currency, c.impressions, c.reach, c.clicks, c.leads, c.purchases, c.purchase_value_cents, c.frequency, c.synced_at,
    not exists (select 1 from api_old p where p.date = c.date and (p.business is not distinct from c.business or p.campaign_id = c.campaign_id))
      and not exists (select 1 from api_new n where n.platform = c.platform and n.date = c.date and (n.business is not distinct from c.business or n.campaign_id = c.campaign_id)) as in_totals,
    c.link_clicks, c.video_3s, c.video_thruplay, c.spend_native_cents, c.native_currency, c.fx_missing,
    not exists (select 1 from ads_stats_daily x where x.source = 'api' and x.level = 'ad' and x.platform = c.platform and x.object_external_id = c.ad_id and x.date = c.date) as in_detail
  from csv c
  union all
  select t.source, t.date, t.business, t.platform, t.account_id, t.level, t.campaign_id, t.campaign_name, t.adset_id, t.ad_id, t.ad_name, t.creative_name,
    t.spend_cents, t.currency, t.impressions, t.reach, t.clicks, t.leads, t.purchases, t.purchase_value_cents, t.frequency, t.synced_at,
    case when t.fx_missing then false
      when t.source = 'api' then (case when t.platform = 'google' then t.level = 'campaign' else t.level = 'ad' end)
      else not exists (select 1 from api_new n where n.platform = t.platform and n.date = t.date and (n.business is not distinct from t.business or n.campaign_id = t.campaign_id))
        and (t.platform <> 'meta' or not exists (select 1 from api_old p where p.date = t.date and (p.business is not distinct from t.business or p.campaign_id = t.campaign_id))) end as in_totals,
    t.link_clicks, t.video_3s, t.video_thruplay, t.spend_native_cents, t.native_currency, t.fx_missing,
    case when t.source = 'api' then true
      else not exists (select 1 from ads_stats_daily x where x.source = 'api' and x.level = 'ad' and x.platform = t.platform and x.object_external_id = t.ad_id and x.date = t.date) end as in_detail
  from st t`;

/** Read-only: only `src/lib/ads/repo.ts` selects from it. */
export const adsDailyV = pgView("ads_daily_v", {
  source: text("source").$type<"api" | "csv" | "manual">().notNull(),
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
  /** EUR cents (converted by the daily ECB rate); an account in another currency without a rate counts as 0 and `fx_missing`. */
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
  linkClicks: integer("link_clicks").notNull(),
  video3s: integer("video_3s"),
  videoThruplay: integer("video_thruplay"),
  spendNativeCents: integer("spend_native_cents").notNull(),
  nativeCurrency: text("native_currency").notNull(),
  /** The cabinet is not in EUR and `fx_daily` has no rate for the day: the row is out of the sums until a rate exists. */
  fxMissing: boolean("fx_missing").notNull(),
  /** Row for the ad-level breakdown (a CSV row shadowed by an API row of the same ad and day is not). */
  inDetail: boolean("in_detail").notNull(),
}).as(ADS_DAILY_VIEW_SQL);

export const MKT_TABLES = ["marketing_targets"] as const;
