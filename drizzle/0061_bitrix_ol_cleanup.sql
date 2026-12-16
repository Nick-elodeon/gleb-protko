-- 16.12 owner: imported Bitrix open-line chats carried Bitrix's own service lines («Создана новая сделка», «Обращение
-- направлено на всех участников очереди», «В данном канале у оператора ограничено время…») as team notes, plus empty
-- bubbles. Only what people wrote stays.
DELETE FROM "messages" WHERE "external_id" LIKE 'bitrix:ol:%' AND "direction" = 'note';
--> statement-breakpoint
DELETE FROM "messages" WHERE "external_id" LIKE 'bitrix:ol:%' AND coalesce(btrim("text"), '') = '' AND coalesce(jsonb_array_length("attachments"), 0) = 0;
--> statement-breakpoint
UPDATE "conversations" c SET "last_message_at" = m."created_at", "last_preview" = left(m."text", 140)
FROM (SELECT DISTINCT ON ("conversation_id") "conversation_id", "created_at", "text" FROM "messages" ORDER BY "conversation_id", "created_at" DESC) m
WHERE m."conversation_id" = c."id" AND c."external_id" LIKE 'bitrix:ol:%';
--> statement-breakpoint
DELETE FROM "conversations" c WHERE c."external_id" LIKE 'bitrix:ol:%' AND NOT EXISTS (SELECT 1 FROM "messages" m WHERE m."conversation_id" = c."id");
