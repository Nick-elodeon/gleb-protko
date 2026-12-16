-- Клиент один: все способы связи в одной таблице (телефон, почта, Instagram, Telegram, WhatsApp, Messenger), подсказки «возможный дубль»
-- и журнал склеек (чтобы склейку можно было расклеить в течение 30 дней). 16.12.
CREATE TABLE IF NOT EXISTS "contact_identities" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "contact_id" uuid NOT NULL REFERENCES "contacts"("id") ON DELETE CASCADE,
  "kind" text NOT NULL,
  "value" text NOT NULL,
  "channel" text,
  "business" text,
  "source" text DEFAULT 'contact' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "contact_identities_kind_chk" CHECK ("kind" IN ('phone','email','ig_id','ig_username','tg_id','wa_id','messenger_psid'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "contact_identities_key_idx" ON "contact_identities" ("kind", "value");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "contact_identities_contact_idx" ON "contact_identities" ("contact_id");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "contact_duplicates" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "contact_a" uuid NOT NULL REFERENCES "contacts"("id") ON DELETE CASCADE,
  "contact_b" uuid NOT NULL REFERENCES "contacts"("id") ON DELETE CASCADE,
  "score" integer DEFAULT 0 NOT NULL,
  "reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
  -- open — предложено; distinct — «Это разные люди» (больше не предлагаем); merged — склеили
  "status" text DEFAULT 'open' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "decided_by" uuid,
  "decided_at" timestamp with time zone,
  CONSTRAINT "contact_duplicates_order_chk" CHECK ("contact_a" < "contact_b"),
  CONSTRAINT "contact_duplicates_status_chk" CHECK ("status" IN ('open','distinct','merged'))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "contact_duplicates_pair_idx" ON "contact_duplicates" ("contact_a", "contact_b");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "contact_duplicates_b_idx" ON "contact_duplicates" ("contact_b");--> statement-breakpoint

-- Склейка: что было у «поглощённой» карточки и что именно переехало (чтобы вернуть). Карточка-источник удаляется, её строка хранится здесь.
CREATE TABLE IF NOT EXISTS "contact_merges" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "kept_id" uuid NOT NULL REFERENCES "contacts"("id") ON DELETE CASCADE,
  "absorbed_id" uuid NOT NULL,
  "absorbed" jsonb NOT NULL,
  "kept_before" jsonb NOT NULL,
  "choices" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "moved" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "merged_by" uuid,
  "merged_at" timestamp with time zone DEFAULT now() NOT NULL,
  "undo_until" timestamp with time zone NOT NULL,
  "undone_at" timestamp with time zone,
  "undone_by" uuid
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "contact_merges_kept_idx" ON "contact_merges" ("kept_id", "merged_at");--> statement-breakpoint

-- Заполнение из карточек: основной и дополнительные телефоны/почты (в т.ч. из Битрикса), Instagram, Telegram; WhatsApp-номера из переписок.
-- Одно значение — одной карточке: если оно у двух (старые дубли), его забирает карточка с более свежей активностью, вторая попадёт в «возможные дубли».
WITH raw AS (
  SELECT id AS contact_id, 'phone'::text AS kind, phone AS v, last_activity_at, source::text AS source_channel, CASE WHEN external_system = 'bitrix' THEN 'bitrix' ELSE 'contact' END AS src FROM contacts WHERE phone IS NOT NULL
  UNION ALL
  SELECT c.id, 'phone', e->>'value', c.last_activity_at, c.source::text, CASE WHEN c.external_system = 'bitrix' THEN 'bitrix' ELSE 'contact' END FROM contacts c, jsonb_array_elements(c.phones) e
  UNION ALL
  SELECT id, 'email', email, last_activity_at, source::text, CASE WHEN external_system = 'bitrix' THEN 'bitrix' ELSE 'contact' END FROM contacts WHERE email IS NOT NULL
  UNION ALL
  SELECT c.id, 'email', e->>'value', c.last_activity_at, c.source::text, CASE WHEN c.external_system = 'bitrix' THEN 'bitrix' ELSE 'contact' END FROM contacts c, jsonb_array_elements(c.emails) e
  UNION ALL
  SELECT id, 'ig_id', ig_user_id, last_activity_at, 'instagram', 'contact' FROM contacts WHERE ig_user_id IS NOT NULL
  UNION ALL
  SELECT id, 'ig_username', ig_username, last_activity_at, 'instagram', 'contact' FROM contacts WHERE ig_username IS NOT NULL
  UNION ALL
  SELECT id, 'tg_id', telegram_id, last_activity_at, 'telegram', 'contact' FROM contacts WHERE telegram_id IS NOT NULL
), norm AS (
  SELECT contact_id, kind, last_activity_at, source_channel, src,
    CASE kind
      WHEN 'phone' THEN (CASE
        WHEN regexp_replace(v, '[^\d+]', '', 'g') = '' THEN NULL
        WHEN regexp_replace(v, '[^\d+]', '', 'g') LIKE '+%' THEN regexp_replace(v, '[^\d+]', '', 'g')
        WHEN length(regexp_replace(v, '[^\d+]', '', 'g')) = 8 THEN '+371' || regexp_replace(v, '[^\d+]', '', 'g')
        ELSE '+' || regexp_replace(v, '[^\d+]', '', 'g') END)
      WHEN 'email' THEN NULLIF(lower(btrim(v)), '')
      WHEN 'ig_username' THEN NULLIF(lower(regexp_replace(btrim(v), '^@', '')), '')
      ELSE NULLIF(btrim(v), '') END AS value
  FROM raw
)
INSERT INTO contact_identities (contact_id, kind, value, channel, source)
SELECT DISTINCT ON (kind, value) contact_id, kind, value,
  CASE WHEN src = 'bitrix' THEN 'bitrix' WHEN kind IN ('ig_id','ig_username') THEN 'instagram' WHEN kind = 'tg_id' THEN 'telegram_bot'
       WHEN source_channel IN ('whatsapp') THEN 'whatsapp' WHEN source_channel = 'email' THEN 'email' WHEN source_channel = 'phone' THEN 'calls' WHEN source_channel IN ('web','meta_lead') THEN 'form' ELSE NULL END,
  src
FROM norm WHERE value IS NOT NULL
ORDER BY kind, value, last_activity_at DESC
ON CONFLICT DO NOTHING;--> statement-breakpoint

INSERT INTO contact_identities (contact_id, kind, value, channel, business, source)
SELECT DISTINCT ON (d) cv.contact_id, 'wa_id', d, 'whatsapp', cv.business::text, 'contact'
FROM (SELECT contact_id, business, regexp_replace(external_id, '\D', '', 'g') AS d, last_message_at FROM conversations WHERE channel = 'whatsapp') cv
WHERE d <> '' AND NOT EXISTS (SELECT 1 FROM contact_identities i WHERE i.contact_id = cv.contact_id AND i.kind = 'phone' AND i.value = '+' || cv.d)
ORDER BY d, cv.last_message_at DESC
ON CONFLICT DO NOTHING;
