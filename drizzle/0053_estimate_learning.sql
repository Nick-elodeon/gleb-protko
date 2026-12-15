-- Сметы учатся на правках владельца (15.12): первый результат разбора текста («черновик»), с чем сравнивается следующая правка,
-- итоговая смета как пример для похожих описаний, какие правила учтены при разборе и когда разобрать правку (через 2 минуты после последней).
CREATE TABLE IF NOT EXISTS "estimate_learning" (
  "estimate_id" uuid PRIMARY KEY NOT NULL REFERENCES "estimates"("id") ON DELETE CASCADE,
  "source_text" text DEFAULT '' NOT NULL,
  "pre_notes" text DEFAULT '' NOT NULL,
  "draft" jsonb NOT NULL,
  "base" jsonb,
  "example" jsonb,
  "lesson_ids" text[] DEFAULT '{}'::text[] NOT NULL,
  "edits" integer DEFAULT 0 NOT NULL,
  "events" integer DEFAULT 0 NOT NULL,
  "due_at" timestamp with time zone,
  "learned_at" timestamp with time zone,
  "last_result" jsonb,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "estimate_learning_due_idx" ON "estimate_learning" ("due_at") WHERE "due_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "design_lessons_area_idx" ON "design_lessons" ("area", "status");
