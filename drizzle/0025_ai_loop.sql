-- 0025 ai_loop (03-spec §7.1, пакет П5 — хранитель схемы). Только добавления: новая таблица ai_proposals, вью ai_agent_stats,
-- колонки правил в design_lessons (+ перенос строк ads_lessons), tasks.send_after (отмена автосообщения, S4), ai_runs.skill_versions /
-- rules_applied, month_closes.profit_snapshot (П4), material_collections.proposed_at / proposal_id / post_id (П8), ads_actions.proposal_id.
-- Бюджет ИИ по умолчанию 60 € (строка, не менявшаяся с 20 €, тоже переводится на 60 €). Идемпотентна: IF NOT EXISTS / ON CONFLICT.
-- ROLLBACK (вручную): DROP VIEW ai_agent_stats; DROP TABLE ai_proposals; ALTER TABLE … DROP COLUMN … (список ниже); удалить строку из
-- drizzle.__drizzle_migrations. ads_lessons не удаляется (строки только скопированы, таблица остаётся до волны 3).
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ai_proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business",
	"agent_key" text NOT NULL,
	"agent_version" integer DEFAULT 1 NOT NULL,
	"skill_versions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"fn" text NOT NULL,
	"subject_type" text,
	"subject_id" text,
	"source" text DEFAULT 'ai' NOT NULL,
	"facts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"why" text DEFAULT '' NOT NULL,
	"rules_applied" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"expected" jsonb,
	"confidence" numeric(3, 2),
	"risk" text DEFAULT 'medium' NOT NULL,
	"amount_cents" integer,
	"reversible" boolean DEFAULT false NOT NULL,
	"effect" text DEFAULT 'internal' NOT NULL,
	"tier" smallint DEFAULT 3 NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"approval_id" uuid,
	"ai_run_id" uuid,
	"decided_by" uuid,
	"decided_via" text,
	"decided_at" timestamp with time zone,
	"decision_comment" text,
	"decision_edit" jsonb,
	"reason_code" text,
	"feedback_state" text,
	"action_ref" jsonb,
	"executed_at" timestamp with time zone,
	"undo_until" timestamp with time zone,
	"outcome_due_at" timestamp with time zone,
	"outcome" jsonb,
	"lesson_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"blocked_reason" text,
	"dedupe_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_config" ALTER COLUMN "monthly_cents" SET DEFAULT 6000;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "send_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ai_runs" ADD COLUMN IF NOT EXISTS "skill_versions" jsonb;--> statement-breakpoint
