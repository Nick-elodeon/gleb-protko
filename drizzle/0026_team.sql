-- 0026 team (волна 3, пакет «Команда», 03-spec S15 / D15): приглашения по одноразовой ссылке (таблица team_invites, в ней только sha256 токена),
-- users.session_version (отключение сбрасывает входы сразу), users.last_login_at, users.disabled_at / disabled_by. Только добавления, идемпотентна.
-- ROLLBACK (вручную): DROP TABLE team_invites; ALTER TABLE users DROP COLUMN session_version, DROP COLUMN last_login_at, DROP COLUMN disabled_at,
-- DROP COLUMN disabled_by; удалить строку из drizzle.__drizzle_migrations.
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "team_invites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_hash" text NOT NULL,
	"kind" text DEFAULT 'join' NOT NULL,
	"user_id" uuid,
	"name_hint" text DEFAULT '' NOT NULL,
	"job" text DEFAULT 'manager' NOT NULL,
	"role" "role" DEFAULT 'manager' NOT NULL,
	"businesses" "business"[] DEFAULT '{polar,homestory}'::business[] NOT NULL,
	"locale" text DEFAULT 'ru' NOT NULL,
	"can_finance" boolean DEFAULT false NOT NULL,
	"can_health" boolean DEFAULT false NOT NULL,
	"can_export" boolean DEFAULT false NOT NULL,
	"can_approve" boolean DEFAULT false NOT NULL,
	"approve_limit_cents" integer,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoked_by" uuid
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "session_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "last_login_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "disabled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "disabled_by" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "team_invites_token_idx" ON "team_invites" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "team_invites_created_idx" ON "team_invites" USING btree ("created_at");
--> statement-breakpoint
-- Уже отключённые раньше: привязка Telegram снимается (бот и дайджесты им больше не отвечают).
UPDATE "users" SET "telegram_chat_id" = NULL, "telegram_link_code" = NULL, "telegram_link_expires" = NULL, "disabled_at" = COALESCE("disabled_at", now()) WHERE "active" = false;
