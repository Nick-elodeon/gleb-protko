-- 0029 altegio (Polar ← Altegio: полный перенос и постоянная синхронизация). Только добавления, идемпотентна.
-- Номер 0029: 0028 занят импортом Bitrix (external_refs, source_archive, …) — здесь своих external_refs нет, идемпотентность по altegio_* и уникальным ключам.
-- ROLLBACK (вручную): DROP TABLE polar_client_cards, certificates, polar_staff, polar_directory, altegio_import_runs;
--   ALTER TABLE bookings DROP COLUMN altegio_services, altegio_visit_id, altegio_comment; price_items/passes/payments/expenses — новые колонки ниже;
--   удалить строку из drizzle.__drizzle_migrations.
--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "altegio_services" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "altegio_visit_id" text;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "altegio_comment" text;--> statement-breakpoint
ALTER TABLE "price_items" ADD COLUMN IF NOT EXISTS "altegio_service_id" text;--> statement-breakpoint
ALTER TABLE "price_items" ADD COLUMN IF NOT EXISTS "altegio_good_id" text;--> statement-breakpoint
ALTER TABLE "price_items" ADD COLUMN IF NOT EXISTS "duration_min" integer;--> statement-breakpoint
ALTER TABLE "price_items" ADD COLUMN IF NOT EXISTS "raw" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "price_items_altegio_service_idx" ON "price_items" ("altegio_service_id") WHERE "altegio_service_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "price_items_altegio_good_idx" ON "price_items" ("altegio_good_id") WHERE "altegio_good_id" is not null;--> statement-breakpoint
ALTER TABLE "passes" ADD COLUMN IF NOT EXISTS "altegio_abonement_id" text;--> statement-breakpoint
ALTER TABLE "passes" ADD COLUMN IF NOT EXISTS "altegio_type_id" text;--> statement-breakpoint
ALTER TABLE "passes" ADD COLUMN IF NOT EXISTS "goods_transaction_id" text;--> statement-breakpoint
ALTER TABLE "passes" ADD COLUMN IF NOT EXISTS "number" text;--> statement-breakpoint
ALTER TABLE "passes" ADD COLUMN IF NOT EXISTS "sessions_left" integer;--> statement-breakpoint
ALTER TABLE "passes" ADD COLUMN IF NOT EXISTS "frozen" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "passes" ADD COLUMN IF NOT EXISTS "history" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "passes" ADD COLUMN IF NOT EXISTS "raw" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "passes" ADD COLUMN IF NOT EXISTS "synced_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "passes_altegio_idx" ON "passes" ("altegio_abonement_id") WHERE "altegio_abonement_id" is not null;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "source" text DEFAULT 'panel' NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "altegio_document_id" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "altegio_account_id" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "lines" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "raw" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payments_altegio_doc_idx" ON "payments" ("altegio_document_id");--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN IF NOT EXISTS "raw" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "polar_client_cards" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "contact_id" uuid NOT NULL,
  "altegio_client_id" text NOT NULL,
  "gender" text,
  "categories" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "discount_percent" numeric(6, 2) DEFAULT '0' NOT NULL,
  "altegio_comment" text DEFAULT '' NOT NULL,
  "balance" numeric(12, 2) DEFAULT '0' NOT NULL,
  "sold_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
  "visits_count" integer DEFAULT 0 NOT NULL,
  "first_visit_at" timestamp with time zone,
  "last_visit_at" timestamp with time zone,
  "raw" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "synced_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "polar_client_cards_altegio_idx" ON "polar_client_cards" ("altegio_client_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "polar_client_cards_contact_idx" ON "polar_client_cards" ("contact_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "certificates" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "business" "business" DEFAULT 'polar' NOT NULL,
  "contact_id" uuid,
  "altegio_certificate_id" text,
  "number" text DEFAULT '' NOT NULL,
  "title" text DEFAULT '' NOT NULL,
  "nominal" numeric(12, 2) DEFAULT '0' NOT NULL,
  "balance" numeric(12, 2) DEFAULT '0' NOT NULL,
  "valid_until" date,
  "status" text DEFAULT 'active' NOT NULL,
  "goods_transaction_id" text,
  "issued_at" timestamp with time zone,
  "raw" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "synced_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "certificates_altegio_idx" ON "certificates" ("altegio_certificate_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "certificates_contact_idx" ON "certificates" ("contact_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "polar_staff" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "altegio_staff_id" text NOT NULL,
  "name" text DEFAULT '' NOT NULL,
  "position" text DEFAULT '' NOT NULL,
  "specialization" text DEFAULT '' NOT NULL,
  "active" boolean DEFAULT true NOT NULL,
  "raw" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "synced_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "polar_staff_altegio_idx" ON "polar_staff" ("altegio_staff_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "polar_directory" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "kind" text NOT NULL,
  "altegio_id" text NOT NULL,
  "title" text DEFAULT '' NOT NULL,
  "data" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "raw" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "synced_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "polar_directory_kind_idx" ON "polar_directory" ("kind", "altegio_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "altegio_import_runs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "kind" text DEFAULT 'full' NOT NULL,
  "status" text DEFAULT 'queued' NOT NULL,
  "cursor" jsonb DEFAULT '{"step":"directory","page":1}'::jsonb NOT NULL,
  "counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "errors" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "since_day" text NOT NULL,
  "until_day" text NOT NULL,
  "started_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "started_at" timestamp with time zone,
  "heartbeat_at" timestamp with time zone,
  "finished_at" timestamp with time zone
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "altegio_import_runs_created_idx" ON "altegio_import_runs" ("created_at");
