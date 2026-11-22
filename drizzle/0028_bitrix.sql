-- 0028 bitrix (перенос CRM HomeStory из Bitrix24). Только добавления, идемпотентна.
-- external_refs / source_archive: повторный импорт без дублей и сырой архив; pipelines / pipeline_stages: воронки как справочник;
-- deal_stage_history; companies + contact_companies; custom_field_defs; sensitive_values (шифротекст); deal_product_rows.
-- deals: + pipeline_id, stage_key, custom, company_id, currency, source_detail, external_system, external_id.
-- contacts: + phones, emails, custom, owner_id, source_detail, external_system.
-- Данные: встроенные воронки панели заводятся в справочник, существующие сделки получают pipeline_id/stage_key (сделка без
-- известной воронки — воронка бизнеса по умолчанию), история стадий — текущий этап с датой. Поле deals.stage не меняется.
-- ROLLBACK (вручную): DROP TABLE external_refs, source_archive, pipelines, pipeline_stages, deal_stage_history, companies,
-- contact_companies, custom_field_defs, sensitive_values, deal_product_rows; ALTER TABLE deals DROP COLUMN pipeline_id, … ;
-- ALTER TABLE contacts DROP COLUMN phones, … ; удалить строку из drizzle.__drizzle_migrations.
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "companies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"reg_no" text,
	"legal_address" text,
	"bank" text,
	"account_enc" text,
	"account_kid" text,
	"phone" text,
	"email" text,
	"owner_id" uuid,
	"custom" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"external_system" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "contact_companies" (
	"contact_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	CONSTRAINT "contact_companies_contact_id_company_id_pk" PRIMARY KEY("contact_id","company_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "custom_field_defs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"system" text NOT NULL,
	"entity" text NOT NULL,
	"code" text NOT NULL,
	"label" text DEFAULT '' NOT NULL,
	"type" text DEFAULT 'string' NOT NULL,
	"multiple" boolean DEFAULT false NOT NULL,
	"items" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"sensitive" boolean DEFAULT false NOT NULL,
	"service" boolean DEFAULT false NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "deal_product_rows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"deal_id" uuid NOT NULL,
	"external_id" text,
	"product_external_id" text,
	"name" text DEFAULT '' NOT NULL,
	"quantity" numeric(14, 4) DEFAULT '1' NOT NULL,
	"unit" text DEFAULT '' NOT NULL,
	"price_cents" integer DEFAULT 0 NOT NULL,
	"discount_cents" integer DEFAULT 0 NOT NULL,
	"tax_rate" numeric(5, 2),
	"tax_included" boolean DEFAULT true NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "deal_stage_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"deal_id" uuid NOT NULL,
	"from_stage" text,
	"to_stage" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"actor" text DEFAULT 'system' NOT NULL,
	"source" text DEFAULT 'panel' NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "external_refs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"system" text NOT NULL,
	"kind" text NOT NULL,
	"external_id" text NOT NULL,
	"local_table" text,
	"local_id" uuid,
	"hash" text,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "pipeline_stages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pipeline_id" uuid NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"semantics" text DEFAULT 'process' NOT NULL,
	"color" text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "pipelines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"source" text DEFAULT 'system' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "sensitive_values" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"field" text NOT NULL,
	"label" text DEFAULT '' NOT NULL,
	"cipher" text NOT NULL,
	"kid" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "source_archive" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"system" text NOT NULL,
	"kind" text NOT NULL,
	"external_id" text NOT NULL,
	"data" jsonb NOT NULL,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "phones" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "emails" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "custom" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "owner_id" uuid;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "source_detail" text;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "external_system" text;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN IF NOT EXISTS "pipeline_id" uuid;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN IF NOT EXISTS "stage_key" text;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN IF NOT EXISTS "custom" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN IF NOT EXISTS "company_id" uuid;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN IF NOT EXISTS "currency" text DEFAULT 'EUR' NOT NULL;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN IF NOT EXISTS "source_detail" text;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN IF NOT EXISTS "external_system" text;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN IF NOT EXISTS "external_id" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "companies_biz_idx" ON "companies" USING btree ("business","name");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "contact_companies_company_idx" ON "contact_companies" USING btree ("company_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "custom_field_defs_key_idx" ON "custom_field_defs" USING btree ("system","entity","code");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "deal_product_rows_deal_idx" ON "deal_product_rows" USING btree ("deal_id","sort");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "deal_stage_history_deal_idx" ON "deal_stage_history" USING btree ("deal_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "external_refs_key_idx" ON "external_refs" USING btree ("system","kind","external_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "external_refs_local_idx" ON "external_refs" USING btree ("local_table","local_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "pipeline_stages_key_idx" ON "pipeline_stages" USING btree ("pipeline_id","key");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "pipelines_key_idx" ON "pipelines" USING btree ("business","key");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "sensitive_values_key_idx" ON "sensitive_values" USING btree ("entity_type","entity_id","field");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "source_archive_key_idx" ON "source_archive" USING btree ("system","kind","external_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "deals_pipeline_idx" ON "deals" USING btree ("pipeline_id","stage_key");
--> statement-breakpoint
INSERT INTO "pipelines" ("business", "key", "name", "sort", "source") VALUES
  ('homestory', 'hs_sewing', 'Пошив штор', 10, 'system'),
  ('homestory', 'hs_cleaning', 'Химчистка', 20, 'system'),
  ('polar', 'polar_sales', 'Polar: продажи', 10, 'system'),
  ('polar', 'polar_tubs', 'Домашние купели', 20, 'system')
ON CONFLICT ("business", "key") DO NOTHING;--> statement-breakpoint
INSERT INTO "pipeline_stages" ("pipeline_id", "key", "name", "sort", "semantics")
SELECT p."id", s."key", s."name", s."sort", 'process' FROM "pipelines" p JOIN (VALUES
  ('homestory', 'hs_sewing', 'lead', 'Заявка', 10), ('homestory', 'hs_sewing', 'measure_set', 'Замер назначен', 20),
  ('homestory', 'hs_sewing', 'measured', 'Замер выполнен', 30), ('homestory', 'hs_sewing', 'quote', 'КП отправлено', 40),
  ('homestory', 'hs_sewing', 'prepaid', 'Предоплата', 50),
  ('homestory', 'hs_cleaning', 'request', 'Заявка', 10), ('homestory', 'hs_cleaning', 'estimate', 'Оценка отправлена', 20),
  ('homestory', 'hs_cleaning', 'pickup_set', 'Забор назначен', 30),
  ('polar', 'polar_sales', 'interest', 'Интерес', 10), ('polar', 'polar_sales', 'first_booked', 'Первая запись', 20),
  ('polar', 'polar_sales', 'first_visit', 'Первый визит', 30), ('polar', 'polar_sales', 'second_visit', 'Второй визит', 40),
  ('polar', 'polar_sales', 'package_offer', 'Пакет предложен', 50),
  ('polar', 'polar_tubs', 'request', 'Запрос', 10), ('polar', 'polar_tubs', 'consult', 'Консультация', 20), ('polar', 'polar_tubs', 'quote', 'КП', 30),
  ('polar', 'polar_tubs', 'prepaid', 'Предоплата', 40), ('polar', 'polar_tubs', 'delivery', 'Доставка', 50), ('polar', 'polar_tubs', 'install', 'Монтаж', 60),
  ('polar', 'polar_tubs', 'service', 'Сервис', 70)
) AS s("business", "pkey", "key", "name", "sort") ON p."business"::text = s."business" AND p."key" = s."pkey"
ON CONFLICT ("pipeline_id", "key") DO NOTHING;--> statement-breakpoint
UPDATE "deals" d SET "pipeline_id" = p."id", "stage_key" = split_part(d."stage", ':', 2)
FROM "pipelines" p WHERE d."pipeline_id" IS NULL AND p."business" = d."business" AND p."key" = split_part(d."stage", ':', 1);--> statement-breakpoint
UPDATE "deals" d SET "pipeline_id" = (SELECT p."id" FROM "pipelines" p WHERE p."business" = d."business" ORDER BY p."sort", p."key" LIMIT 1),
  "stage_key" = coalesce(nullif(split_part(d."stage", ':', 2), ''), d."stage")
WHERE d."pipeline_id" IS NULL;--> statement-breakpoint
INSERT INTO "deal_stage_history" ("deal_id", "from_stage", "to_stage", "at", "actor", "source")
SELECT d."id", NULL, d."stage", d."stage_changed_at", 'system', 'panel' FROM "deals" d
WHERE NOT EXISTS (SELECT 1 FROM "deal_stage_history" h WHERE h."deal_id" = d."id");
