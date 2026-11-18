CREATE TABLE "ads_alerts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business",
	"platform" text NOT NULL,
	"account_id" text DEFAULT '' NOT NULL,
	"object_external_id" text NOT NULL,
	"object_name" text DEFAULT '' NOT NULL,
	"kind" text DEFAULT 'fraud' NOT NULL,
	"level" text NOT NULL,
	"signals" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"window_from" timestamp with time zone NOT NULL,
	"window_to" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"mode" text DEFAULT 'alert' NOT NULL,
	"outcome" text DEFAULT 'notify' NOT NULL,
	"calibrating" boolean DEFAULT false NOT NULL,
	"loss_estimate_cents" integer,
	"action_id" uuid,
	"approval_id" uuid,
	"dedupe_key" text NOT NULL,
	"notified_at" timestamp with time zone,
	"notified_level" text,
	"reminder_at" timestamp with time zone,
	"snoozed_until" timestamp with time zone,
	"label" text,
	"labeled_by" uuid,
	"labeled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ads_ip_exclusions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"platform" text DEFAULT 'google' NOT NULL,
	"account_id" text NOT NULL,
	"campaign_external_id" text NOT NULL,
	"cidr" text NOT NULL,
	"ip_version" smallint NOT NULL,
	"ip_hash" text,
	"status" text DEFAULT 'proposed' NOT NULL,
	"alert_id" uuid,
	"approval_id" uuid,
	"action_id" uuid,
	"removal_approval_id" uuid,
	"removal_action_id" uuid,
	"criterion_resource" text,
	"ttl_days" integer DEFAULT 21 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"clicks_before" integer DEFAULT 0 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"activated_at" timestamp with time zone,
	"removed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "ads_protection_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"scope" text NOT NULL,
	"platform" text DEFAULT '' NOT NULL,
	"object_external_id" text DEFAULT '' NOT NULL,
	"mode" text DEFAULT 'alert' NOT NULL,
	"thresholds" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"autopause_hours" integer DEFAULT 4 NOT NULL,
	"confirm_within_hours" integer DEFAULT 12 NOT NULL,
	"max_per_day" integer DEFAULT 1 NOT NULL,
	"max_per_week" integer DEFAULT 3 NOT NULL,
	"max_per_business_day" integer DEFAULT 2 NOT NULL,
	"calibration_until" timestamp with time zone,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ads_stats_hourly" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"platform" text NOT NULL,
	"account_id" text NOT NULL,
	"campaign_external_id" text NOT NULL,
	"business" "business",
	"date" date NOT NULL,
	"hour" smallint NOT NULL,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"spend_cents" integer DEFAULT 0 NOT NULL,
	"impressions" integer DEFAULT 0 NOT NULL,
	"clicks" integer DEFAULT 0 NOT NULL,
	"conversions" real,
	"invalid_clicks" integer,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ads_stop_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scopes" jsonb NOT NULL,
	"reason" text NOT NULL,
	"pause_all" boolean DEFAULT false NOT NULL,
	"set_by" uuid,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL,
	"active_before" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"results" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"released_at" timestamp with time zone,
	"released_by" uuid,
	"resume_results" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ads_whitelists" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"kind" text NOT NULL,
	"value" text DEFAULT '' NOT NULL,
	"valid_from" timestamp with time zone,
	"valid_to" timestamp with time zone,
	"note" text DEFAULT '' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "site_hits" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"business" "business" NOT NULL,
	"landing_page_id" uuid,
	"ts" timestamp with time zone NOT NULL,
	"path" text DEFAULT '/' NOT NULL,
	"ip_cipher" text,
	"ip_prefix" text,
	"ip_hash" text,
	"ip_version" smallint,
	"ua_family" text,
	"is_bot_ua" boolean DEFAULT false NOT NULL,
	"referrer_domain" text,
	"gclid" text,
	"gbraid" text,
	"wbraid" text,
	"fbclid" text,
	"utm" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"geo_country" text,
	"geo_region" text,
	"consent" boolean DEFAULT false NOT NULL,
	"engaged_ms" integer,
	"lead_entity_id" uuid,
	"whitelisted" boolean DEFAULT false NOT NULL,
	"hold_until" timestamp with time zone,
	"alert_id" uuid,
	"source" text DEFAULT 'site' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "ads_alerts_dedupe_idx" ON "ads_alerts" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX "ads_alerts_biz_idx" ON "ads_alerts" USING btree ("business","created_at");--> statement-breakpoint
CREATE INDEX "ads_alerts_status_idx" ON "ads_alerts" USING btree ("status","level");--> statement-breakpoint
CREATE INDEX "ads_ip_exclusions_campaign_idx" ON "ads_ip_exclusions" USING btree ("platform","campaign_external_id","status");--> statement-breakpoint
CREATE INDEX "ads_ip_exclusions_exp_idx" ON "ads_ip_exclusions" USING btree ("status","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ads_protection_settings_key_idx" ON "ads_protection_settings" USING btree ("business","scope","platform","object_external_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ads_stats_hourly_key_idx" ON "ads_stats_hourly" USING btree ("platform","campaign_external_id","date","hour");--> statement-breakpoint
CREATE INDEX "ads_stats_hourly_biz_idx" ON "ads_stats_hourly" USING btree ("business","date");--> statement-breakpoint
CREATE INDEX "ads_stop_events_set_idx" ON "ads_stop_events" USING btree ("set_at");--> statement-breakpoint
CREATE INDEX "ads_whitelists_biz_idx" ON "ads_whitelists" USING btree ("business","kind");--> statement-breakpoint
CREATE INDEX "site_hits_biz_idx" ON "site_hits" USING btree ("business","ts");--> statement-breakpoint
CREATE INDEX "site_hits_gclid_idx" ON "site_hits" USING btree ("gclid");--> statement-breakpoint
CREATE INDEX "site_hits_prefix_idx" ON "site_hits" USING btree ("ip_prefix","ts");--> statement-breakpoint
CREATE INDEX "site_hits_hash_idx" ON "site_hits" USING btree ("ip_hash","ts");