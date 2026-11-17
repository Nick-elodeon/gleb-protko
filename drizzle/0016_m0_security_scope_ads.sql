CREATE TABLE "material_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business",
	"kind" text NOT NULL,
	"asset_id" uuid,
	"note" text,
	"description" text,
	"tags_ai" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"captured_at" timestamp with time zone,
	"state" text DEFAULT 'inbox' NOT NULL,
	"people_state" text DEFAULT 'unknown' NOT NULL,
	"people_source" text,
	"people_set_by" uuid,
	"people_set_at" timestamp with time zone,
	"minors_possible" boolean DEFAULT false NOT NULL,
	"sensitive" boolean DEFAULT false NOT NULL,
	"ai_allowed" boolean DEFAULT false NOT NULL,
	"ai_allowed_by" uuid,
	"ai_allowed_at" timestamp with time zone,
	"source_kind" text DEFAULT 'web' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "integration_credentials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"business" "business",
	"label" text DEFAULT '' NOT NULL,
	"auth_mode" text NOT NULL,
	"secret_cipher" text,
	"secret_kid" text,
	"secret_hint" text,
	"scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"health" text DEFAULT 'unknown' NOT NULL,
	"health_checked_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"connected_by" uuid,
	"approval_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "marketing_targets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"platform" text,
	"metric" text NOT NULL,
	"target_cents" integer,
	"target_ratio" real,
	"avg_check_cents" integer,
	"margin_pct" real,
	"monthly_budget_cents" integer,
	"daily_cap_cents" integer,
	"assumptions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"valid_from" date NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "material_items_biz_state_idx" ON "material_items" USING btree ("business","state","captured_at" desc,"id");--> statement-breakpoint
CREATE INDEX "material_items_asset_idx" ON "material_items" USING btree ("asset_id");--> statement-breakpoint
CREATE INDEX "integration_credentials_provider_status_idx" ON "integration_credentials" USING btree ("provider","status");--> statement-breakpoint
CREATE UNIQUE INDEX "marketing_targets_key_idx" ON "marketing_targets" USING btree ("business","metric",coalesce("platform", ''),"valid_from");--> statement-breakpoint
CREATE INDEX "marketing_targets_biz_idx" ON "marketing_targets" USING btree ("business","metric","valid_from");--> statement-breakpoint
CREATE INDEX "assets_sha256_idx" ON "assets" USING btree ("sha256");--> statement-breakpoint
CREATE VIEW "public"."ads_daily_v" AS (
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
  ) as in_totals from csv);