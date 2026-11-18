# Сквозная аналитика: сайты, формы, мессенджеры, Altegio, возврат конверсий (M6)

Всё выключено по умолчанию. Порядок включения: юридический пакет (MARKETING-PLAN §6.6) → сайт в «Подключения → Сайты и конверсии» → флаг `tracking.sites` → тест 10 заявок → назначения конверсий в режиме «тест» на 14 дней → «боевой».

## 1. Флаги (Настройки → Функции, только владелец)

| Флаг | Что включает |
|---|---|
| `tracking.sites` | `/api/t/intent`, `/api/t/lead` принимают данные от активных сайтов |
| `ads.attribution` | экран «Реклама → Воронка», правила G8 / G13 / G14, ежедневная проверка качества трекинга (Telegram тип 6) |
| `conversions.meta` / `conversions.google` | постановка и отправка конверсий (дополнительно режим назначения off → test → live) |
| `marketing.chat` | чат на экране «Ассистент» (только чтение, один бизнес) |
| `content.ad_drafts` | «Для объявления» в студии: текст и ссылка с метками, без публикации в кабинет |

Захват ID платформы из вебхуков WhatsApp (`referral`, `ctwa_clid`), Instagram (`referral.ad_id`) и Lead Ads (ad / adset / campaign / form) работает всегда: это данные, которые платформа сама кладёт в сообщение, они хранятся только у нас (MARKETING-PLAN G.2, P0). Тексты `headline/body/ad_title` не сохраняются.

## 2. Сайт: тег GP Track

1. «Маркетинг → Подключения → Сайты и конверсии» → добавить сайт (бизнес, домен, `https://…` origin, CMP). Сайт создаётся **выключенным**.
2. Вставить в `<head>` (или в GTM как Custom HTML с триггером Consent Initialization / All Pages):
   `<script src="https://<панель>/gp-track.js" data-site="gpk_…" data-api="https://<панель>" defer></script>`
3. Consent Mode v2 **Basic**: по умолчанию все четыре сигнала `denied`; CMP после выбора человека вызывает `gpTrack.consent({ad_storage, analytics_storage, ad_user_data, ad_personalization, cmp_version})` и `gtag('consent','update',…)`. Pixel и Google tag грузятся только после согласия (настройка CMP/GTM).
4. Cookie `gp_vid` / `gp_ft` / `gp_lt` ставит **только тег** и **только после согласия**; сервер cookie не ставит. Без согласия источник живёт в памяти страницы и уходит только с кликом или формой.
5. Форма: атрибут `data-gp-lead` на `<form>`; поля `name`, `phone`, `email`, `note`, обязательный чекбокс `consent`, **неотмеченный** чекбокс `ad_matching` (тексты LV/RU/EN — `src/lib/tracking/consent.ts`, версия `ad_matching:v1-draft`, утверждает юрист), скрытое поле-ловушка `website` (пустое). Ответ формы — события `gp:lead:ok` / `gp:lead:error`. Если форму отправляет сама CMS (Tilda и т. п.) — `data-gp-lead="hidden"`: тег допишет `gp_event_id`, `gp_consent`, `gp_lt` в скрытые поля.
6. Turnstile (по желанию): секрет в Railway Variables `TURNSTILE_SECRET_KEY`; виджет на форме передаёт `cf-turnstile-response`.
7. Включить сайт кнопкой «Включить сбор».

Матрица CMS (`08` §2.4): Tilda — Settings → More → HTML head + скрытые поля формы; WordPress — плагин CMP (Complianz) + CF7 hidden fields; Wix/Webflow — Custom code (платный тариф); Shopify — Customer events, не GTM в чекауте.

## 3. Кнопки WhatsApp и Telegram, звонки

- Ссылки `https://wa.me/<номер>?text=…` и `https://t.me/<бот>` тег перехватывает сам: получает нейтральный код (6 символов) и добавляет `[ref:КОД]` в текст WhatsApp / `?start=КОД` в Telegram. Код не содержит личных данных; строку о нём — в политику (юрист).
- `tel:` — событие намерения `tel_click` (не звонок).
- Статические номера под источник (решение владельца): Настройки `tracking.callNumbers` = `[{label, source: google_ads|meta_ads|site|gbp, business}]`. Звонок вносится на экране «Воронка» с обязательным «Откуда узнали?». Звонки не записываются.

