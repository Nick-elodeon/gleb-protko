-- Search demand and Search Console (port of Social Assist «по запросам и топам»). Additive: new tables only.
CREATE TABLE IF NOT EXISTS "gsc_page_daily" (
	"site_id" uuid NOT NULL,
	"business" "business" NOT NULL,
	"date" date NOT NULL,
	"row_key" text NOT NULL,
	"page" text NOT NULL,
	"clicks" integer DEFAULT 0 NOT NULL,
	"impressions" integer DEFAULT 0 NOT NULL,
	"ctr" real DEFAULT 0 NOT NULL,
	"position" real DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "gsc_query_daily" (
	"site_id" uuid NOT NULL,
	"business" "business" NOT NULL,
	"date" date NOT NULL,
	"row_key" text NOT NULL,
	"query" text NOT NULL,
	"page" text NOT NULL,
	"clicks" integer DEFAULT 0 NOT NULL,
	"impressions" integer DEFAULT 0 NOT NULL,
	"ctr" real DEFAULT 0 NOT NULL,
	"position" real DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "gsc_site_daily" (
	"site_id" uuid NOT NULL,
	"business" "business" NOT NULL,
	"date" date NOT NULL,
	"clicks" integer DEFAULT 0 NOT NULL,
	"impressions" integer DEFAULT 0 NOT NULL,
	"ctr" real DEFAULT 0 NOT NULL,
	"position" real DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "gsc_sites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"property" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"error_code" text,
	"last_sync_at" timestamp with time zone,
	"last_attempt_at" timestamp with time zone,
	"last_data_date" date,
	"backfilled_from" date,
	"backfill_done" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "kw_api_usage" (
	"source" text NOT NULL,
	"day" date NOT NULL,
	"ops" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "kw_api_usage_source_day_pk" PRIMARY KEY("source","day")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "kw_demand_cache" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"keyword" text NOT NULL,
	"geo" text DEFAULT 'LV' NOT NULL,
	"lang" text NOT NULL,
	"source" text NOT NULL,
	"status" text NOT NULL,
	"avg_monthly" integer,
	"series" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"competition" text,
	"competition_index" integer,
	"low_bid_micros" bigint,
	"high_bid_micros" bigint,
	"impressions" integer,
	"fetched_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "gsc_page_daily_key_idx" ON "gsc_page_daily" USING btree ("site_id","date","row_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "gsc_page_daily_biz_idx" ON "gsc_page_daily" USING btree ("business","date");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "gsc_query_daily_key_idx" ON "gsc_query_daily" USING btree ("site_id","date","row_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "gsc_query_daily_biz_idx" ON "gsc_query_daily" USING btree ("business","date");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "gsc_query_daily_query_idx" ON "gsc_query_daily" USING btree ("site_id","query");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "gsc_site_daily_key_idx" ON "gsc_site_daily" USING btree ("site_id","date");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "gsc_sites_key_idx" ON "gsc_sites" USING btree ("business","property");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "kw_demand_cache_key_idx" ON "kw_demand_cache" USING btree ("keyword","geo","lang","source");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "kw_demand_cache_exp_idx" ON "kw_demand_cache" USING btree ("expires_at");