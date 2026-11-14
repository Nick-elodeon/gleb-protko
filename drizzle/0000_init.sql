CREATE TYPE "public"."asset_kind" AS ENUM('image', 'video', 'audio');--> statement-breakpoint
CREATE TYPE "public"."hypothesis_status" AS ENUM('idea', 'hypothesis', 'testing', 'result', 'decided');--> statement-breakpoint
CREATE TYPE "public"."lang" AS ENUM('lv', 'ru', 'en');--> statement-breakpoint
CREATE TYPE "public"."pillar" AS ENUM('experience', 'education', 'community', 'offer', 'results', 'home_tubs');--> statement-breakpoint
CREATE TYPE "public"."post_format" AS ENUM('story', 'post', 'carousel', 'reel');--> statement-breakpoint
CREATE TYPE "public"."post_status" AS ENUM('draft', 'generating', 'ready', 'pending_approval', 'approved', 'scheduled', 'publishing', 'published', 'failed', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."role" AS ENUM('owner', 'editor', 'viewer');--> statement-breakpoint
CREATE TABLE "account_daily" (
	"day" date PRIMARY KEY NOT NULL,
	"followers" integer,
	"reach" integer,
	"views" integer,
	"profile_links_taps" integer,
	"raw" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ad_insights_daily" (
	"id" text PRIMARY KEY NOT NULL,
	"day" date NOT NULL,
	"campaign_id" text NOT NULL,
	"campaign_name" text DEFAULT '' NOT NULL,
	"spend" numeric(12, 2) DEFAULT '0' NOT NULL,
	"impressions" integer DEFAULT 0 NOT NULL,
	"reach" integer DEFAULT 0 NOT NULL,
	"clicks" integer DEFAULT 0 NOT NULL,
	"leads" integer DEFAULT 0 NOT NULL,
	"messages" integer DEFAULT 0 NOT NULL,
	"raw" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "asset_kind" NOT NULL,
	"storage_key" text NOT NULL,
	"mime" text NOT NULL,
	"bytes" integer DEFAULT 0 NOT NULL,
	"width" integer,
	"height" integer,
	"duration_sec" real,
	"source" text DEFAULT 'web' NOT NULL,
	"original_name" text,
	"transcript" text,
	"description" text,
	"tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bookings" (
	"id" text PRIMARY KEY NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"created_at_source" timestamp with time zone,
	"service_title" text DEFAULT '' NOT NULL,
	"staff_name" text DEFAULT '' NOT NULL,
	"client_hash" text,
	"is_first_visit" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'booked' NOT NULL,
	"amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"source" text,
	"raw" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "brand" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"name" text DEFAULT 'Polar Recovery Club' NOT NULL,
	"handle" text DEFAULT '@polar_recovery_club' NOT NULL,
	"booking_url" text DEFAULT 'https://prc.altegio.me/company/1359921/personal/select-services' NOT NULL,
	"address" text DEFAULT 'Jaunā iela 12, Piņķi' NOT NULL,
	"colors" jsonb NOT NULL,
	"logo_asset_id" uuid,
	"tone" text NOT NULL,
	"forbidden_claims" text NOT NULL,
	"default_languages" jsonb DEFAULT '["lv","ru"]'::jsonb NOT NULL,
	"ctas" jsonb NOT NULL,
	"hashtags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"posting_slots" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "content_ideas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"format" "post_format" NOT NULL,
	"pillar" "pillar" NOT NULL,
	"hook" text DEFAULT '' NOT NULL,
	"cta" text DEFAULT '' NOT NULL,
	"used" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hypotheses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"if_then" text DEFAULT '' NOT NULL,
	"metric" text DEFAULT '' NOT NULL,
	"target" text DEFAULT '' NOT NULL,
	"budget" text DEFAULT '' NOT NULL,
	"status" "hypothesis_status" DEFAULT 'idea' NOT NULL,
	"starts_on" date,
	"ends_on" date,
	"result" text DEFAULT '' NOT NULL,
	"decision" text DEFAULT '' NOT NULL,
	"owner" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ig_account" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"ig_user_id" text NOT NULL,
	"username" text,
	"access_token_enc" text NOT NULL,
	"token_expires_at" timestamp with time zone,
	"login_mode" text DEFAULT 'instagram' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "media_insights" (
	"ig_media_id" text PRIMARY KEY NOT NULL,
	"post_id" uuid,
	"media_type" text,
	"permalink" text,
	"posted_at" timestamp with time zone,
	"views" integer DEFAULT 0 NOT NULL,
	"reach" integer DEFAULT 0 NOT NULL,
	"likes" integer DEFAULT 0 NOT NULL,
	"comments" integer DEFAULT 0 NOT NULL,
	"saves" integer DEFAULT 0 NOT NULL,
	"shares" integer DEFAULT 0 NOT NULL,
	"interactions" integer DEFAULT 0 NOT NULL,
	"raw" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "post_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"post_id" uuid NOT NULL,
	"type" text NOT NULL,
	"message" text DEFAULT '' NOT NULL,
	"actor" text DEFAULT 'system' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "posts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"format" "post_format" NOT NULL,
	"status" "post_status" DEFAULT 'draft' NOT NULL,
	"pillar" "pillar",
	"language" "lang" DEFAULT 'lv' NOT NULL,
	"brief" text DEFAULT '' NOT NULL,
	"caption" text DEFAULT '' NOT NULL,
	"hashtags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"frames" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"source_asset_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"output_asset_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"cover_asset_id" uuid,
	"video_options" jsonb,
	"scheduled_at" timestamp with time zone,
	"published_at" timestamp with time zone,
	"ig_media_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"ig_permalink" text,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"telegram_chat_id" text,
	"telegram_message_id" integer,
	"hypothesis_id" uuid,
	"created_by" uuid,
	"approved_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"metrics" jsonb NOT NULL,
	"summary" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "telegram_sessions" (
	"chat_id" text PRIMARY KEY NOT NULL,
	"pending_asset_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"pending_brief" text DEFAULT '' NOT NULL,
	"editing_post_id" uuid,
	"last_media_group_id" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"password_hash" text NOT NULL,
	"role" "role" DEFAULT 'editor' NOT NULL,
	"telegram_chat_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "ad_insights_day_idx" ON "ad_insights_daily" USING btree ("day");--> statement-breakpoint
CREATE INDEX "assets_created_idx" ON "assets" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "bookings_starts_idx" ON "bookings" USING btree ("starts_at");--> statement-breakpoint
CREATE INDEX "post_events_post_idx" ON "post_events" USING btree ("post_id");--> statement-breakpoint
CREATE INDEX "posts_status_idx" ON "posts" USING btree ("status");--> statement-breakpoint
CREATE INDEX "posts_scheduled_idx" ON "posts" USING btree ("scheduled_at");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_idx" ON "users" USING btree ("email");