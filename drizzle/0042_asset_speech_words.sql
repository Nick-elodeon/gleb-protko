CREATE TABLE "asset_speech" (
	"asset_id" uuid PRIMARY KEY NOT NULL,
	"language" text NOT NULL,
	"engine" text NOT NULL,
	"words" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN "transcript_skip" text;--> statement-breakpoint
ALTER TABLE "asset_speech" ADD CONSTRAINT "asset_speech_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE cascade ON UPDATE no action;