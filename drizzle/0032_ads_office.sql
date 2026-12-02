-- «Офис маркетологов» (Google Ads): сохранённые отчёты анализа по бизнесу и периоду. Только добавления: новая таблица и два индекса.
CREATE TABLE IF NOT EXISTS "ads_office_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"platform" text DEFAULT 'google' NOT NULL,
	"period_key" text NOT NULL,
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"progress" integer DEFAULT 0 NOT NULL,
	"stage" text DEFAULT '' NOT NULL,
	"facts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"facts_hash" text DEFAULT '' NOT NULL,
	"experts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"report" jsonb,
	"mode" text DEFAULT 'ai' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"cost_cents" real DEFAULT 0 NOT NULL,
	"ai_run_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"error" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ads_office_reports_biz_idx" ON "ads_office_reports" USING btree ("business","platform","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ads_office_reports_cache_idx" ON "ads_office_reports" USING btree ("business","platform","period_from","period_to","facts_hash");