# Tech memo: интеграции для панели (Next.js 15 + PostgreSQL + pg-boss)
Дата: 2026-11-14. Пометки: [OK] проверено по докам в этой сессии, [?] из памяти/не подтверждено, проверить перед стартом.

## 1. Instagram Messaging (Instagram Login)
- Base: `https://graph.instagram.com/v25.0` [OK версия в доках; сама версия быстро устаревает].
- Отправка: `POST /<IG_ID>/messages`, body `{recipient:{id:<IGSID>}, message:{text}}`; Bearer = Instagram User access token. Реакции: `sender_action: react|unreact`. [OK]
- Права: `instagram_business_basic`, `instagram_business_manage_messages` [OK]. Нужен профессиональный аккаунт (Business/Creator).
- Webhook-поля: `messages`, `messaging_postbacks`, `messaging_seen`, `messaging_reactions`, `messaging_referrals`, `messaging_optins` [OK]. Верификация: GET с `hub.challenge` + `hub.verify_token`; подпись POST: заголовок `X-Hub-Signature-256` (HMAC-SHA256 от raw body ключом App Secret) [OK, стандарт Meta].
- Окно: ответ в течение 24 ч после последнего сообщения пользователя. Тег `HUMAN_AGENT` (`messaging_type: MESSAGE_TAG`, `tag: HUMAN_AGENT`) даёт до 7 дней, только для ответа живого оператора [?: срок 7 дней в этой странице не подтверждён, но по Messenger Platform это так].
- Лимиты: текст до 1000 байт UTF-8, картинка 8 МБ, аудио/видео/файл 25 МБ [OK]. Rate limit в доках не указан [?] (по памяти ~100 вызовов/сек на аккаунт для текста).
- Нельзя: писать первым (только после входящего), групповые чаты. Сообщения из Requests старше 30 дней не возвращаются [OK].
- App Review: если приложение работает только с ВАШИМИ/добавленными в App Dashboard аккаунтами, достаточно Standard Access (роли тестеров/админов), ревью не нужно [OK]. Для двух бизнесов, чьи аккаунты вы ведёте как агентство, надёжнее: каждый бизнес добавляется как роль в приложение, либо проходите Advanced Access + Business Verification [?]. Лучше начать с Standard и проверить, что хватает.
- Токены: long-lived 60 дней, продлевается `GET /refresh_access_token` — нужен pg-boss cron на обновление.

## 2. WhatsApp Cloud API
- Base: `https://graph.facebook.com/v<N>/<PHONE_NUMBER_ID>/messages`. Auth: System User token (permanent) со scope `whatsapp_business_messaging`, `whatsapp_business_management`.
- Webhook: поле `messages` на WABA. Входящие: `entry[].changes[].value.messages[]`; статусы доставки: `value.statuses[]` (sent/delivered/read/failed); также `message_template_status_update`, `phone_number_quality_update`. Подпись `X-Hub-Signature-256` как у Instagram. Dedupe по `messages[].id` (wamid) и `statuses[].id+status`.
- Отправка текста (только в окне): `{messaging_product:"whatsapp", to, type:"text", text:{body}}`. Шаблон: `type:"template", template:{name, language:{code:"lv"}, components:[...]}`. Шаблоны создаются через WhatsApp Manager или `POST /<WABA_ID>/message_templates`, проходят модерацию.
- Окно обслуживания 24 ч от последнего входящего. Free Entry Point (реклама Click-to-WhatsApp / CTA на Page): ответ бесплатно 24 ч, затем 72-часовое окно, где любые сообщения бесплатны [OK].
- Цены [OK модель]: с 1 июля 2025 плата за каждое сообщение, не за разговор. Marketing платно всегда; Utility платно вне окна, внутри окна бесплатно; Authentication платно (скидки по объёму); обычные (не шаблонные) сообщения в окне бесплатны [OK]. Латвия входит в «Rest of Central & Eastern Europe»; точные ставки в доках не приведены. По памяти [?]: marketing порядка 0.05-0.09 EUR, utility ~0.01-0.03 EUR, authentication ~0.02-0.04 EUR за сообщение — сверить с актуальным rate card (Meta публикует CSV). Валюта WABA фиксируется при создании; EUR/USD, смену не сделать [OK].
- Номер: нужен номер, не привязанный к личному WhatsApp (или удалить аккаунт на нём); верификация SMS/звонком; Meta Business Portfolio + Business Verification для лимитов выше 250 уникальных получателей/24 ч [?]. Display name проходит ревью. Можно Coexistence (приложение WA Business + API на одном номере) [?: доступность в ЕС проверить].
- Мульти-партнёр: два бизнеса = две WABA или один портфель; токены хранить отдельно по канал-записи.

