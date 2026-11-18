-- 0019 M2 Google (Google Ads read-only sync, keywords, search terms, rules A1-A7/G11). Forward-only, additive; the only DROP is the rebuilt view ads_daily_v.
-- ROLLBACK PLAN (manual; pg_dump first): deploy the previous image, then
--   DROP VIEW ads_daily_v; re-create it from drizzle/0018 snapshot (the CREATE VIEW block of 0017);
--   DROP TABLE ads_keyword_daily, ads_negatives, ads_search_terms_daily, google_recommendations, kw_keywords, kw_metrics_monthly,
--     kw_negative_items, kw_negative_lists, kw_positions_daily, landing_pages;
--   ALTER TABLE ads_stats_daily DROP COLUMN conversions, DROP COLUMN conversions_value_cents, DROP COLUMN search_is, DROP COLUMN search_budget_lost_is,
--     DROP COLUMN search_rank_lost_is, DROP COLUMN top_imp_pct, DROP COLUMN abs_top_imp_pct;
--   DELETE FROM drizzle.__drizzle_migrations WHERE created_at = <folderMillis of 0019>. Roll 0019 back before 0018.
CREATE TABLE "ads_keyword_daily" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" text NOT NULL,
	"business" "business",
	"campaign_external_id" text NOT NULL,
	"ad_group_external_id" text NOT NULL,
	"object_external_id" text NOT NULL,
	"keyword_text" text DEFAULT '' NOT NULL,
	"match_type" text,
	"date" date NOT NULL,
	"quality_score" integer,
	"qs_ctr" text,
	"qs_ad_relevance" text,
	"qs_landing" text,
	"cpc_bid_cents" integer,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ads_negatives" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business",
	"platform" text DEFAULT 'google' NOT NULL,
	"account_id" text DEFAULT '' NOT NULL,
	"level" text NOT NULL,
	"target_external_id" text DEFAULT '' NOT NULL,
	"text" text NOT NULL,
	"match_type" text DEFAULT 'phrase' NOT NULL,
	"status" text DEFAULT 'proposed' NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"list_id" uuid,
	"card_id" uuid,
	"action_id" uuid,
	"attached_campaigns" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"set_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"synced_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "ads_search_terms_daily" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" text NOT NULL,
	"campaign_external_id" text NOT NULL,
	"ad_group_external_id" text DEFAULT '' NOT NULL,
	"business" "business",
	"date" date NOT NULL,
	"search_term" text NOT NULL,
	"matched_keyword" text DEFAULT '' NOT NULL,
	"match_type" text,
	"source_view" text DEFAULT 'search_term_view' NOT NULL,
	"term_status" text,
	"clicks" integer DEFAULT 0 NOT NULL,
	"impressions" integer DEFAULT 0 NOT NULL,
	"cost_cents" integer DEFAULT 0 NOT NULL,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"conversions" real DEFAULT 0 NOT NULL,
	"crm_leads" integer DEFAULT 0 NOT NULL,
	"ai_label" text,
	"ai_reason" text,
	"human_label" text,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "google_recommendations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business",
	"account_id" text DEFAULT '' NOT NULL,
	"object_external_id" text DEFAULT '' NOT NULL,
	"resource_name" text DEFAULT '' NOT NULL,
	"type" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"signature" text NOT NULL,
	"our_verdict" text DEFAULT 'disputed' NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "kw_keywords" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"lang" text NOT NULL,
	"text" text NOT NULL,
	"normalized" text NOT NULL,
	"cluster" text DEFAULT '' NOT NULL,
	"intent" text DEFAULT 'warm' NOT NULL,
	"status" text DEFAULT 'idea' NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"google_object_id" text,
	"landing_page_id" uuid,
	"watch_serp" boolean DEFAULT false NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kw_metrics_monthly" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"keyword_id" uuid NOT NULL,
	"month" date NOT NULL,
	"geo" text DEFAULT '2428' NOT NULL,
	"lang" text NOT NULL,
	"avg_monthly_searches" integer,
	"range_low" integer,
	"range_high" integer,
	"monthly" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"competition" text,
	"competition_index" integer,
	"bid_low_micros" bigint,
	"bid_high_micros" bigint,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kw_negative_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"list_id" uuid NOT NULL,
	"text" text NOT NULL,
	"match_type" text DEFAULT 'phrase' NOT NULL,
	"status" text DEFAULT 'proposed' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kw_negative_lists" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"name" text NOT NULL,
	"lang" text DEFAULT 'all' NOT NULL,
	"kind" text DEFAULT 'custom' NOT NULL,
	"google_shared_set_id" text,
	"status" text DEFAULT 'proposed' NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kw_positions_daily" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"keyword_id" uuid NOT NULL,
	"date" date NOT NULL,
	"our_ad_position" integer,
	"our_ad_share_pct" integer,
	"our_organic_position" integer,
	"local_pack" boolean DEFAULT false NOT NULL,
	"advertisers_count" integer
);
--> statement-breakpoint
CREATE TABLE "landing_pages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"lang" text NOT NULL,
	"url" text NOT NULL,
	"kind" text DEFAULT 'landing' NOT NULL,
	"status" text DEFAULT 'unknown' NOT NULL,
	"last_check_at" timestamp with time zone,
	"last_status" integer,
	"last_ms" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP VIEW "public"."ads_daily_v";--> statement-breakpoint
