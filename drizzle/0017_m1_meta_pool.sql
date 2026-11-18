-- 0017 M1 (Meta read-only + material pool + bot intake). Forward-only; additive except the view ads_daily_v (dropped and re-created).
-- ROLLBACK PLAN (manual, only before any M1 data matters; take a pg_dump first):
--   1. stop web + worker; deploy the previous image (b768d05) — it does not read the new tables/columns;
--   2. DROP VIEW ads_daily_v; re-create it from drizzle/0016_m0_security_scope_ads.sql (the CREATE VIEW block);
--   3. DROP TABLE material_collection_items, material_collections, material_consents, material_source_files, material_usages,
--      ad_accounts, ad_binding_rules, ads_api_usage, ads_breakdowns_daily, ads_objects, ads_stats_daily, fx_daily;
--   4. ALTER TABLE telegram_sessions DROP COLUMN pending_material_ids, DROP COLUMN pending_business, DROP COLUMN pending_people;
--      ALTER TABLE ads_activity DROP COLUMN platform;
--      ALTER TABLE material_items DROP COLUMN body, title, tags_manual, season, orientation, rights, author_kind, author_label, rights_until,
--        rights_confirmed_by, rights_confirmed_at, hold_reason, ingest_state, ingest_error, source_state, uses_count, last_used_at, phash, ad_ready;
--   5. DELETE FROM drizzle.__drizzle_migrations WHERE created_at = <folderMillis of 0017 in meta/_journal.json>.
--   Existing rows of ad_insights_daily / ads_ad_daily / material_items are never rewritten by this migration (ALTERs only add columns with defaults).
CREATE TABLE "material_collection_items" (
	"collection_id" uuid NOT NULL,
	"material_id" uuid NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "material_collection_items_collection_id_material_id_pk" PRIMARY KEY("collection_id","material_id")
);
--> statement-breakpoint
CREATE TABLE "material_collections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business",
	"kind" text DEFAULT 'auto_batch' NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"note" text,
	"shot_on" date,
	"consent_scope" text,
	"consent_note" text,
	"source_ref" text,
	"chat_id" text,
	"people_ok" boolean DEFAULT false NOT NULL,
	"people_ok_by" uuid,
	"people_ok_at" timestamp with time zone,
	"pending_business" text,
	"pending_people" text,
	"prompt_message_id" bigint,
	"summary_sent_at" timestamp with time zone,
	"last_item_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "material_consents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"material_id" uuid NOT NULL,
	"collection_id" uuid,
	"consent_record_id" uuid,
	"contact_id" uuid,
	"scope" text NOT NULL,
	"basis" text NOT NULL,
	"policy_version" text NOT NULL,
	"obtained_by" uuid,
	"obtained_at" timestamp with time zone DEFAULT now() NOT NULL,
	"valid_until" timestamp with time zone NOT NULL,
	"guardian" boolean DEFAULT false NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by" text,
	"revoke_reason" text,
	"renewal_notified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "material_source_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_id" uuid,
	"source_kind" text DEFAULT 'telegram' NOT NULL,
	"external_id" text NOT NULL,
	"external_revision" text,
	"name" text,
	"mime" text,
	"size" bigint,
	"material_id" uuid,
	"state" text DEFAULT 'queued' NOT NULL,
	"skip_reason" text,
	"chat_id" text,
	"message_id" bigint,
	"collection_id" uuid,
	"file_id" text,
	"compressed" boolean DEFAULT false NOT NULL,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "material_usages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"material_id" uuid NOT NULL,
	"asset_id" uuid,
	"post_id" uuid,
	"role" text NOT NULL,
	"slide_index" integer,
	"ad_object_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "ad_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"platform" text NOT NULL,
	"external_id" text NOT NULL,
	"login_customer_id" text,
	"name" text DEFAULT '' NOT NULL,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"timezone" text DEFAULT 'Europe/Riga' NOT NULL,
	"default_business" "business",
	"credential_id" uuid,
	"access_level" text,
	"status" text DEFAULT 'active' NOT NULL,
	"payer_entity" text,
	"sync_enabled" boolean DEFAULT false NOT NULL,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"sync_state" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"last_error" text,
	"synced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ad_binding_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"platform" text,
	"account_id" text,
	"kind" text NOT NULL,
	"pattern" text,
	"object_external_id" text,
	"business" "business" NOT NULL,
	"priority" integer DEFAULT 100 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ads_api_usage" (
	"platform" text NOT NULL,
	"account_id" text NOT NULL,
	"date" date NOT NULL,
	"ops" integer DEFAULT 0 NOT NULL,
	"errors" integer DEFAULT 0 NOT NULL,
	"throttle_pct_max" real DEFAULT 0 NOT NULL,
	CONSTRAINT "ads_api_usage_platform_account_id_date_pk" PRIMARY KEY("platform","account_id","date")
);
--> statement-breakpoint
CREATE TABLE "ads_breakdowns_daily" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"platform" text NOT NULL,
	"account_id" text NOT NULL,
	"level" text DEFAULT 'campaign' NOT NULL,
	"object_external_id" text NOT NULL,
	"campaign_external_id" text NOT NULL,
	"business" "business",
	"date" date NOT NULL,
	"dimension" text NOT NULL,
	"value" text NOT NULL,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"spend_cents" integer DEFAULT 0 NOT NULL,
	"impressions" integer DEFAULT 0 NOT NULL,
	"reach" integer,
	"clicks" integer DEFAULT 0 NOT NULL,
	"leads" integer DEFAULT 0 NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ads_objects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"platform" text NOT NULL,
	"account_id" text NOT NULL,
	"level" text NOT NULL,
	"external_id" text NOT NULL,
	"parent_external_id" text,
	"campaign_external_id" text,
	"business" "business",
	"binding_source" text DEFAULT 'none' NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"status" text,
	"effective_status" text,
	"objective" text,
	"bid_strategy" text,
	"budget_daily_cents" integer,
	"budget_lifetime_cents" integer,
	"budget_resource" text,
	"budget_shared" boolean DEFAULT false NOT NULL,
	"learning_state" text,
	"lang" text,
	"intent" text,
	"naming_ok" boolean DEFAULT false NOT NULL,
	"creative" jsonb,
	"material_id" uuid,
	"keyword_text" text,
	"match_type" text,
	"fingerprint" text,
	"flags" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "ads_stats_daily" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"platform" text NOT NULL,
	"account_id" text NOT NULL,
	"level" text NOT NULL,
	"object_external_id" text NOT NULL,
	"campaign_external_id" text NOT NULL,
	"business" "business",
	"date" date NOT NULL,
	"source" text DEFAULT 'api' NOT NULL,
	"spend_cents" integer DEFAULT 0 NOT NULL,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"impressions" integer DEFAULT 0 NOT NULL,
	"reach" integer,
	"frequency" real,
	"clicks" integer DEFAULT 0 NOT NULL,
	"link_clicks" integer DEFAULT 0 NOT NULL,
	"platform_results" integer DEFAULT 0 NOT NULL,
	"leads" integer DEFAULT 0 NOT NULL,
	"messages" integer DEFAULT 0 NOT NULL,
	"purchases" integer DEFAULT 0 NOT NULL,
	"purchase_value_cents" integer DEFAULT 0 NOT NULL,
	"video_3s" integer,
	"video_thruplay" integer,
	"video_p25" integer,
	"video_p50" integer,
	"video_p75" integer,
	"video_p100" integer,
	"invalid_clicks" integer,
	"quality_ranking" text,
	"engagement_ranking" text,
	"conversion_ranking" text,
	"actions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fx_daily" (
	"day" date NOT NULL,
	"currency" text NOT NULL,
	"rate" numeric(18, 8) NOT NULL,
	"source" text DEFAULT 'ecb' NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fx_daily_day_currency_pk" PRIMARY KEY("day","currency")
);
--> statement-breakpoint
DROP VIEW "public"."ads_daily_v";--> statement-breakpoint
ALTER TABLE "telegram_sessions" ADD COLUMN "pending_material_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "telegram_sessions" ADD COLUMN "pending_business" text;--> statement-breakpoint
ALTER TABLE "telegram_sessions" ADD COLUMN "pending_people" text;--> statement-breakpoint
ALTER TABLE "ads_activity" ADD COLUMN "platform" text DEFAULT 'meta' NOT NULL;--> statement-breakpoint
ALTER TABLE "material_items" ADD COLUMN "body" text;--> statement-breakpoint
ALTER TABLE "material_items" ADD COLUMN "title" text;--> statement-breakpoint
ALTER TABLE "material_items" ADD COLUMN "tags_manual" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "material_items" ADD COLUMN "season" text;--> statement-breakpoint
ALTER TABLE "material_items" ADD COLUMN "orientation" text;--> statement-breakpoint
ALTER TABLE "material_items" ADD COLUMN "rights" text DEFAULT 'own' NOT NULL;--> statement-breakpoint
ALTER TABLE "material_items" ADD COLUMN "author_kind" text DEFAULT 'owner' NOT NULL;--> statement-breakpoint
ALTER TABLE "material_items" ADD COLUMN "author_label" text;--> statement-breakpoint
ALTER TABLE "material_items" ADD COLUMN "rights_until" date;--> statement-breakpoint
ALTER TABLE "material_items" ADD COLUMN "rights_confirmed_by" uuid;--> statement-breakpoint
ALTER TABLE "material_items" ADD COLUMN "rights_confirmed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "material_items" ADD COLUMN "hold_reason" text;--> statement-breakpoint
ALTER TABLE "material_items" ADD COLUMN "ingest_state" text DEFAULT 'done' NOT NULL;--> statement-breakpoint
ALTER TABLE "material_items" ADD COLUMN "ingest_error" text;--> statement-breakpoint
ALTER TABLE "material_items" ADD COLUMN "source_state" text DEFAULT 'live' NOT NULL;--> statement-breakpoint
ALTER TABLE "material_items" ADD COLUMN "uses_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "material_items" ADD COLUMN "last_used_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "material_items" ADD COLUMN "phash" bigint;--> statement-breakpoint
ALTER TABLE "material_items" ADD COLUMN "ad_ready" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "material_collection_items_material_idx" ON "material_collection_items" USING btree ("material_id");--> statement-breakpoint
CREATE UNIQUE INDEX "material_collections_source_ref_uq" ON "material_collections" USING btree ("source_ref") WHERE "material_collections"."source_ref" is not null;--> statement-breakpoint
CREATE INDEX "material_collections_biz_idx" ON "material_collections" USING btree ("business","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "material_consents_material_idx" ON "material_consents" USING btree ("material_id","scope");--> statement-breakpoint
CREATE INDEX "material_consents_contact_idx" ON "material_consents" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "material_consents_collection_idx" ON "material_consents" USING btree ("collection_id");--> statement-breakpoint
CREATE UNIQUE INDEX "material_source_files_uq" ON "material_source_files" USING btree (coalesce("source_id", '00000000-0000-0000-0000-000000000000'::uuid),"external_id");--> statement-breakpoint
CREATE INDEX "material_source_files_collection_idx" ON "material_source_files" USING btree ("collection_id","state");--> statement-breakpoint
CREATE INDEX "material_source_files_material_idx" ON "material_source_files" USING btree ("material_id");--> statement-breakpoint
CREATE INDEX "material_usages_material_idx" ON "material_usages" USING btree ("material_id");--> statement-breakpoint
CREATE INDEX "material_usages_post_idx" ON "material_usages" USING btree ("post_id");--> statement-breakpoint
CREATE UNIQUE INDEX "material_usages_post_uq" ON "material_usages" USING btree ("post_id","material_id","role",coalesce("slide_index", -1)) WHERE "material_usages"."post_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "material_usages_ad_uq" ON "material_usages" USING btree ("ad_object_id","material_id") WHERE "material_usages"."ad_object_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "ad_accounts_ext_idx" ON "ad_accounts" USING btree ("platform","external_id");--> statement-breakpoint
CREATE INDEX "ad_binding_rules_kind_idx" ON "ad_binding_rules" USING btree ("kind","priority");--> statement-breakpoint
CREATE UNIQUE INDEX "ads_breakdowns_key_idx" ON "ads_breakdowns_daily" USING btree ("platform","level","object_external_id","date","dimension","value");--> statement-breakpoint
CREATE INDEX "ads_breakdowns_biz_idx" ON "ads_breakdowns_daily" USING btree ("business","dimension","date");--> statement-breakpoint
CREATE UNIQUE INDEX "ads_objects_ext_idx" ON "ads_objects" USING btree ("platform","external_id","level");--> statement-breakpoint
CREATE INDEX "ads_objects_biz_idx" ON "ads_objects" USING btree ("business","level","status");--> statement-breakpoint
CREATE INDEX "ads_objects_campaign_idx" ON "ads_objects" USING btree ("campaign_external_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ads_stats_daily_key_idx" ON "ads_stats_daily" USING btree ("platform","level","object_external_id","date","source");--> statement-breakpoint
CREATE INDEX "ads_stats_daily_biz_idx" ON "ads_stats_daily" USING btree ("business","date");--> statement-breakpoint
CREATE INDEX "ads_stats_daily_campaign_idx" ON "ads_stats_daily" USING btree ("campaign_external_id","date");--> statement-breakpoint
CREATE INDEX "material_items_source_idx" ON "material_items" USING btree ("source_kind","source_state");--> statement-breakpoint
CREATE INDEX "material_items_tags_ai_gin" ON "material_items" USING gin ("tags_ai");--> statement-breakpoint
CREATE INDEX "material_items_tags_manual_gin" ON "material_items" USING gin ("tags_manual");--> statement-breakpoint
CREATE INDEX "material_items_phash_idx" ON "material_items" USING btree ("phash");--> statement-breakpoint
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
    from ads_stats_daily s where s.source = 'api' and s.level = 'ad'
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
      when t.source = 'api' then t.level = 'ad'
      else not exists (select 1 from api_new n where n.platform = t.platform and n.date = t.date and (n.business is not distinct from t.business or n.campaign_id = t.campaign_id))
        and (t.platform <> 'meta' or not exists (select 1 from api_old p where p.date = t.date and (p.business is not distinct from t.business or p.campaign_id = t.campaign_id))) end as in_totals,
    t.link_clicks, t.video_3s, t.video_thruplay, t.spend_native_cents, t.native_currency, t.fx_missing,
    case when t.source = 'api' then true
      else not exists (select 1 from ads_stats_daily x where x.source = 'api' and x.level = 'ad' and x.platform = t.platform and x.object_external_id = t.ad_id and x.date = t.date) end as in_detail
  from st t);