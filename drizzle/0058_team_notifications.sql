-- «Команда и уведомления» (16.12): приглашение по e-mail/WhatsApp, разделы человека, рабочие часы и отпуск, push-подписки.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "sections" jsonb;
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "pushed_at" timestamp with time zone;
ALTER TABLE "team_invites" ADD COLUMN IF NOT EXISTS "channel" text DEFAULT 'link' NOT NULL;
ALTER TABLE "team_invites" ADD COLUMN IF NOT EXISTS "contact" text DEFAULT '' NOT NULL;
ALTER TABLE "team_invites" ADD COLUMN IF NOT EXISTS "sent_at" timestamp with time zone;
ALTER TABLE "team_invites" ADD COLUMN IF NOT EXISTS "send_count" integer DEFAULT 0 NOT NULL;
ALTER TABLE "team_invites" ADD COLUMN IF NOT EXISTS "send_error" text;
ALTER TABLE "team_invites" ADD COLUMN IF NOT EXISTS "preset" text;
ALTER TABLE "team_invites" ADD COLUMN IF NOT EXISTS "sections" jsonb;
ALTER TABLE "team_invites" ADD COLUMN IF NOT EXISTS "shift" jsonb;
CREATE TABLE IF NOT EXISTS "user_shift" (
  "user_id" uuid PRIMARY KEY NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "mode" text DEFAULT 'business' NOT NULL,
  "week" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "vacations" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE IF NOT EXISTS "push_subscriptions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "endpoint" text NOT NULL,
  "p256dh" text NOT NULL,
  "auth" text NOT NULL,
  "user_agent" text DEFAULT '' NOT NULL,
  "fail_count" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_ok_at" timestamp with time zone
);
CREATE UNIQUE INDEX IF NOT EXISTS "push_subscriptions_endpoint_idx" ON "push_subscriptions" ("endpoint");
CREATE INDEX IF NOT EXISTS "push_subscriptions_user_idx" ON "push_subscriptions" ("user_id");