ALTER TABLE "ads_stats_daily" ADD COLUMN "conversions" real;--> statement-breakpoint
ALTER TABLE "ads_stats_daily" ADD COLUMN "conversions_value_cents" integer;--> statement-breakpoint
ALTER TABLE "ads_stats_daily" ADD COLUMN "search_is" real;--> statement-breakpoint
ALTER TABLE "ads_stats_daily" ADD COLUMN "search_budget_lost_is" real;--> statement-breakpoint
ALTER TABLE "ads_stats_daily" ADD COLUMN "search_rank_lost_is" real;--> statement-breakpoint
ALTER TABLE "ads_stats_daily" ADD COLUMN "top_imp_pct" real;--> statement-breakpoint
ALTER TABLE "ads_stats_daily" ADD COLUMN "abs_top_imp_pct" real;--> statement-breakpoint
CREATE UNIQUE INDEX "ads_keyword_daily_key_idx" ON "ads_keyword_daily" USING btree ("account_id","object_external_id","date");--> statement-breakpoint
CREATE INDEX "ads_keyword_daily_biz_idx" ON "ads_keyword_daily" USING btree ("business","date");--> statement-breakpoint
CREATE UNIQUE INDEX "ads_negatives_key_idx" ON "ads_negatives" USING btree ("account_id","level","target_external_id","text","match_type");--> statement-breakpoint
CREATE INDEX "ads_negatives_biz_idx" ON "ads_negatives" USING btree ("business","status");--> statement-breakpoint
CREATE UNIQUE INDEX "ads_search_terms_key_idx" ON "ads_search_terms_daily" USING btree ("account_id","campaign_external_id","ad_group_external_id","date","search_term","matched_keyword");--> statement-breakpoint
CREATE INDEX "ads_search_terms_biz_idx" ON "ads_search_terms_daily" USING btree ("business","date");--> statement-breakpoint
CREATE INDEX "ads_search_terms_term_idx" ON "ads_search_terms_daily" USING btree ("account_id","search_term");--> statement-breakpoint
CREATE UNIQUE INDEX "google_recommendations_sig_idx" ON "google_recommendations" USING btree ("account_id","signature");--> statement-breakpoint
CREATE INDEX "google_recommendations_biz_idx" ON "google_recommendations" USING btree ("business","fetched_at");--> statement-breakpoint
CREATE UNIQUE INDEX "kw_keywords_key_idx" ON "kw_keywords" USING btree ("business","lang","normalized");--> statement-breakpoint
CREATE INDEX "kw_keywords_biz_idx" ON "kw_keywords" USING btree ("business","cluster");--> statement-breakpoint
CREATE UNIQUE INDEX "kw_metrics_monthly_key_idx" ON "kw_metrics_monthly" USING btree ("keyword_id","month","geo","lang");--> statement-breakpoint
CREATE UNIQUE INDEX "kw_negative_items_key_idx" ON "kw_negative_items" USING btree ("list_id","text","match_type");--> statement-breakpoint
CREATE UNIQUE INDEX "kw_negative_lists_key_idx" ON "kw_negative_lists" USING btree ("business","name");--> statement-breakpoint
CREATE UNIQUE INDEX "kw_positions_daily_key_idx" ON "kw_positions_daily" USING btree ("keyword_id","date");--> statement-breakpoint
CREATE UNIQUE INDEX "landing_pages_url_idx" ON "landing_pages" USING btree ("business","lang","url");--> statement-breakpoint
CREATE INDEX "landing_pages_biz_idx" ON "landing_pages" USING btree ("business");--> statement-breakpoint
CREATE VIEW "public"."ads_daily_v" AS (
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
  from st t);