## 3. Telegram
- Bot API: `https://api.telegram.org/bot<TOKEN>/`. Webhook: `setWebhook?url=...&secret_token=...`, Telegram шлёт заголовок `X-Telegram-Bot-Api-Secret-Token`; `allowed_updates`. Дедуп по `update_id`. Отправка `sendMessage`, `sendPhoto`, и т.д. Лимиты: ~30 сообщений/сек глобально, 1/сек в один чат [?]. Бот не может писать первым, пока пользователь не нажал /start; окна 24 ч нет.
- Telegram Business (Premium-аккаунт владельца подключает бота в настройках Business -> Chatbots): события `business_connection`, `business_message`, `edited_business_message`, `deleted_business_messages`; ответ через `sendMessage` с `business_connection_id` — бот отвечает от имени личного аккаунта владельца [?: подтвердить на текущей версии Bot API]. Подходит, если бизнес общается с клиентами с личного/Business-аккаунта. Для публичного контакта проще обычный бот + deep link `t.me/bot?start=<source>`.
- Рекомендация: v1 — обычный бот; Business-подключение — v2 по желанию.

## 4. Email
- Рекомендация: **Postmark** (Inbound Stream + Outbound) — стабильная доставка транзакционной почты, inbound даёт JSON-вебхук с `MessageID`, `Headers` (In-Reply-To/References для тредов), вложениями base64. Цена ~15 USD/мес за 10k писем, inbound входит [?]. Альтернатива Resend (дешевле, inbound появился недавно [?]) и Mailgun (routes, но более громоздко).
- Нужны: MX на подпоекс. домен (напр. `inbox.example.lv` -> `inbound.postmarkapp.com`), SPF/DKIM/DMARC на домене отправки. Для ответов: Reply-To на `inbox.` адрес, тредирование по `Message-ID/In-Reply-To`.
- IMAP не рекомендуется: polling/IDLE, держать соединения, OAuth для Gmail; допустим только если клиент настаивает на существующем ящике. Вариант: форвардинг с ящика на inbound-адрес.
- Если домены на Google Workspace: Gmail API `watch` + Pub/Sub — избыточно для двух малых бизнесов.

## 5. Meta Lead Ads
- Подписка Page на `leadgen` (`POST /<PAGE_ID>/subscribed_apps?subscribed_fields=leadgen`) с Page access token; права `leads_retrieval`, `pages_manage_metadata`, `pages_show_list`, `pages_read_engagement` [?]. Нужен Advanced Access `leads_retrieval` (App Review), если страницы не ваши, иначе Standard [?].
- Webhook payload (object `page`, field `leadgen`): `leadgen_id`, `page_id`, `form_id`, `ad_id`, `adgroup_id`, `created_time`. Сами поля НЕ приходят: `GET /<leadgen_id>?fields=field_data,created_time,ad_id,form_id,campaign_id` -> `field_data[{name, values[]}]`.
- Dedupe по `leadgen_id`. Также `GET /<form_id>/leads` для backfill. Лиды доступны 90 дней [?]. Для тестов: Lead Ads Testing Tool.

## 6. Altegio
- Base `https://api.alteg.io/api/v1/`; заголовки `Authorization: Bearer <partner_token>, User <user_token>` (partner + user token через запятую по их доке) и `Accept: application/vnd.api.v2+json` [OK из доков developer.alteg.io; точный формат комбинации проверить].
- Ресурсы: записи `/records/{company_id}`, клиенты `/clients/{company_id}`, услуги, сотрудники, расписание [OK по перечню ресурсов вебхуков].
- Вебхуки есть [OK]: настройка `GET/POST /hooks_settings/{location_id}`; ресурсы: `record` (запись), `client`, `master`, `service`, `service category`, `company/salon`, `schedule`, `good`, операции склада, финансовые операции, карты лояльности. Конверт: `company_id`, `resource`, `resource_id`, `status` (create/update/delete), `data`. Заголовок `X-Hook-Id` (UUID, одинаков при ретраях) — ключ идемпотентности. Задержка 5 с, таймаут 10 с, 2 ретрая (через 5 с и 30 с) при 5xx/429/сбоях соединения; подписи HMAC нет, общий Bearer-токен -> проверять и держать endpoint на секретном пути. События могут приходить не по порядку; ретрай отдаёт текущее состояние [OK]. Значит: после вебхука делать `GET` ресурса и сравнивать `last_change_date`/версию, плюс ночной reconciliation-джоб.
- Rate limit [?]: ~200 запросов/мин (по памяти), проверить.

