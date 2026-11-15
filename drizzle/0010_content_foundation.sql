CREATE TABLE "ads_activity" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business",
	"account_id" text NOT NULL,
	"external_id" text,
	"category" text NOT NULL,
	"event_type" text NOT NULL,
	"object_type" text,
	"object_id" text,
	"object_name" text,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ads_ad_daily" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business",
	"date" date NOT NULL,
	"account_id" text NOT NULL,
	"campaign_id" text NOT NULL,
	"campaign_name" text,
	"adset_id" text,
	"ad_id" text NOT NULL,
	"ad_name" text,
	"creative_name" text,
	"spend_cents" integer DEFAULT 0 NOT NULL,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"impressions" integer DEFAULT 0 NOT NULL,
	"reach" integer,
	"clicks" integer DEFAULT 0 NOT NULL,
	"purchases" integer DEFAULT 0 NOT NULL,
	"purchase_value_cents" integer DEFAULT 0 NOT NULL,
	"leads" integer DEFAULT 0 NOT NULL,
	"frequency" real,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ads_analysis_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business",
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"progress" integer DEFAULT 0 NOT NULL,
	"result" jsonb,
	"error" text,
	"ai_run_id" uuid,
	"lab_item_id" uuid,
	"dedupe_key" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "ads_backtests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business",
	"activity_id" uuid,
	"object_id" text,
	"before_from" date NOT NULL,
	"before_to" date NOT NULL,
	"after_from" date NOT NULL,
	"after_to" date NOT NULL,
	"metrics" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"verdict" text DEFAULT 'unclear' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ads_lessons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business",
	"rule" text NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'candidate' NOT NULL,
	"approval_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "api_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"hint" text,
	"scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"last_used_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "brand_fonts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"asset_id" uuid NOT NULL,
	"family" text NOT NULL,
	"weight" integer DEFAULT 400 NOT NULL,
	"style" text DEFAULT 'normal' NOT NULL,
	"scripts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"missing_glyphs" text,
	"license_confirmed" boolean DEFAULT false NOT NULL,
	"uploaded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "catalog_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"source_id" uuid,
	"url" text,
	"title" text NOT NULL,
	"price_text" text,
	"price_cents" integer,
	"currency" text,
	"image_url" text,
	"image_asset_id" uuid,
	"status" text DEFAULT 'active' NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"checked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "catalog_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"kind" text NOT NULL,
	"url" text,
	"title" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'idle' NOT NULL,
	"last_crawled_at" timestamp with time zone,
	"item_count" integer DEFAULT 0 NOT NULL,
	"error" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "design_lessons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business",
	"scope" text DEFAULT 'brand' NOT NULL,
	"area" text DEFAULT 'design' NOT NULL,
	"rule" text NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"signal_count" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'candidate' NOT NULL,
	"pack_version" integer DEFAULT 1 NOT NULL,
	"approval_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "knowledge_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"content" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"asset_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "library_tags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"name" text NOT NULL,
	"color" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "manual_trends" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business",
	"week" date NOT NULL,
	"network" text DEFAULT 'tiktok' NOT NULL,
	"title" text NOT NULL,
	"url" text,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plan_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"businesses" "business"[] DEFAULT '{}'::business[] NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"result" jsonb,
	"error" text,
	"ai_run_id" uuid,
	"approval_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "post_favorites" (
	"post_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "post_slide_signals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"post_id" uuid NOT NULL,
	"version" integer,
	"slide" integer,
	"business" "business" NOT NULL,
	"kind" text NOT NULL,
	"score" integer DEFAULT 0 NOT NULL,
	"reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"comment" text,
	"data" jsonb,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "post_tags" (
	"post_id" uuid NOT NULL,
	"tag_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "post_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"post_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"caption" text DEFAULT '' NOT NULL,
	"language" "lang" DEFAULT 'lv' NOT NULL,
	"composition" jsonb,
	"layers" jsonb,
	"output_asset_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"source" text NOT NULL,
	"instruction" text,
	"ai_run_id" uuid,
	"cost_cents" numeric(10, 4),
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "product_research" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business",
	"url" text NOT NULL,
	"final_url" text,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'ok' NOT NULL,
	"error" text,
	"review" text DEFAULT 'pending' NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"requested_by" uuid
);
--> statement-breakpoint
CREATE TABLE "publication_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"post_id" uuid NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"business" "business" NOT NULL,
	"connection_id" uuid,
	"channel" text NOT NULL,
	"format" text DEFAULT 'feed' NOT NULL,
	"scheduled_at" timestamp with time zone,
	"request_key" text NOT NULL,
	"request_hash" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"remote_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"permalink" text,
	"error_code" text,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"approval_id" uuid,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "remix_projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"source_url" text,
	"source_asset_id" uuid,
	"status" text DEFAULT 'draft' NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "remix_variants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"recipe" text NOT NULL,
	"asset_id" uuid,
	"status" text DEFAULT 'draft' NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "seo_audit_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business",
	"url" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"progress" integer DEFAULT 0 NOT NULL,
	"result" jsonb,
	"report" jsonb,
	"score" integer,
	"previous_run_id" uuid,
	"error" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "social_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"channel" text NOT NULL,
	"external_id" text NOT NULL,
	"username" text,
	"token_cipher" text,
	"token_kid" text,
	"token_expires_at" timestamp with time zone,
	"scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"health" text DEFAULT 'unknown' NOT NULL,
	"health_checked_at" timestamp with time zone,
	"status" text DEFAULT 'pending' NOT NULL,
	"connected_by" uuid,
	"approval_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "trend_cards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business",
	"level" text NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"angle" text,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"source_url" text,
	"observed_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone,
	"status" text DEFAULT 'new' NOT NULL,
	"dedupe_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "viral_videos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"network" text NOT NULL,
	"external_id" text NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"url" text,
	"channel" text,
	"views" bigint,
	"velocity" real,
	"published_at" timestamp with time zone,
	"tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"brand_safe" boolean DEFAULT true NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "brand" ADD COLUMN "website_url" text;--> statement-breakpoint
