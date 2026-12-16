-- 0059 «Переезд из Битрикса» (16.12): серверная выгрузка по входящему вебхуку Bitrix24 — прогоны с курсором и счётчиками. Только добавления, идемпотентна.
-- ROLLBACK (вручную): DROP TABLE bitrix_export_runs;
CREATE TABLE IF NOT EXISTS "bitrix_export_runs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "mode" text DEFAULT 'full' NOT NULL,
  "since_day" text,
  "with_files" boolean DEFAULT true NOT NULL,
  "status" text DEFAULT 'queued' NOT NULL,
  "cursor" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "errors" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "step_errors" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "cancel_requested" boolean DEFAULT false NOT NULL,
  "requests" integer DEFAULT 0 NOT NULL,
  "started_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "started_at" timestamp with time zone,
  "heartbeat_at" timestamp with time zone,
  "finished_at" timestamp with time zone
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bitrix_export_runs_created_idx" ON "bitrix_export_runs" ("created_at");
