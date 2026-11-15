CREATE TABLE "agent_settings" (
	"agent_key" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"model" text DEFAULT 'fast' NOT NULL,
	"monthly_cents" integer,
	"extra_instructions" text,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_config" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"key_cipher" text,
	"key_kid" text,
	"key_hint" text,
	"key_set_by" uuid,
	"key_set_at" timestamp with time zone,
	"paused" boolean DEFAULT false NOT NULL,
	"monthly_cents" integer DEFAULT 2000 NOT NULL,
	"alert_percent" smallint DEFAULT 80 NOT NULL,
	"allow_special_category" boolean DEFAULT false NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agent_key" text NOT NULL,
	"agent_version" integer DEFAULT 1 NOT NULL,
	"prompt_hash" text,
	"mode" text NOT NULL,
	"status" text NOT NULL,
	"entity_type" text,
	"entity_id" text,
	"business" "business",
	"run_id" uuid,
	"task_id" uuid,
	"input" jsonb,
	"data_classes_sent" text[] DEFAULT '{}'::text[] NOT NULL,
	"redactions_count" integer DEFAULT 0 NOT NULL,
	"contact_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"output" jsonb,
	"issues" jsonb,
	"model" text,
	"input_tokens" integer,
	"output_tokens" integer,
	"cache_read_tokens" integer,
	"cost_cents" numeric(10, 4),
	"latency_ms" integer,
	"error" text,
	"reason" text,
	"causation_depth" smallint DEFAULT 0 NOT NULL,
	"idempotency_key" text,
	"review" text,
	"review_note" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "lab_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" bigint GENERATED ALWAYS AS IDENTITY (sequence name "lab_items_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"kind" text NOT NULL,
	"business" "business",
	"parent_id" uuid,
	"title" text NOT NULL,
	"step" text NOT NULL,
	"status_note" text DEFAULT '' NOT NULL,
	"owner_id" uuid,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"verdict" text,
	"started_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "lab_items_kind_check" CHECK ("lab_items"."kind" in ('idea', 'experiment', 'learning'))
);
--> statement-breakpoint
CREATE TABLE "lab_measurements" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"item_id" uuid NOT NULL,
	"variant" text DEFAULT 'all' NOT NULL,
	"metric_key" text NOT NULL,
	"day" date NOT NULL,
	"value" numeric NOT NULL,
	"n" integer,
	"source" text DEFAULT 'manual' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"excluded" boolean DEFAULT false NOT NULL,
	"excluded_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lab_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"item_id" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"kind" text NOT NULL,
	"verdict" text,
	"body" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"ai_run_id" uuid,
	"approval_id" uuid,
	"status" text DEFAULT 'draft' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "goals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" text NOT NULL,
	"metric_key" text NOT NULL,
	"period" text NOT NULL,
	"period_start" date NOT NULL,
	"target" numeric(16, 4) NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lab_bindings" (
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"lab_item_id" uuid,
	"variant" text DEFAULT 'all' NOT NULL,
	"utm_source" text,
	"utm_medium" text,
	"utm_campaign" text,
	"utm_content" text,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lab_bindings_entity_type_entity_id_pk" PRIMARY KEY("entity_type","entity_id")
);
--> statement-breakpoint
CREATE TABLE "metric_daily" (
	"business" text NOT NULL,
	"metric_key" text NOT NULL,
	"day" date NOT NULL,
	"value" numeric(16, 4) NOT NULL,
	"n" integer DEFAULT 0 NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "metric_daily_business_metric_key_day_pk" PRIMARY KEY("business","metric_key","day")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "ai_runs_idem_idx" ON "ai_runs" USING btree ("idempotency_key") WHERE "ai_runs"."idempotency_key" is not null;--> statement-breakpoint
CREATE INDEX "ai_runs_agent_idx" ON "ai_runs" USING btree ("agent_key","created_at");--> statement-breakpoint
CREATE INDEX "ai_runs_open_idx" ON "ai_runs" USING btree ("status") WHERE "ai_runs"."status" in ('queued', 'running', 'manual_pending');--> statement-breakpoint
CREATE INDEX "ai_runs_entity_idx" ON "ai_runs" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "ai_runs_contacts_idx" ON "ai_runs" USING gin ("contact_ids");--> statement-breakpoint
CREATE INDEX "lab_items_kind_step_idx" ON "lab_items" USING btree ("kind","step");--> statement-breakpoint
CREATE INDEX "lab_items_parent_idx" ON "lab_items" USING btree ("parent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "lab_items_number_idx" ON "lab_items" USING btree ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "lab_measurements_uq" ON "lab_measurements" USING btree ("item_id","variant","metric_key","day","source");--> statement-breakpoint
CREATE INDEX "lab_measurements_item_idx" ON "lab_measurements" USING btree ("item_id","day");--> statement-breakpoint
CREATE UNIQUE INDEX "lab_reports_uq" ON "lab_reports" USING btree ("item_id","kind","version");--> statement-breakpoint
CREATE INDEX "lab_reports_item_idx" ON "lab_reports" USING btree ("item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "goals_slot_idx" ON "goals" USING btree ("business","metric_key","period","period_start");--> statement-breakpoint
CREATE INDEX "lab_bindings_item_idx" ON "lab_bindings" USING btree ("lab_item_id","variant");--> statement-breakpoint
CREATE INDEX "metric_daily_key_day_idx" ON "metric_daily" USING btree ("metric_key","day");