ALTER TABLE "ai_runs" ADD COLUMN IF NOT EXISTS "rules_applied" uuid[];--> statement-breakpoint
ALTER TABLE "design_lessons" ADD COLUMN IF NOT EXISTS "agent_keys" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "design_lessons" ADD COLUMN IF NOT EXISTS "fns" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "design_lessons" ADD COLUMN IF NOT EXISTS "skill_key" text;--> statement-breakpoint
ALTER TABLE "design_lessons" ADD COLUMN IF NOT EXISTS "polarity" text DEFAULT 'do' NOT NULL;--> statement-breakpoint
ALTER TABLE "design_lessons" ADD COLUMN IF NOT EXISTS "constraint" jsonb;--> statement-breakpoint
ALTER TABLE "design_lessons" ADD COLUMN IF NOT EXISTS "kind" text;--> statement-breakpoint
ALTER TABLE "design_lessons" ADD COLUMN IF NOT EXISTS "source_proposal_id" uuid;--> statement-breakpoint
ALTER TABLE "design_lessons" ADD COLUMN IF NOT EXISTS "hits" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "design_lessons" ADD COLUMN IF NOT EXISTS "last_applied_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "design_lessons" ADD COLUMN IF NOT EXISTS "supersedes" uuid;--> statement-breakpoint
ALTER TABLE "design_lessons" ADD COLUMN IF NOT EXISTS "owner_direct" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "design_lessons" ADD COLUMN IF NOT EXISTS "expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "design_lessons" ADD COLUMN IF NOT EXISTS "created_by" uuid;--> statement-breakpoint
ALTER TABLE "design_lessons" ADD COLUMN IF NOT EXISTS "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "design_lessons" ADD COLUMN IF NOT EXISTS "archived_by" uuid;--> statement-breakpoint
ALTER TABLE "month_closes" ADD COLUMN IF NOT EXISTS "profit_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "material_collections" ADD COLUMN IF NOT EXISTS "proposed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "material_collections" ADD COLUMN IF NOT EXISTS "proposal_id" uuid;--> statement-breakpoint
ALTER TABLE "material_collections" ADD COLUMN IF NOT EXISTS "post_id" uuid;--> statement-breakpoint
ALTER TABLE "ads_actions" ADD COLUMN IF NOT EXISTS "proposal_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ai_proposals_dedupe_idx" ON "ai_proposals" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_proposals_biz_status_idx" ON "ai_proposals" USING btree ("business","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_proposals_agent_idx" ON "ai_proposals" USING btree ("agent_key","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_proposals_outcome_due_idx" ON "ai_proposals" USING btree ("outcome_due_at") WHERE "ai_proposals"."outcome" is null and "ai_proposals"."status" = 'done';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_proposals_subject_idx" ON "ai_proposals" USING btree ("subject_type","subject_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_proposals_approval_idx" ON "ai_proposals" USING btree ("approval_id") WHERE "ai_proposals"."approval_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_proposals_feedback_idx" ON "ai_proposals" USING btree ("feedback_state") WHERE "ai_proposals"."feedback_state" = 'pending';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tasks_send_after_idx" ON "tasks" USING btree ("send_after") WHERE "tasks"."send_after" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "design_lessons_agents_idx" ON "design_lessons" USING gin ("agent_keys");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "material_collections_propose_idx" ON "material_collections" USING btree ("last_item_at") WHERE "material_collections"."proposed_at" is null;
--> statement-breakpoint
-- ads_lessons → design_lessons (area = 'ads'): тот же id, ничего не теряется; повторный запуск ничего не дублирует.
INSERT INTO "design_lessons" ("id", "business", "scope", "area", "rule", "evidence", "status", "approval_id", "created_at", "updated_at", "agent_keys", "polarity")
SELECT "id", "business", 'brand', 'ads', "rule", "evidence", "status", "approval_id", "created_at", "updated_at", ARRAY['marketing_insights']::text[], 'do'
FROM "ads_lessons"
ON CONFLICT ("id") DO NOTHING;
--> statement-breakpoint
UPDATE "ai_config" SET "monthly_cents" = 6000 WHERE "id" = 1 AND "monthly_cents" = 2000;
--> statement-breakpoint
CREATE OR REPLACE VIEW "ai_agent_stats" AS
WITH w("window_days") AS (VALUES (14), (30)),
p AS (
  SELECT w."window_days", ap.* FROM "ai_proposals" ap CROSS JOIN w
  WHERE ap."created_at" >= now() - make_interval(days => w."window_days")
)
SELECT
  p."agent_key", p."fn", p."window_days",
  (count(*) FILTER (WHERE p."status" <> 'shadow'))::int AS "n",
  (count(*) FILTER (WHERE p."decided_at" IS NOT NULL AND p."decided_via" IS DISTINCT FROM 'system'))::int AS "decided",
  round((count(*) FILTER (WHERE p."decided_at" IS NOT NULL AND p."decided_via" IS DISTINCT FROM 'system' AND p."status" NOT IN ('rejected', 'cancelled')))::numeric
    / nullif(count(*) FILTER (WHERE p."decided_at" IS NOT NULL AND p."decided_via" IS DISTINCT FROM 'system'), 0), 3) AS "accept_rate",
  round((count(*) FILTER (WHERE p."decision_edit" IS NOT NULL OR p."status" = 'edited'))::numeric
    / nullif(count(*) FILTER (WHERE p."decided_at" IS NOT NULL AND p."decided_via" IS DISTINCT FROM 'system' AND p."status" NOT IN ('rejected', 'cancelled')), 0), 3) AS "edit_rate",
  round((count(*) FILTER (WHERE p."outcome"->>'final' = 'worse'))::numeric
    / nullif(count(*) FILTER (WHERE p."outcome"->>'final' IN ('better', 'worse', 'unclear')), 0), 3) AS "worse_rate",
  round((count(*) FILTER (WHERE p."outcome"->>'final' = 'better'))::numeric
    / nullif(count(*) FILTER (WHERE p."outcome"->>'final' IN ('better', 'worse')), 0), 3) AS "precision",
  (count(*) FILTER (WHERE p."status" = 'shadow'))::int AS "shadow_n",
  (SELECT coalesce(sum(r."cost_cents"), 0) FROM "ai_runs" r WHERE r."agent_key" = p."agent_key" AND r."created_at" >= now() - make_interval(days => p."window_days")) AS "cost_cents"
FROM p
GROUP BY p."agent_key", p."fn", p."window_days";
