CREATE TABLE "asset_speech_cloud" (
	"asset_id" uuid NOT NULL,
	"language" text NOT NULL,
	"engine" text NOT NULL,
	"words" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_speech_cloud_asset_id_language_pk" PRIMARY KEY("asset_id","language")
);
--> statement-breakpoint
ALTER TABLE "asset_speech_cloud" ADD CONSTRAINT "asset_speech_cloud_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE cascade ON UPDATE no action;