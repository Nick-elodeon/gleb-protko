-- M5 competitors (m5_competitors). Only new tables; nothing existing is altered (kw_positions_daily comes from 0019).
-- ROLLBACK (manual, in this order): DROP TABLE serp_provider_registry, competitor_settings, competitor_digests, competitor_events, ad_library_items,
--   auction_insights_rows, auction_insights_imports, serp_items, serp_snapshots, competitor_pages, competitor_domains, competitors;
--   then delete this migration's entry from drizzle.__drizzle_migrations. Raw SERP answers in storage `serp/` and `auction/` are removed by the retention job.
CREATE TABLE "ad_library_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"platform" text DEFAULT 'meta' NOT NULL,
	"competitor_id" uuid,
	"external_id" text NOT NULL,
	"source" text DEFAULT 'api' NOT NULL,
	"first_seen" date NOT NULL,
	"last_seen" date NOT NULL,
	"delivery_start" date,
	"delivery_stop" date,
	"text_untrusted" text DEFAULT '' NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"snapshot_url" text DEFAULT '' NOT NULL,
	"page_name" text DEFAULT '' NOT NULL,
	"media_key" text,
	"media_expires_at" timestamp with time zone,
	"languages" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reached_countries" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"eu_reach" integer,
	"note" text DEFAULT '' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auction_insights_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"account_id" text DEFAULT '' NOT NULL,
	"level" text DEFAULT 'campaign' NOT NULL,
	"object_name" text DEFAULT '' NOT NULL,
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"locale" text DEFAULT 'en' NOT NULL,
	"file_key" text,
	"file_sha256" text NOT NULL,
	"rows" integer DEFAULT 0 NOT NULL,
	"warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"uploaded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auction_insights_rows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"import_id" uuid NOT NULL,
	"business" "business" NOT NULL,
	"domain" text NOT NULL,
	"is_us" boolean DEFAULT false NOT NULL,
	"competitor_id" uuid,
	"impression_share" real,
	"overlap_rate" real,
	"position_above_rate" real,
	"top_of_page_rate" real,
	"abs_top_of_page_rate" real,
	"outranking_share" real,
	"below_threshold" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "competitor_digests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"week_start" date NOT NULL,
	"mode" text DEFAULT 'manual' NOT NULL,
	"items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "competitor_domains" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"competitor_id" uuid NOT NULL,
	"business" "business" NOT NULL,
	"domain" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "competitor_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"kind" text NOT NULL,
	"rule_key" text,
	"competitor_id" uuid,
	"keyword_cluster" text DEFAULT '' NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"day" date NOT NULL,
	"dedupe_key" text NOT NULL,
	"seen_at" timestamp with time zone,
	"dismissed_at" timestamp with time zone,
	"notified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "competitor_pages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"competitor_id" uuid NOT NULL,
	"business" "business" NOT NULL,
	"platform" text NOT NULL,
	"external_id" text DEFAULT '' NOT NULL,
	"handle" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "competitor_settings" (
	"business" "business" PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"location" text DEFAULT 'Riga,Latvia' NOT NULL,
	"device" text DEFAULT 'mobile' NOT NULL,
	"langs" jsonb DEFAULT '["lv","ru"]'::jsonb NOT NULL,
	"hot_extra" boolean DEFAULT true NOT NULL,
	"our_domains" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "competitors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"name" text NOT NULL,
	"kind" text DEFAULT 'business' NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"price_notes" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "serp_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"snapshot_id" uuid NOT NULL,
	"business" "business" NOT NULL,
	"block" text NOT NULL,
	"position" integer NOT NULL,
	"domain" text DEFAULT '' NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"display_url" text DEFAULT '' NOT NULL,
	"competitor_id" uuid,
	"is_us" boolean DEFAULT false NOT NULL,
	"day" date NOT NULL
);
--> statement-breakpoint
CREATE TABLE "serp_provider_registry" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"tos_url" text DEFAULT '' NOT NULL,
	"checked_at" date NOT NULL,
	"checked_by" uuid,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "serp_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"keyword_id" uuid NOT NULL,
	"taken_at" timestamp with time zone DEFAULT now() NOT NULL,
	"day" date NOT NULL,
	"slot" text DEFAULT 'morning' NOT NULL,
	"location" text NOT NULL,
	"lang" text NOT NULL,
	"device" text DEFAULT 'mobile' NOT NULL,
	"provider" text NOT NULL,
	"cost_micros" bigint DEFAULT 0 NOT NULL,
	"raw_key" text,
	"status" text DEFAULT 'ok' NOT NULL,
	"error" text,
	"ads_count" integer DEFAULT 0 NOT NULL,
	"is_manual" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "ad_library_items_key_idx" ON "ad_library_items" USING btree ("business","platform","external_id");--> statement-breakpoint
CREATE INDEX "ad_library_items_comp_idx" ON "ad_library_items" USING btree ("competitor_id","last_seen");--> statement-breakpoint
CREATE UNIQUE INDEX "auction_imports_key_idx" ON "auction_insights_imports" USING btree ("business","file_sha256");--> statement-breakpoint
CREATE INDEX "auction_imports_biz_idx" ON "auction_insights_imports" USING btree ("business","period_to");--> statement-breakpoint
CREATE INDEX "auction_rows_import_idx" ON "auction_insights_rows" USING btree ("import_id");--> statement-breakpoint
CREATE INDEX "auction_rows_biz_idx" ON "auction_insights_rows" USING btree ("business","domain");--> statement-breakpoint
CREATE UNIQUE INDEX "competitor_digests_key_idx" ON "competitor_digests" USING btree ("business","week_start");--> statement-breakpoint
CREATE UNIQUE INDEX "competitor_domains_key_idx" ON "competitor_domains" USING btree ("business","domain");--> statement-breakpoint
CREATE INDEX "competitor_domains_comp_idx" ON "competitor_domains" USING btree ("competitor_id");--> statement-breakpoint
CREATE UNIQUE INDEX "competitor_events_dedupe_idx" ON "competitor_events" USING btree ("business","dedupe_key");--> statement-breakpoint
CREATE INDEX "competitor_events_biz_idx" ON "competitor_events" USING btree ("business","day");--> statement-breakpoint
CREATE UNIQUE INDEX "competitor_pages_key_idx" ON "competitor_pages" USING btree ("competitor_id","platform","external_id","handle");--> statement-breakpoint
CREATE UNIQUE INDEX "competitors_name_idx" ON "competitors" USING btree ("business","name");--> statement-breakpoint
CREATE INDEX "competitors_biz_idx" ON "competitors" USING btree ("business","status");--> statement-breakpoint
CREATE INDEX "serp_items_snapshot_idx" ON "serp_items" USING btree ("snapshot_id");--> statement-breakpoint
CREATE INDEX "serp_items_biz_day_idx" ON "serp_items" USING btree ("business","day","block");--> statement-breakpoint
CREATE INDEX "serp_items_domain_idx" ON "serp_items" USING btree ("business","domain");--> statement-breakpoint
CREATE INDEX "serp_provider_registry_idx" ON "serp_provider_registry" USING btree ("provider","checked_at");--> statement-breakpoint
CREATE UNIQUE INDEX "serp_snapshots_key_idx" ON "serp_snapshots" USING btree ("keyword_id","day","slot");--> statement-breakpoint
CREATE INDEX "serp_snapshots_biz_day_idx" ON "serp_snapshots" USING btree ("business","day");