-- «Входящие» и распределение (16.12, переезд из Bitrix): услуги как данные, заявка из первой переписки с предложением ИИ,
-- рабочие часы / минуты первого ответа / ночной автоответ по бизнесу, очередь «Не распределено».
-- Воронка «Заказ» (hs_sewing): Новая → Замер назначен → Смета отправлена → Предоплата → Пошив / заказ у поставщика → Монтаж
-- (исходы «Готово» / «Отказ»). Этап «Замер выполнен» убран: такие сделки стоят на «Замер назначен».
CREATE TABLE IF NOT EXISTS "services" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "business" "business" NOT NULL,
  "key" text NOT NULL,
  "name_ru" text NOT NULL,
  "name_lv" text DEFAULT '' NOT NULL,
  "pipeline_key" text,
  "kind" text DEFAULT 'lead' NOT NULL,
  "sort" integer DEFAULT 0 NOT NULL,
  "active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "services_key_idx" ON "services" ("business", "key");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inbox_leads" (
  "deal_id" uuid PRIMARY KEY NOT NULL REFERENCES "deals"("id") ON DELETE CASCADE,
  "business" "business" NOT NULL,
  "conversation_id" uuid,
  "contact_id" uuid NOT NULL,
  "status" text DEFAULT 'pending' NOT NULL,
  "service_key" text,
  "product_kinds" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "suggested_owner_id" uuid,
  "owner_reason" text DEFAULT '' NOT NULL,
  "confidence" real,
  "not_lead_reason" text,
  "health_flag" boolean DEFAULT false NOT NULL,
  "suggested_by" text,
  "suggested_at" timestamp with time zone,
  "decided_by" uuid,
  "decided_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "inbox_leads_conv_idx" ON "inbox_leads" ("conversation_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "inbox_leads_status_idx" ON "inbox_leads" ("business", "status");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "inbox_routing" (
  "business" "business" PRIMARY KEY NOT NULL,
  "hours" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "reminder_min" integer DEFAULT 15 NOT NULL,
  "escalation_min" integer DEFAULT 30 NOT NULL,
  "auto_reply_on" boolean DEFAULT false NOT NULL,
  "auto_reply" jsonb DEFAULT '{"ru":"","lv":""}'::jsonb NOT NULL,
  "auto_lead" boolean DEFAULT true NOT NULL,
  "skip_off_shift" boolean DEFAULT true NOT NULL,
  "auto_accept" boolean DEFAULT false NOT NULL,
  "updated_by" uuid,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "unrouted_messages" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "channel" text NOT NULL,
  "account_id" text DEFAULT '' NOT NULL,
  "thread_id" text NOT NULL,
  "contact" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "text" text DEFAULT '' NOT NULL,
  "attachments" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "external_message_id" text,
  "received_at" timestamp with time zone DEFAULT now() NOT NULL,
  "business" "business",
  "conversation_id" uuid,
  "routed_by" uuid,
  "routed_at" timestamp with time zone,
  "dismissed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "unrouted_ext_idx" ON "unrouted_messages" ("external_message_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "unrouted_open_idx" ON "unrouted_messages" ("routed_at", "received_at");--> statement-breakpoint
INSERT INTO "services" ("business", "key", "name_ru", "name_lv", "pipeline_key", "kind", "sort") VALUES
  ('homestory', 'order', 'Заказ', 'Pasūtījums', 'hs_sewing', 'lead', 10),
  ('homestory', 'cleaning', 'Химчистка', 'Ķīmiskā tīrīšana', 'hs_cleaning', 'lead', 20),
  ('homestory', 'not_lead', 'Не заявка', 'Nav pieteikums', NULL, 'not_lead', 90),
  ('polar', 'booking', 'Запись', 'Pieraksts', 'polar_booking', 'lead', 10),
  ('polar', 'pass', 'Абонемент', 'Abonements', 'polar_pass', 'lead', 20),
  ('polar', 'tub_rent', 'Аренда купели', 'Kubla noma', 'polar_tubs', 'lead', 30),
  ('polar', 'not_lead', 'Не заявка', 'Nav pieteikums', NULL, 'not_lead', 90)
ON CONFLICT ("business", "key") DO NOTHING;--> statement-breakpoint
INSERT INTO "inbox_routing" ("business", "hours", "auto_reply") VALUES
  ('homestory', '{"1":{"from":"09:00","to":"18:00"},"2":{"from":"09:00","to":"18:00"},"3":{"from":"09:00","to":"18:00"},"4":{"from":"09:00","to":"18:00"},"5":{"from":"09:00","to":"18:00"},"6":{"from":"10:00","to":"14:00"},"7":null}'::jsonb,
    '{"ru":"Здравствуйте! Спасибо за сообщение. Сейчас мы закрыты — ответим утром, с 9:00. HomeStory Riga","lv":"Labdien! Paldies par ziņu. Šobrīd esam slēgti — atbildēsim no rīta, no 9:00. HomeStory Riga"}'::jsonb),
  ('polar', '{"1":{"from":"08:00","to":"22:00"},"2":{"from":"08:00","to":"22:00"},"3":{"from":"08:00","to":"22:00"},"4":{"from":"08:00","to":"22:00"},"5":{"from":"08:00","to":"22:00"},"6":{"from":"08:00","to":"22:00"},"7":{"from":"08:00","to":"22:00"}}'::jsonb,
    '{"ru":"Здравствуйте! Клуб сейчас закрыт — ответим утром, с 8:00. Polar","lv":"Labdien! Klubs šobrīd ir slēgts — atbildēsim no rīta, no 8:00. Polar"}'::jsonb)
ON CONFLICT ("business") DO NOTHING;--> statement-breakpoint
-- Воронки услуг: «Заказ» (переименована), «Запись» и «Абонемент» (новые), «Аренда купели» (переименована).
UPDATE "pipelines" SET "name" = 'Заказ' WHERE "business" = 'homestory' AND "key" = 'hs_sewing' AND "source" = 'system';--> statement-breakpoint
UPDATE "pipelines" SET "name" = 'Аренда купели' WHERE "business" = 'polar' AND "key" = 'polar_tubs' AND "source" = 'system';--> statement-breakpoint
INSERT INTO "pipelines" ("business", "key", "name", "sort", "source") VALUES
  ('polar', 'polar_booking', 'Запись', 5, 'system'),
  ('polar', 'polar_pass', 'Абонемент', 6, 'system')
ON CONFLICT ("business", "key") DO NOTHING;--> statement-breakpoint
UPDATE "deals" SET "stage" = 'hs_sewing:measure_set', "stage_key" = 'measure_set' WHERE "stage" = 'hs_sewing:measured';--> statement-breakpoint
DELETE FROM "pipeline_stages" WHERE "key" = 'measured' AND "pipeline_id" IN (SELECT "id" FROM "pipelines" WHERE "business" = 'homestory' AND "key" = 'hs_sewing' AND "source" = 'system');--> statement-breakpoint
UPDATE "pipeline_stages" s SET "name" = v."name", "sort" = v."sort" FROM "pipelines" p, (VALUES
  ('lead', 'Новая', 10), ('measure_set', 'Замер назначен', 20), ('quote', 'Смета отправлена', 40), ('prepaid', 'Предоплата', 50)
) AS v("key", "name", "sort") WHERE s."pipeline_id" = p."id" AND p."business" = 'homestory' AND p."key" = 'hs_sewing' AND s."key" = v."key";--> statement-breakpoint
INSERT INTO "pipeline_stages" ("pipeline_id", "key", "name", "sort", "semantics")
SELECT p."id", s."key", s."name", s."sort", 'process' FROM "pipelines" p JOIN (VALUES
  ('homestory', 'hs_sewing', 'production', 'Пошив / заказ у поставщика', 60), ('homestory', 'hs_sewing', 'montage', 'Монтаж', 70),
  ('polar', 'polar_booking', 'new', 'Новая', 10), ('polar', 'polar_booking', 'booked', 'Записан', 20), ('polar', 'polar_booking', 'visited', 'Пришёл', 30),
  ('polar', 'polar_pass', 'new', 'Новая', 10), ('polar', 'polar_pass', 'offer', 'Предложили', 20), ('polar', 'polar_pass', 'paid', 'Оплачен', 30)
) AS s("business", "pkey", "key", "name", "sort") ON p."business"::text = s."business" AND p."key" = s."pkey"
ON CONFLICT ("pipeline_id", "key") DO NOTHING;
