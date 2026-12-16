-- 0062 «Правила расчёта» (16.12): versions of the calculation formulas of estimates (version 1 is the code), the golden set
-- («эталон»: every estimate of the cabinet as of this migration, hand-corrected by the owner) and the «Ждёт доработки» queue.
-- Only additions, idempotent. ROLLBACK (manually): DROP TABLE estimate_method_requests; DROP TABLE estimate_golden; DROP TABLE estimate_formulas;
CREATE TABLE IF NOT EXISTS "estimate_formulas" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "key" text NOT NULL,
  "version" integer NOT NULL,
  "text" text NOT NULL,
  "note" text DEFAULT '' NOT NULL,
  "source" text DEFAULT 'editor' NOT NULL,
  "from_version" integer,
  "estimate_id" uuid,
  "proposal_id" uuid,
  "created_by" uuid,
  "created_by_name" text DEFAULT '' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "estimate_formulas_key_version_idx" ON "estimate_formulas" ("key", "version");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "estimate_formulas_created_idx" ON "estimate_formulas" ("created_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "estimate_golden" (
  "estimate_id" uuid PRIMARY KEY NOT NULL REFERENCES "estimates"("id") ON DELETE CASCADE,
  "number" integer NOT NULL,
  "total_cents" integer DEFAULT 0 NOT NULL,
  "snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "edits" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "prepared_at" timestamp with time zone,
  "marked_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "estimate_method_requests" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "estimate_id" uuid REFERENCES "estimates"("id") ON DELETE SET NULL,
  "estimate_number" integer,
  "text" text NOT NULL,
  "summary" text DEFAULT '' NOT NULL,
  "status" text DEFAULT 'new' NOT NULL,
  "created_by" uuid,
  "created_by_name" text DEFAULT '' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "estimate_method_requests_status_idx" ON "estimate_method_requests" ("status", "created_at");--> statement-breakpoint
-- the golden set: every estimate in the cabinet now (owner 16.12: «они все уже исправлены руками»), not the archived ones
INSERT INTO "estimate_golden" ("estimate_id", "number", "total_cents", "snapshot")
SELECT "id", "number", "total_cents", jsonb_build_object('doc', "doc", 'rulesSnap', "rules_snap", 'sourceText', "source_text", 'status', "status")
FROM "estimates" WHERE "status" <> 'archived'
ON CONFLICT ("estimate_id") DO NOTHING;
