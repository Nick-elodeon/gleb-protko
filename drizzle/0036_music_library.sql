CREATE TABLE "music_tracks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"asset_id" uuid NOT NULL,
	"name" text NOT NULL,
	"tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"duration_sec" real,
	"bytes" integer DEFAULT 0 NOT NULL,
	"mime" text DEFAULT 'audio/mpeg' NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"uploaded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "music_tracks_biz_idx" ON "music_tracks" USING btree ("business","deleted_at");--> statement-breakpoint
CREATE UNIQUE INDEX "music_tracks_default_idx" ON "music_tracks" USING btree ("business") WHERE "music_tracks"."is_default" and "music_tracks"."deleted_at" is null;