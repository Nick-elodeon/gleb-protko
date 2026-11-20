-- 0027 tg_pin (волна 3, пакет «Telegram»; S13/D11 PIN раз в 7 дней, S14 отписка по смыслу). Только добавления, идемпотентна.
-- users: хэш PIN для денежных решений в Telegram (scrypt, не 2FA панели), время последнего верного ввода, счётчик ошибок, блок на 15 минут.
-- contacts: клиент попросил не писать (автосообщения прекращаются; ручные сообщения сотрудника не блокируются).
-- ROLLBACK (вручную): ALTER TABLE users DROP COLUMN tg_pin_hash, … ; ALTER TABLE contacts DROP COLUMN unsubscribed_at, unsubscribed_via;
-- удалить строку из drizzle.__drizzle_migrations.
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "tg_pin_hash" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "tg_pin_set_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "tg_pin_verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "tg_pin_fails" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "tg_pin_locked_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "unsubscribed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "unsubscribed_via" text;
