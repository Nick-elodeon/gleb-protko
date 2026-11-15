CREATE TABLE "automation_rules" (
	"key" text NOT NULL,
	"business" text DEFAULT '' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"level" smallint NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"engine" boolean DEFAULT false NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "automation_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rule_key" text NOT NULL,
	"business" "business",
	"event_id" bigint,
	"trigger_kind" text NOT NULL,
	"entity_type" text,
	"entity_id" text,
	"contact_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"level" smallint,
	"effective_level" smallint,
	"reason" text,
	"steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"approval_id" uuid,
	"ai_run_id" uuid,
	"idempotency_key" text NOT NULL,
	"correlation_id" uuid,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"undo_until" timestamp with time zone,
	"saved_min" real,
	"error" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"business" "business",
	"entity_type" text,
	"entity_id" text,
	"entity_version" text,
	"title" text NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"preview" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"checks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"why" text DEFAULT '' NOT NULL,
	"risk" text DEFAULT 'medium' NOT NULL,
	"reversible" text DEFAULT 'no' NOT NULL,
	"amount_cents" integer,
	"requested_by" uuid,
	"assignee_user_id" uuid,
	"assignee_role" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp with time zone,
	"snoozed_until" timestamp with time zone,
	"batch_key" uuid,
	"undo_until" timestamp with time zone,
	"ai_run_id" uuid,
	"run_id" uuid,
	"decided_by" uuid,
	"decided_via" text,
	"decided_at" timestamp with time zone,
	"comment" text,
	"reject_reason" text,
	"edited_payload" jsonb,
	"executed_at" timestamp with time zone,
	"exec_error" text,
	"closed_reason" text,
	"dedupe_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "automation_rules_pk" ON "automation_rules" USING btree ("key","business");--> statement-breakpoint
CREATE UNIQUE INDEX "automation_runs_idem_idx" ON "automation_runs" USING btree ("idempotency_key");--> statement-breakpoint
CREATE INDEX "automation_runs_status_idx" ON "automation_runs" USING btree ("status","started_at");--> statement-breakpoint
CREATE INDEX "automation_runs_entity_idx" ON "automation_runs" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "automation_runs_rule_idx" ON "automation_runs" USING btree ("rule_key","started_at");--> statement-breakpoint
CREATE INDEX "approvals_status_user_idx" ON "approvals" USING btree ("status","assignee_user_id");--> statement-breakpoint
CREATE INDEX "approvals_status_role_idx" ON "approvals" USING btree ("status","assignee_role");--> statement-breakpoint
CREATE INDEX "approvals_entity_idx" ON "approvals" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "approvals_expires_idx" ON "approvals" USING btree ("expires_at") WHERE "approvals"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "approvals_batch_idx" ON "approvals" USING btree ("batch_key") WHERE "approvals"."batch_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "approvals_dedupe_idx" ON "approvals" USING btree ("dedupe_key") WHERE "approvals"."dedupe_key" is not null;