-- Запуск рекламы из панели (перенос из Social Assist): новая таблица и одна колонка радара. Только добавления.
CREATE TABLE IF NOT EXISTS "ads_launches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"platform" text DEFAULT 'meta' NOT NULL,
	"account_id" text NOT NULL,
	"draft_id" uuid,
	"post_id" uuid,
	"status" text DEFAULT 'draft' NOT NULL,
	"spec" jsonb NOT NULL,
	"spec_hash" text NOT NULL,
	"is_test" boolean DEFAULT false NOT NULL,
	"max_spend_cents" integer DEFAULT 0 NOT NULL,
	"campaign_id" text,
	"adset_id" text,
	"creative_id" text,
	"ad_id" text,
	"image_hash" text,
	"create_approval_id" uuid,
	"launch_approval_id" uuid,
	"steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"error_redacted" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_in_cabinet_at" timestamp with time zone,
	"launched_at" timestamp with time zone,
	"paused_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "ad_library_items" ADD COLUMN IF NOT EXISTS "details" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ads_launches_biz_idx" ON "ads_launches" USING btree ("business","status","updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ads_launches_campaign_idx" ON "ads_launches" USING btree ("platform","campaign_id");