## 4. Altegio (Polar)

- Вебхук: «Администрирование → Настройки → Системные → Для разработчиков», URL `https://<панель>/api/webhooks/altegio?key=<WEBHOOK_KEY>`, событие `record`. Если Altegio присылает `Authorization: Bearer`, задать `ALTEGIO_WEBHOOK_TOKEN`. Записи другой компании (не `ALTEGIO_COMPANY_ID`) игнорируются.
- Связь: запись Altegio ↔ заявка по контакту (телефон/e-mail) в окне 14 дней. Запись нового клиента без предыстории — отдельная заявка «источник неизвестен» (разметить «Откуда узнали?»).
- Тест `from_url` (1 час, `08` §3.3): открыть ссылку записи с `?utm_source=test&utm_campaign=prc_test&fbclid=TEST123`, сделать пробную запись, в журнале вебхуков посмотреть `raw.from_url`. Если UTM есть — на записи появится касание `booking_click` (только UTM, без click id).
- Сверка: синк каждые 30 минут + воскресная сверка 90 дней (`altegio-reconcile-deep`).

## 5. Возврат конверсий

**Meta CAPI**: Events Manager → набор данных (dataset) бизнеса → «Настройки» → «Conversions API» → создать токен. В панели: «Сайты и конверсии» → платформа Meta CAPI, ID набора данных, токен, `test_event_code` (Test Events), при WhatsApp — `waba_id`. Режим «Тест» → проверить события в Test Events → через 14 дней «Боевой» (кнопка требует код 2FA).
События по умолчанию: Polar — `Lead` (сайт), `Schedule` (запись), `Purchase` (визит, `physical_store`); HomeStory — `Lead`, `Schedule` (замер), `Purchase` (каждый платёж отдельно). WhatsApp/Instagram — `LeadSubmitted` / `QualifiedLead` (`business_messaging`). Отмены и возвраты не отправляются. Если Meta переведёт набор данных Polar в Core Setup (health), этапы ставить `off`, оставить цель «Лиды», решения — по CRM (план Б `13` P2-6).

**Google Data Manager**: в Google Ads создать вручную действия типа «Import from clicks» (UPLOAD_CLICKS) для этапов (`booked`, `attended` / `qualified`, `paid`); включить Enhanced conversions for leads и принять условия; дать сервисному аккаунту доступ (scope `datamanager`). В панели: ID аккаунта (10 цифр), управляющий аккаунт (если есть), JSON-ключ, ID действий по этапам. Тест = `validateOnly` 14 дней, затем «Боевой»; проверить в «Конверсии → Диагностика». Google lead form assets **не используем**.

Правила отправки (жёсткие, в коде): только при `ad_matching` контакта или `ad_user_data=granted` на касании; анкета здоровья никогда; слово о состоянии/здоровье в названии кампании, UTM или пути страницы → `blocked_sensitive`; Meta — событие не старше 7 дней; Google — клик ≤ 90 дней, хэши ≤ 63, корректировки ≤ 55; заявка ждёт 60 минут (антиспам); сетевая неопределённость → `unknown` без автоповтора. Аварийная кнопка «Пауза всех исходящих» — владелец или менеджер; снимает только владелец с 2FA.

## 6. Приёмка: 10 тестовых заявок (`08` §8.2)

Meta-реклама → форма; Google-реклама → форма; органика → форма; кнопка WhatsApp; кнопка Telegram; Click-to-WhatsApp; Instagram Direct из рекламы; Lead Ads; звонок (внести вручную); запись Altegio по телефону заявки. На экране «Воронка» каждая должна иметь ожидаемый источник; в Test Events / validateOnly — события с тем же `event_id`, что у Pixel.

## 7. Сроки хранения (`11`)

IP и user agent касания — 7 дней; касания — 13 месяцев; журнал конверсий и ID Lead Ads — 24 месяца; звонки — 13 месяцев (`tracking-prune`, 03:55). Стирание клиента удаляет касания, связи, атрибуцию, конверсии, звонки.
