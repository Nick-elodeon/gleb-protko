-- Каналы и медиа (переезд из Битрикса, 16.12): аккаунты каналов (номер WhatsApp, Instagram, страница Messenger, бот, ящик, формы),
-- шаблоны WhatsApp, метка «с телефона» у сообщения и канал Messenger.
ALTER TYPE "public"."channel" ADD VALUE IF NOT EXISTS 'messenger';--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "from_phone" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "channel_accounts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "channel" text NOT NULL,
  "business" "business" NOT NULL,
  "external_id" text NOT NULL,
  "display" text DEFAULT '' NOT NULL,
  "default_service" text,
  "provider" text,
  "credential_id" uuid,
  "connection_id" uuid,
  "status" text DEFAULT 'off' NOT NULL,
  "in_bitrix" boolean DEFAULT false NOT NULL,
  "source" text DEFAULT 'panel' NOT NULL,
  "meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "last_inbound_at" timestamp with time zone,
  "last_error" text,
  "last_checked_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "channel_accounts_ext_idx" ON "channel_accounts" ("channel", "external_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "channel_accounts_biz_idx" ON "channel_accounts" ("business", "channel");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "wa_templates" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "account_id" uuid NOT NULL REFERENCES "channel_accounts"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "language" text NOT NULL,
  "status" text NOT NULL,
  "category" text DEFAULT '' NOT NULL,
  "components" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "synced_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "wa_templates_name_idx" ON "wa_templates" ("account_id", "name", "language");
