CREATE TABLE "brand_photos" (
	"asset_id" uuid PRIMARY KEY NOT NULL,
	"business" "business" NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"has_people" boolean DEFAULT false NOT NULL,
	"ai_allowed" boolean DEFAULT false NOT NULL,
	"ai_allowed_by" uuid,
	"ai_allowed_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "brand_photos_biz_idx" ON "brand_photos" USING btree ("business","created_at");