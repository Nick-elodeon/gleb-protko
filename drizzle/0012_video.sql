CREATE TABLE "video_projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"post_id" uuid,
	"source_name" text,
	"source_bytes" integer,
	"duration_sec" real,
	"speech_language" text,
	"current_version" integer DEFAULT 0 NOT NULL,
	"exported_version" integer,
	"export_asset_id" uuid,
	"exported_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "video_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"doc" jsonb NOT NULL,
	"source" text DEFAULT 'edit' NOT NULL,
	"note" text,
	"ai_run_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "video_projects_business_idx" ON "video_projects" USING btree ("business","updated_at");--> statement-breakpoint
CREATE INDEX "video_projects_post_idx" ON "video_projects" USING btree ("post_id");--> statement-breakpoint
CREATE UNIQUE INDEX "video_versions_project_version_idx" ON "video_versions" USING btree ("project_id","version");