ALTER TABLE "posts" ADD COLUMN "story_asset_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "social_connections" ADD COLUMN "meta" jsonb DEFAULT '{}'::jsonb NOT NULL;
--> statement-breakpoint
UPDATE "social_connections" AS c SET "meta" = jsonb_build_object('metaUid', substr(u.v, 6)) FROM (SELECT "id", (SELECT value FROM jsonb_array_elements_text("scopes") AS value WHERE value LIKE '@uid:%' LIMIT 1) AS v FROM "social_connections") AS u WHERE c."id" = u."id" AND u.v IS NOT NULL;