ALTER TABLE "brand" ADD COLUMN "locale" text;--> statement-breakpoint
ALTER TABLE "brand" ADD COLUMN "typography" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "brand" ADD COLUMN "kit_assets" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "brand" ADD COLUMN "kit_rules" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "brand" ADD COLUMN "about" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "brand" ADD COLUMN "niche_keywords" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "brand" ADD COLUMN "trend_geo" text DEFAULT 'LV' NOT NULL;--> statement-breakpoint
ALTER TABLE "brand" ADD COLUMN "competitors" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "brand" ADD COLUMN "share_design" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_config" ADD COLUMN "gemini_key_cipher" text;--> statement-breakpoint
ALTER TABLE "ai_config" ADD COLUMN "gemini_key_kid" text;--> statement-breakpoint
ALTER TABLE "ai_config" ADD COLUMN "gemini_key_hint" text;--> statement-breakpoint
ALTER TABLE "ai_config" ADD COLUMN "gemini_key_set_by" uuid;--> statement-breakpoint
ALTER TABLE "ai_config" ADD COLUMN "gemini_key_set_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ai_config" ADD COLUMN "gemini_text_model" text DEFAULT 'gemini-3.8-flash' NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_config" ADD COLUMN "gemini_image_model" text DEFAULT 'gemini-3.1-flash-lite-image' NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_config" ADD COLUMN "gemini_audio_model" text DEFAULT 'gemini-3.8-flash' NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_config" ADD COLUMN "max_images_per_post" smallint DEFAULT 4 NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_config" ADD COLUMN "max_images_per_day" smallint DEFAULT 20 NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_config" ADD COLUMN "max_voice_per_hour" smallint DEFAULT 20 NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_runs" ADD COLUMN "provider" text DEFAULT 'anthropic' NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_runs" ADD COLUMN "modality" text DEFAULT 'text' NOT NULL;--> statement-breakpoint
ALTER TABLE "ai_runs" ADD COLUMN "feature" text;--> statement-breakpoint
ALTER TABLE "ai_runs" ADD COLUMN "units" jsonb;--> statement-breakpoint
ALTER TABLE "ai_runs" ADD COLUMN "reserved_cents" numeric(10, 4);--> statement-breakpoint
ALTER TABLE "content_ideas" ADD COLUMN "business" "business";--> statement-breakpoint
ALTER TABLE "content_ideas" ADD COLUMN "status" text DEFAULT 'new' NOT NULL;--> statement-breakpoint
ALTER TABLE "content_ideas" ADD COLUMN "planned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "content_ideas" ADD COLUMN "details" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "content_ideas" ADD COLUMN "source" text DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE "content_ideas" ADD COLUMN "post_id" uuid;--> statement-breakpoint
ALTER TABLE "content_ideas" ADD COLUMN "plan_run_id" uuid;--> statement-breakpoint
ALTER TABLE "content_ideas" ADD COLUMN "updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "composition" jsonb;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "preset" text;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "origin" text;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "current_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "idea_id" uuid;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "quality" jsonb;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "lesson_snapshot" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "ads_activity_ext_idx" ON "ads_activity" USING btree ("account_id","external_id") WHERE "ads_activity"."external_id" is not null;--> statement-breakpoint
CREATE INDEX "ads_activity_time_idx" ON "ads_activity" USING btree ("occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ads_ad_daily_key_idx" ON "ads_ad_daily" USING btree ("ad_id","date");--> statement-breakpoint
CREATE INDEX "ads_ad_daily_date_idx" ON "ads_ad_daily" USING btree ("date");--> statement-breakpoint
CREATE UNIQUE INDEX "ads_analysis_runs_dedupe_idx" ON "ads_analysis_runs" USING btree ("dedupe_key") WHERE "ads_analysis_runs"."dedupe_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "api_tokens_hash_idx" ON "api_tokens" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "brand_fonts_biz_idx" ON "brand_fonts" USING btree ("business");--> statement-breakpoint
CREATE INDEX "catalog_items_biz_idx" ON "catalog_items" USING btree ("business","status");--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_items_url_idx" ON "catalog_items" USING btree ("business","url") WHERE "catalog_items"."url" is not null;--> statement-breakpoint
CREATE INDEX "design_lessons_biz_status_idx" ON "design_lessons" USING btree ("business","status");--> statement-breakpoint
CREATE INDEX "knowledge_entries_biz_idx" ON "knowledge_entries" USING btree ("business","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "library_tags_name_idx" ON "library_tags" USING btree ("business",lower("name"));--> statement-breakpoint
CREATE INDEX "plan_runs_created_idx" ON "plan_runs" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "post_favorites_pk" ON "post_favorites" USING btree ("user_id","post_id");--> statement-breakpoint
CREATE INDEX "post_slide_signals_post_idx" ON "post_slide_signals" USING btree ("post_id");--> statement-breakpoint
CREATE INDEX "post_slide_signals_biz_idx" ON "post_slide_signals" USING btree ("business","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "post_tags_pk" ON "post_tags" USING btree ("post_id","tag_id");--> statement-breakpoint
CREATE INDEX "post_tags_tag_idx" ON "post_tags" USING btree ("tag_id");--> statement-breakpoint
CREATE UNIQUE INDEX "post_versions_post_version_idx" ON "post_versions" USING btree ("post_id","version");--> statement-breakpoint
CREATE INDEX "product_research_url_idx" ON "product_research" USING btree ("url","fetched_at");--> statement-breakpoint
CREATE UNIQUE INDEX "publication_deliveries_key_idx" ON "publication_deliveries" USING btree ("request_key");--> statement-breakpoint
CREATE INDEX "publication_deliveries_post_idx" ON "publication_deliveries" USING btree ("post_id");--> statement-breakpoint
CREATE INDEX "publication_deliveries_status_idx" ON "publication_deliveries" USING btree ("status","scheduled_at");--> statement-breakpoint
CREATE INDEX "remix_variants_project_idx" ON "remix_variants" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "seo_audit_runs_url_idx" ON "seo_audit_runs" USING btree ("url","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "social_connections_ext_idx" ON "social_connections" USING btree ("channel","external_id");--> statement-breakpoint
CREATE UNIQUE INDEX "trend_cards_dedupe_idx" ON "trend_cards" USING btree ("dedupe_key") WHERE "trend_cards"."dedupe_key" is not null;--> statement-breakpoint
CREATE INDEX "trend_cards_level_idx" ON "trend_cards" USING btree ("level","observed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "viral_videos_ext_idx" ON "viral_videos" USING btree ("network","external_id");--> statement-breakpoint
CREATE INDEX "content_ideas_plan_idx" ON "content_ideas" USING btree ("business","planned_at");--> statement-breakpoint
-- Old ideas keep their meaning: used → done (no rows are deleted or rewritten otherwise).
UPDATE "content_ideas" SET "status" = 'done' WHERE "used" = true AND "status" = 'new';
