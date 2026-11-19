-- M7 AI analysis of marketing (m7_insights): analyses and ideas / hypotheses. Only new tables; nothing existing is altered.
-- ROLLBACK (manual): DROP TABLE marketing_insight_items, marketing_analyses; then delete this migration entry from drizzle.__drizzle_migrations.
--> statement-breakpoint
CREATE TABLE "marketing_analyses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope" text NOT NULL,
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"days" integer NOT NULL,
	"summary" jsonb NOT NULL,
	"facts" jsonb NOT NULL,
	"mode" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"trigger" text DEFAULT 'manual' NOT NULL,
	"ai_run_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "marketing_insight_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope" text NOT NULL,
	"business" "business",
	"kind" text NOT NULL,
	"fingerprint" text NOT NULL,
	"title" text NOT NULL,
	"body" jsonb NOT NULL,
	"channel" text DEFAULT 'all' NOT NULL,
	"priority" text DEFAULT 'medium' NOT NULL,
	"status" text DEFAULT 'new' NOT NULL,
	"source" text NOT NULL,
	"current" boolean DEFAULT true NOT NULL,
	"analysis_id" uuid,
	"lab_item_id" uuid,
	"note" text DEFAULT '' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "marketing_analyses_scope_idx" ON "marketing_analyses" USING btree ("scope","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "marketing_insight_items_key_idx" ON "marketing_insight_items" USING btree ("scope","fingerprint");--> statement-breakpoint
CREATE INDEX "marketing_insight_items_scope_idx" ON "marketing_insight_items" USING btree ("scope","status");