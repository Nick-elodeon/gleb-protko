-- 0060 «ИИ-ответ на первое сообщение» (16.12): режим по бизнесу в «Распределении» (Выключено / Черновик на одобрение / Отправлять сам),
-- черновики первого ответа и вердикты людей по ним (из них ИИ учится). Только добавления, идемпотентна.
-- ROLLBACK (вручную): DROP TABLE ai_reply_feedback; DROP TABLE ai_reply_drafts; ALTER TABLE inbox_routing DROP COLUMN ai_reply_mode, DROP COLUMN ai_reply_forced_at;
ALTER TABLE "inbox_routing" ADD COLUMN IF NOT EXISTS "ai_reply_mode" text DEFAULT 'approval' NOT NULL;--> statement-breakpoint
ALTER TABLE "inbox_routing" ADD COLUMN IF NOT EXISTS "ai_reply_forced_at" timestamp with time zone;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ai_reply_drafts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "business" "business" NOT NULL,
  "conversation_id" uuid NOT NULL REFERENCES "conversations"("id") ON DELETE CASCADE,
  "contact_id" uuid NOT NULL,
  "deal_id" uuid,
  "message_id" uuid,
  "language" text DEFAULT 'ru' NOT NULL,
  "text" text DEFAULT '' NOT NULL,
  "understood" text DEFAULT '' NOT NULL,
  "missing" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "source" text DEFAULT 'ai' NOT NULL,
  "mode" text DEFAULT 'approval' NOT NULL,
  "status" text DEFAULT 'pending' NOT NULL,
  "night" boolean DEFAULT false NOT NULL,
  "health_flag" boolean DEFAULT false NOT NULL,
  "hold_reason" text,
  "approval_id" uuid,
  "ai_run_id" uuid,
  "lesson_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "example_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "sent_message_id" uuid,
  "decided_by" uuid,
  "decided_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_reply_drafts_conv_idx" ON "ai_reply_drafts" ("conversation_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_reply_drafts_status_idx" ON "ai_reply_drafts" ("business", "status");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ai_reply_feedback" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "business" "business" NOT NULL,
  "draft_id" uuid NOT NULL REFERENCES "ai_reply_drafts"("id") ON DELETE CASCADE,
  "conversation_id" uuid NOT NULL,
  "verdict" text NOT NULL,
  "draft_text" text DEFAULT '' NOT NULL,
  "final_text" text DEFAULT '' NOT NULL,
  "edit_ratio" real DEFAULT 0 NOT NULL,
  "reason" text,
  "reason_text" text,
  "client_text" text DEFAULT '' NOT NULL,
  "language" text DEFAULT 'ru' NOT NULL,
  "night" boolean DEFAULT false NOT NULL,
  "example" boolean DEFAULT false NOT NULL,
  "decided_by" uuid,
  "learn_due_at" timestamp with time zone,
  "learned_at" timestamp with time zone,
  "lesson_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ai_reply_feedback_draft_idx" ON "ai_reply_feedback" ("draft_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_reply_feedback_biz_idx" ON "ai_reply_feedback" ("business", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_reply_feedback_due_idx" ON "ai_reply_feedback" ("learn_due_at");
