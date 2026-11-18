-- M6 tracking (m6_tracking): end-to-end attribution, conversion return, calls, ad copy drafts. Only new tables; nothing existing is altered.
-- No site_hits here (M4 «Защита», separate legal basis). Consent purpose `ad_matching` / source `web_banner` are text values (no DDL).
-- ROLLBACK (manual, in this order): DROP TABLE ad_creative_drafts, call_events, ads_spend_recon, ads_ad_daily_actions, conversion_destinations,
--   conversion_deliveries, conversion_events, meta_leads, lead_attribution, visitor_links, touchpoints, tracking_sites;
--   then delete this migration's entry from drizzle.__drizzle_migrations. Nothing was sent to Meta / Google unless a destination was live.
--> statement-breakpoint
--> statement-breakpoint
--> statement-breakpoint
--> statement-breakpoint
--> statement-breakpoint
--> statement-breakpoint
--> statement-breakpoint
--> statement-breakpoint
--> statement-breakpoint
--> statement-breakpoint
--> statement-breakpoint
--> statement-breakpoint
CREATE TABLE "ad_creative_drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"post_id" uuid,
	"platform" text DEFAULT 'meta' NOT NULL,
	"language" text DEFAULT 'lv' NOT NULL,
	"headline" text DEFAULT '' NOT NULL,
	"primary_text" text DEFAULT '' NOT NULL,
	"cta" text DEFAULT '' NOT NULL,
	"landing_url" text DEFAULT '' NOT NULL,
	"campaign_name" text DEFAULT '' NOT NULL,
	"material_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"lint" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ads_ad_daily_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"platform" text NOT NULL,
	"business" "business",
	"campaign_id" text,
	"ad_id" text NOT NULL,
	"date" date NOT NULL,
	"action_type" text NOT NULL,
	"window" text NOT NULL,
	"count" real DEFAULT 0 NOT NULL,
	"value_cents" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ads_spend_recon" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"date" date NOT NULL,
	"business" "business",
	"platform" text NOT NULL,
	"account_id" text DEFAULT '' NOT NULL,
	"check" text NOT NULL,
	"a_cents" integer,
	"b_cents" integer,
	"diff_pct" real,
	"status" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "call_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"duration_sec" integer,
	"caller_hash" text,
	"number_label" text,
	"touch_id" uuid,
	"contact_id" uuid,
	"source_manual" text NOT NULL,
	"recording" text DEFAULT 'none' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "conversion_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversion_event_id" uuid NOT NULL,
	"destination_id" uuid NOT NULL,
	"destination" text NOT NULL,
	"seq" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"reason" text,
	"request_key" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"request_id" text,
	"response" jsonb,
	"error" text,
	"validate_only" boolean DEFAULT false NOT NULL,
	"value_cents" integer,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "conversion_destinations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"platform" text NOT NULL,
	"external_account_id" text NOT NULL,
	"login_account_id" text,
	"actions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"mode" text DEFAULT 'off' NOT NULL,
	"test_event_code" text,
	"credential_id" uuid,
	"test_since" timestamp with time zone,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "conversion_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"contact_id" uuid,
	"lead_attribution_id" uuid,
	"kind" text NOT NULL,
	"source_ref" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"value_cents" integer,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"event_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lead_attribution" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"contact_id" uuid NOT NULL,
	"deal_id" uuid,
	"order_id" uuid,
	"booking_id" text,
	"lead_kind" text NOT NULL,
	"source_ref" text NOT NULL,
	"lead_event_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"lead_at" timestamp with time zone NOT NULL,
	"first_touch_id" uuid,
	"last_touch_id" uuid,
	"platform" text DEFAULT 'unknown' NOT NULL,
	"campaign_id" text,
	"adset_id" text,
	"ad_id" text,
	"method" text DEFAULT 'unknown' NOT NULL,
	"confidence" text DEFAULT 'none' NOT NULL,
	"lookback_days" integer DEFAULT 14 NOT NULL,
	"unattributed_reason" text,
	"self_reported_source" text,
	"model_version" integer DEFAULT 1 NOT NULL,
	"spam" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "meta_leads" (
	"leadgen_id" text PRIMARY KEY NOT NULL,
	"business" "business",
	"page_id" text,
	"form_id" text,
	"ad_id" text,
	"adset_id" text,
	"campaign_id" text,
	"ad_name" text,
	"adset_name" text,
	"campaign_name" text,
	"created_time" timestamp with time zone,
	"contact_id" uuid,
	"deal_id" uuid,
	"field_names" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'received' NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"enriched_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "touchpoints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"site_id" uuid,
	"visitor_id" uuid,
	"contact_id" uuid,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"kind" text NOT NULL,
	"landing_path" text,
	"referrer_host" text,
	"utm_source" text,
	"utm_medium" text,
	"utm_campaign" text,
	"utm_content" text,
	"utm_term" text,
	"utm_id" text,
	"platform" text DEFAULT 'direct' NOT NULL,
	"campaign_id" text,
	"adset_id" text,
	"ad_id" text,
	"click_ids" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"naming_ok" boolean,
	"consent_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"ip_enc" text,
	"ua_hash" text,
	"ref_code" text,
	"event_id" text,
	"dedupe_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tracking_sites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"kind" text DEFAULT 'site' NOT NULL,
	"domain" text NOT NULL,
	"site_key" text NOT NULL,
	"allowed_origins" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"gtm_container_id" text,
	"cmp_vendor" text,
	"active" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "visitor_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"visitor_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"via" text NOT NULL,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "ad_creative_drafts_biz_idx" ON "ad_creative_drafts" USING btree ("business","status","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ads_ad_daily_actions_key_idx" ON "ads_ad_daily_actions" USING btree ("platform","ad_id","date","action_type","window");--> statement-breakpoint
CREATE INDEX "ads_ad_daily_actions_biz_idx" ON "ads_ad_daily_actions" USING btree ("business","date");--> statement-breakpoint
CREATE UNIQUE INDEX "ads_spend_recon_key_idx" ON "ads_spend_recon" USING btree ("date","platform","account_id","check");--> statement-breakpoint
CREATE INDEX "call_events_biz_idx" ON "call_events" USING btree ("business","started_at");--> statement-breakpoint
CREATE INDEX "call_events_contact_idx" ON "call_events" USING btree ("contact_id");--> statement-breakpoint
CREATE UNIQUE INDEX "conversion_deliveries_key_idx" ON "conversion_deliveries" USING btree ("conversion_event_id","destination_id","seq");--> statement-breakpoint
CREATE INDEX "conversion_deliveries_due_idx" ON "conversion_deliveries" USING btree ("destination_id","status","next_attempt_at");--> statement-breakpoint
CREATE UNIQUE INDEX "conversion_destinations_key_idx" ON "conversion_destinations" USING btree ("business","platform");--> statement-breakpoint
CREATE UNIQUE INDEX "conversion_events_key_idx" ON "conversion_events" USING btree ("kind","source_ref");--> statement-breakpoint
CREATE INDEX "conversion_events_biz_idx" ON "conversion_events" USING btree ("business","occurred_at");--> statement-breakpoint
CREATE INDEX "conversion_events_contact_idx" ON "conversion_events" USING btree ("contact_id");--> statement-breakpoint
CREATE UNIQUE INDEX "lead_attribution_ref_idx" ON "lead_attribution" USING btree ("source_ref");--> statement-breakpoint
CREATE INDEX "lead_attribution_biz_idx" ON "lead_attribution" USING btree ("business","lead_at");--> statement-breakpoint
CREATE INDEX "lead_attribution_contact_idx" ON "lead_attribution" USING btree ("contact_id","lead_at");--> statement-breakpoint
CREATE INDEX "meta_leads_biz_idx" ON "meta_leads" USING btree ("business","received_at");--> statement-breakpoint
CREATE INDEX "meta_leads_contact_idx" ON "meta_leads" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "touchpoints_visitor_idx" ON "touchpoints" USING btree ("visitor_id","occurred_at");--> statement-breakpoint
CREATE INDEX "touchpoints_contact_idx" ON "touchpoints" USING btree ("contact_id","occurred_at");--> statement-breakpoint
CREATE INDEX "touchpoints_biz_idx" ON "touchpoints" USING btree ("business","occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "touchpoints_ref_idx" ON "touchpoints" USING btree ("ref_code");--> statement-breakpoint
CREATE UNIQUE INDEX "touchpoints_dedupe_idx" ON "touchpoints" USING btree ("dedupe_key");--> statement-breakpoint
CREATE UNIQUE INDEX "tracking_sites_key_idx" ON "tracking_sites" USING btree ("site_key");--> statement-breakpoint
CREATE UNIQUE INDEX "tracking_sites_domain_idx" ON "tracking_sites" USING btree ("business","domain");--> statement-breakpoint
CREATE UNIQUE INDEX "visitor_links_key_idx" ON "visitor_links" USING btree ("visitor_id","contact_id");--> statement-breakpoint
CREATE INDEX "visitor_links_contact_idx" ON "visitor_links" USING btree ("contact_id");