## 7. SMS fallback (Латвия)
Ориентировочно, EUR за SMS в LV [?]: Twilio ~0.07-0.09; Vonage ~0.05-0.08; Infobip ~0.04-0.07; Sinch ~0.05-0.07; локальные: SMSLV/Tele2 Business SMS, LMT SMS API ~0.04-0.06; MessageBird/Bird ~0.05-0.08. Рекомендация: Infobip или локальный оператор (LMT/Tele2) из-за буквенного sender ID (требует регистрации) и RODO/GDPR-хостинга в ЕС. Используется только транзакционно (подтверждение записи, напоминание), для маркетинга нужно согласие (opt-in), хранить в `contacts.consents`.

## 8. Модель данных и архитектура
### Таблицы (PostgreSQL)
- `tenants(id, name)` — два бизнеса; во все таблицы `tenant_id` (+ RLS по желанию).
- `channels(id, tenant_id, type ENUM(ig,wa,tg,email,sms,altegio,meta_leads), external_account_id, credentials_enc, status, token_expires_at, webhook_secret, meta jsonb)`
- `contacts(id, tenant_id, display_name, phone_e164, email, language, consents jsonb, altegio_client_id, tags text[], created_at)`; `contact_identities(id, contact_id, channel_id, external_id, handle, UNIQUE(channel_id, external_id))` — IGSID, WA id, TG chat id, email.
- `conversations(id, tenant_id, channel_id, contact_id, external_thread_id, status, assignee_id, last_inbound_at, last_message_at, window_expires_at, UNIQUE(channel_id, external_thread_id))`
- `messages(id, conversation_id, direction, external_id, type, body, media jsonb, status, error, sent_by_user_id, template_name, created_at, raw jsonb, UNIQUE(conversation_id, external_id))`
- `deals(id, tenant_id, contact_id, pipeline, stage, value, source_campaign_id, owner_id, altegio_record_id, closed_at)`
- `orders(id, tenant_id, contact_id, deal_id, status, total, currency, items jsonb, altegio_record_id)`
- `campaigns(id, tenant_id, name, channel_type, source (meta_ad_id/form_id/utm), template_id, status, audience jsonb, scheduled_at)`, `campaign_recipients(campaign_id, contact_id, message_id, status)`
- `webhook_events(id, provider, dedupe_key UNIQUE, tenant_id, headers jsonb, payload jsonb, received_at, processed_at, status, error)`
- `outbox`/pg-boss queues для отправки.

### Идемпотентность и dedupe
Ключи: IG/WA — `message.id`/wamid (и `status.id+status`); Telegram — `update_id` (+`business_connection_id`); Altegio — `X-Hook-Id` (+ resource/resource_id/status как запасной); Leads — `leadgen_id`; Email — `Message-ID`. Вставка в `webhook_events` с `INSERT ... ON CONFLICT DO NOTHING`; если конфликт — вернуть 200 и не обрабатывать. pg-boss: `singletonKey = dedupe_key` для job. Исходящие: клиентский `client_msg_id` в `messages` (UNIQUE) до вызова API, чтобы повтор job не слал дубль; статус `queued -> sent -> delivered/failed`, эхо-сообщения (IG `is_echo`) сопоставлять с исходящим по external_id. Контакты склеивать по phone_e164/email с ручным merge.

### Минимальный webhook-router
1. Route Handler `app/api/webhooks/[provider]/route.ts` (runtime nodejs); `GET` — верификация (hub.challenge для Meta).
2. Читаем raw body (`await req.text()`), проверяем подпись по provider (HMAC для Meta, secret_token для TG, Bearer для Altegio, подпись/токен Postmark через Basic auth в URL).
3. Вычисляем `dedupe_key`, пишем в `webhook_events`, сразу отвечаем 200 (укладываемся в таймауты: Altegio 10 с, Meta ~20 с).
4. `boss.send('ingest:<provider>', {eventId}, {singletonKey})`.
5. Worker: адаптер провайдера нормализует в `{contact_identity, conversation, message|status|lead|record}`, upsert в БД транзакцией, триггерит SSE/WebSocket для inbox и автоправила (лид -> deal).
6. Retry с backoff, dead-letter очередь, ночной reconciliation (Altegio records, WA/IG статусы, Lead backfill).
Один интерфейс `ChannelAdapter { verify(req), parse(payload), send(msg), refreshToken() }`.

## Открытые вопросы
- Актуальные ставки WA для LV (rate card), доступность Coexistence в ЕС.
- Нужен ли Advanced Access/App Review для IG и Lead Ads при ведении аккаунтов клиентов.
- Точный формат Authorization у Altegio и rate limits.
- Telegram Business: требования к Premium у владельца.
Источники: developers.facebook.com (WA pricing, IG messaging API), developer.alteg.io/en/developers/openapi/webhooks.
