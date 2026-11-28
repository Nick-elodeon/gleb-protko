ALTER TABLE "account_daily" DROP CONSTRAINT IF EXISTS "account_daily_pkey";--> statement-breakpoint
ALTER TABLE "account_daily" ADD COLUMN IF NOT EXISTS "business" "business";--> statement-breakpoint
ALTER TABLE "account_daily" ADD COLUMN IF NOT EXISTS "connection_id" uuid;--> statement-breakpoint
ALTER TABLE "media_insights" ADD COLUMN IF NOT EXISTS "business" "business";--> statement-breakpoint
ALTER TABLE "media_insights" ADD COLUMN IF NOT EXISTS "connection_id" uuid;--> statement-breakpoint
ALTER TABLE "media_insights" ADD COLUMN IF NOT EXISTS "channel" text DEFAULT 'instagram' NOT NULL;--> statement-breakpoint
-- existing rows: the brand of the linked panel post (rows of the legacy key without a post stay NULL = unknown owner)
UPDATE "media_insights" m SET "business" = p."business" FROM "posts" p WHERE m."post_id" = p."id" AND m."business" IS NULL;--> statement-breakpoint
-- one row per brand and day; NULL business (legacy key) counts as one value so the old upsert keeps working
CREATE UNIQUE INDEX IF NOT EXISTS "account_daily_biz_day_idx" ON "account_daily" USING btree ("business","day") NULLS NOT DISTINCT;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "media_insights_post_idx" ON "media_insights" USING btree ("post_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "media_insights_biz_idx" ON "media_insights" USING btree ("business","posted_at");
