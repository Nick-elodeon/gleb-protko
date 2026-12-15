-- «Помощник сметы» (15.12): сообщения человека к смете (текст, фото), правки, которые предложил помощник (операции), само предложение
-- («было → стало», итоги, правило, вопросы) и что с ним стало (предложено / применено / отклонено). Последние 30 — история чата сметы.
CREATE TABLE IF NOT EXISTS "estimate_assistant" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "estimate_id" uuid NOT NULL REFERENCES "estimates"("id") ON DELETE CASCADE,
  "created_by" uuid,
  "text" text DEFAULT '' NOT NULL,
  "images" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "ops" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "proposal" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "status" text DEFAULT 'proposed' NOT NULL,
  "rev" integer DEFAULT 1 NOT NULL,
  "rule_lesson_id" uuid,
  "applied_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "estimate_assistant_estimate_idx" ON "estimate_assistant" ("estimate_id", "created_at");
