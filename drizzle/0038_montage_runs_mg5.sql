CREATE TABLE "montage_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"project_id" uuid NOT NULL,
	"user_id" uuid,
	"plan_id" uuid NOT NULL,
	"genre" text NOT NULL,
	"genre_source" text NOT NULL,
	"genre_confidence" real,
	"plan_version" text NOT NULL,
	"reference" jsonb,
	"features" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"scores" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"cost_cents" real DEFAULT 0 NOT NULL,
	"revisions" integer DEFAULT 0 NOT NULL,
	"exported_at" timestamp with time zone,
	"export_sec" real,
	"remote_id" text,
	"linked_at" timestamp with time zone,
	"word_sig" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"remote_published_at" timestamp with time zone,
	"link_candidate" jsonb,
	"link_declined" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"link_checked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "media_insights" ADD COLUMN "caption" text;--> statement-breakpoint
ALTER TABLE "media_insights" ADD COLUMN "thumbnail_url" text;--> statement-breakpoint
CREATE UNIQUE INDEX "montage_runs_plan_idx" ON "montage_runs" USING btree ("plan_id");--> statement-breakpoint
CREATE INDEX "montage_runs_biz_created_idx" ON "montage_runs" USING btree ("business","created_at");--> statement-breakpoint
CREATE INDEX "montage_runs_remote_idx" ON "montage_runs" USING btree ("remote_id");--> statement-breakpoint
CREATE INDEX "montage_runs_biz_exported_idx" ON "montage_runs" USING btree ("business","exported_at");