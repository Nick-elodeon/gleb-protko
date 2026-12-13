CREATE TABLE "post_series" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"source_post_id" uuid NOT NULL,
	"mode" text NOT NULL,
	"freq" text,
	"interval" integer DEFAULT 1 NOT NULL,
	"by_weekday" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"time" text NOT NULL,
	"tz" text DEFAULT 'Europe/Riga' NOT NULL,
	"start_date" text NOT NULL,
	"until_date" text NOT NULL,
	"dates" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"times" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"exdates" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"channels" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"format" text,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"approved_hash" text,
	"paused" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "series_id" uuid;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "series_date" text;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "story_sticker" jsonb;--> statement-breakpoint
CREATE INDEX "post_series_business_idx" ON "post_series" USING btree ("business");--> statement-breakpoint
CREATE UNIQUE INDEX "posts_series_date_idx" ON "posts" USING btree ("series_id","series_date") WHERE "posts"."series_id" is not null;