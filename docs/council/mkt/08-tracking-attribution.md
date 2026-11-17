# 08. Сквозная аналитика, трекинг и атрибуция: от клика до денег (Polar Recovery Club и HomeStory Riga)

Дата: 2026-11-18. Автор роли: инженер сквозной аналитики. Код панели только читался, не менялся. Контекст и ограничения берутся из `01-code-audit.md`, `02-meta-ads.md`, `03-google-ads.md`, `07-riga-market.md` (Offline Conversions API Meta закрыт 14.05.2025; `UploadClickConversions` Google закрыт для новых интеграций с 15.06.2026 -> Data Manager API; `7d_view`/`28d_view` в Insights убраны с 12.01.2026).

Легенда:
- [O] официальная документация, страница открыта и прочитана в этой сессии (ссылка рядом).
- [O-02], [O-03], [O-07] факт взят из соседних документов совета, где он помечен как официальный; повторно не открывался.
- [3P] сторонний источник, перепроверить.
- [КОД] факт про код панели, прочитан в `/home/claude/gp/app`.
- [ОЦЕНКА] инженерная практика/цифры, не документация.
- [ПРОВЕРИТЬ] официальной страницы не нашёл или не смог открыть; нельзя класть в основу без теста.
- [ЮРИСТ] юридическая трактовка; это не юридическая консультация, нужен DPO/юрист в Латвии.
- «Неясно» собраны в разделе 10.

---

## 0. Краткий вывод (на одной странице)

1. Главный принцип: **панель, а не рекламная платформа, является «судом» по деньгам.** Платформы дают расход и свою (модельную, с окнами) версию результатов; факт «заявка -> запись -> визит -> оплата» живёт в CRM панели. Показываем всегда три числа рядом: «платформа говорит», «CRM подтверждает», «не удалось привязать».
2. Самая надёжная связка клика с заявкой для малых бюджетов (5-50 EUR/день) строится не на cookie, а на **идентификаторах, которые рекламная платформа сама отдаёт в сообщение/лид**: `leadgen_id`/`ad_id` (Lead Ads), `ctwa_clid` и `referral.source_id` (Click-to-WhatsApp), `referral.ad_id` (Click-to-Instagram-Direct), `gclid` в URL. Эти пути почти не зависят от cookie-баннера и ITP. Панель уже принимает вебхуки WhatsApp, Instagram Direct и Lead Ads [КОД: `src/lib/crm/webhooks.ts`], но **не сохраняет** `referral`/`ctwa_clid`/`ad_id` (см. раздел 1).
3. Для сайтов (Polar: `polar-recovery-club.com`, HomeStory: `homestory-riga.com/ru/`) нужен лёгкий first-party сниппет: UTM + `gclid/gbraid/wbraid/fbclid` -> cookie first/last touch **только после согласия** (иначе только в памяти страницы и в самой отправляемой форме) -> эндпоинт панели.
4. **Altegio (виджет записи Polar на стороннем домене `prc.altegio.me`) не отдаёт UTM официально.** В API есть `from_url`, `comment`, `custom_fields`, клиент; вебхуки `record` есть [O], но поля `source/utm` в документации не подтверждены. Поэтому запись в Altegio привязываем к рекламе через **контакт** (телефон/email): заявка с лендинга/WhatsApp/DM/звонок -> контакт -> запись Altegio по тому же телефону. Остаток без предыстории честно помечаем «источник неизвестен».
5. Возврат конверсий: **Meta CAPI** (`action_source`, `event_id`, `fbc/fbp`, `lead_id`, `ctwa_clid`) и **Google Data Manager API** (`events:ingest`, `UPLOAD_CLICKS`, `gclid/gbraid/wbraid`, хэшированные email/телефон, `transactionId`, `consent`). Окна: Meta `event_time` не старше 7 дней на событие, иначе весь запрос отклоняется [O]; Google gclid до 90 дней, ECL с персональными данными до 63 дней [O: support.google.com/google-ads/answer/10029210 для импорта, ПРОВЕРИТЬ для Data Manager].
6. Consent Mode v2 + CMP обязательны до ремаркетинга и для оффлайн-загрузок с `ad_user_data`; без согласия никаких идентификаторов в платформы не отправлять. Для малых сайтов моделирование конверсий Google, скорее всего, не включится [ОЦЕНКА], поэтому CRM-факт - основной источник.
7. Server-side GTM на старте **не нужен**: оффлайн/CRM-события панель отправляет сама (CAPI + Data Manager) своим воркером; sGTM добавлять только если нужен долгий first-party cookie и трафик оправдывает 60-170 EUR/мес [3P/ОЦЕНКА] (раздел 4.3).
8. Звонки: Google forwarding numbers **недоступны в Латвии** [O: support.google.com/google-ads/answer/2382961]. Остаётся: событие клика по `tel:`, статические номера под источник (без cookie, ниже юридический порог [3P]), и обязательное поле «Откуда узнали?» в карточке звонка.
9. В БД: `tracking_sites`, `touchpoints`, `visitor_links`, `lead_attribution`, `conversion_events`, `conversion_deliveries`, `ads_ad_daily_actions`, `ads_spend_recon`, `call_events` + новые `consent`-цели; фоновые задачи на pg-boss по образцу `publication_deliveries` (идемпотентность, статус `unknown`).
10. От владельца нужно: доступы к CMS обоих сайтов, GTM, Meta Business (dataset/pixel, Page, IG, WhatsApp), Google Ads (ID, auto-tagging, conversion actions), Altegio (вебхуки, аналитика, вопросы в поддержку), решения по юридике (раздел 8).

---

## 1. Что уже есть в панели (факты из кода) и дыры

| Что | Где | Статус для трекинга |
|---|---|---|
| Сайты брендов | `src/lib/brand-defaults.ts`: Polar `websiteUrl: null` (в `docs/research/marketing.md` сайт `https://polar-recovery-club.com/`, `/lv`, `/shop`; EN и LV, RU нет); HomeStory `https://homestory-riga.com/ru/` | CMS обоих сайтов неизвестна [Неясно] |
| Запись Polar | `bookingUrl: https://prc.altegio.me/company/1359921/personal/select-services` (внешний домен Altegio) | виджет на чужом домене |
| Публичная форма заявки в панели | `/book` (`src/app/(public)/book/*`, `send/route.ts`): запрос, не бронь; создаёт контакт `source: "web"`, согласие `data_processing`, задачу «Записать в Altegio» | Единственная форма на нашей стороне; нет UTM/click-id. Публичная зона: `Referrer-Policy: no-referrer`, строгий CSP с nonce (`src/lib/links/csp.ts`), поэтому GTM-сниппеты в неё не вставить, но сервер видит `req.url` |
| Вебхук Altegio | `src/app/api/webhooks/altegio` (`?key=`), дедуп по `x-hook-id`, ставит `Q.syncBookings` (singleton) | уже есть; `syncBookings` ещё и по cron каждые 30 минут (`src/worker/index.ts`) |
| Синк Altegio | `syncAltegio` (`src/lib/sync.ts`): `GET /records/{company}`; пишет `bookings` (`source = r.source`, `is_first_visit`, `amount`, `status` по `attendance`), `findOrCreateContact("polar","altegio",...)` по телефону/email, `contacts.altegio_client_id` | UTM нет; поле `r.source` [Неясно: существует ли в ответе] |
| WhatsApp Cloud API | вебхук `messages` в `handleMeta`: `ingestInbound(...)` | **`referral`/`ctwa_clid` теряются** |
| Instagram Direct | `entry.messaging` -> `ingestInbound` | **`referral.ad_id` теряется** |
| Lead Ads | `handleLead`: `fields=field_data,campaign_name,ad_name`; в `deals.campaign` пишется только название кампании | `ad_id`, `adset_id`, `campaign_id`, `form_id`, `leadgen_id` не сохраняются (приходят в вебхуке `v.ad_id`, `v.form_id`, но не пишутся) |
| Токен Meta | `META_ADS_ACCESS_TOKEN ?? IG_ACCESS_TOKEN` из env, без шифрования приложением | долг из `01-code-audit.md` п.4 |
| CRM-источники | `contacts.source` и `deals.source` (enum `channel`: instagram, whatsapp, telegram, email, sms, phone, web, altegio, meta_lead); `deals.campaign` text; `lab_bindings.utm_*` (привязка поста/сделки к эксперименту) | канал есть, рекламной атрибуции (платформа/кампания/объявление/click-id) нет |
| Согласия | `consent_records` (append-only; цели `data_processing`, `marketing_*`, `health_data`, `ai_processing` ...) | нет цели «передача данных рекламным платформам» |
| Реклама | `ads_ad_daily` (суточно, объявление; `leads`, `purchases`, `purchase_value_cents` одной колонкой) + `ad_insights_daily` (кампании) | нет разреза «действие x окно атрибуции»; `account_id='manual'` |
| Деньги | `payments`, `orders`, `bookings.amount`, банк (`src/lib/bank`), `contacts.ltv` | правда по деньгам есть |
| Анкета здоровья | `waivers` (зашифровано, C3, в ИИ не уходит) | **никогда не уходит в пиксель/CAPI/аудитории** [O-07, GDPR ст. 9] |

---

## 2. Захват источника

### 2.1 UTM-стандарт и шаблон имён кампаний

Принципы:
1. В ссылках **ID платформы важнее имён**: имена кампаний люди переименовывают, а `ads_ad_daily.campaign_id/adset_id/ad_id` стабильны. Join «лид -> расход» делаем по ID.
2. Префикс бизнеса обязателен: `prc` = Polar Recovery Club, `hs` = HomeStory. Он позволяет отнести кампанию к бизнесу, даже если кабинет общий (сейчас `business` у `ads_*` nullable, назначается вручную, `01-code-audit.md` п.3.1).
3. Нижний регистр, латиница, без пробелов и диакритики (`piņķi` -> `pinki`), разделитель `_` внутри поля, `-` между частями, не более ~60 символов.

**Шаблон имени кампании** (в самом кабинете Meta/Google; те же значения идут в `utm_campaign`):

`{biz}_{plat}_{goal}_{geo}_{lang}_{offer}_{yymm}`

| Часть | Значения | Пример |
|---|---|---|
| biz | `prc`, `hs` | `prc` |
| plat | `meta`, `goog` | `meta` |
| goal | `book` (запись), `lead` (заявка/замер), `msg` (WhatsApp/DM), `brand`, `rmk` (ремаркетинг), `aware` | `book` |
| geo | `riga`, `pinki`, `lv` | `pinki` |
| lang | `lv`, `ru`, `en` | `ru` |
| offer | короткий оффер/услуга: `firstsession`, `breath`, `curtains`, `drycl`, `measure` | `firstsession` |
| yymm | год-месяц запуска | `2611` |

Пример: `prc_meta_book_pinki_ru_firstsession_2611`. Для групп/объявлений: ad set = `{audience}_{placement}`, ad = `{creative_slug}_{v}`; имена нужны людям, система опирается на ID.

**Параметры ссылки (`UTM` + ID):**

| Параметр | Значение | Примечание |
|---|---|---|
| `utm_source` | `meta` / `google` | не `facebook/instagram`: плейсмент отдельно |
| `utm_medium` | `paid_social` (Meta), `cpc` (Google Search), `paid_video`/`display` по случаю | единый словарь, иначе GA4 разнесёт каналы |
| `utm_campaign` | имя кампании по шаблону | |
| `utm_content` | `{{ad.name}}` или slug креатива | для A/B креативов Лаборатории |
| `utm_term` | Google: `{keyword}`; Meta: пусто или `{{adset.name}}` | |
| `utm_id` | ID кампании (число) | GA4 понимает `utm_id` [ПРОВЕРИТЬ] |
| `gp_c`, `gp_as`, `gp_ad` | ID кампании/адсета/объявления (наше расширение) | для Meta через динамические параметры `{{campaign.id}} {{adset.id}} {{ad.id}}` и `{{placement}}`; для Google через ValueTrack `{campaignid} {adgroupid} {creative} {matchtype} {network} {device}` [ПРОВЕРИТЬ в Meta URL Parameters и Google ValueTrack: страницы не открывались] |

Правила:
- Google Ads: **auto-tagging включён** (даёт `gclid`), UTM задаются через tracking template на уровне аккаунта (шаблон `{lpurl}?utm_source=google&utm_medium=cpc&utm_campaign={_campaign}&gp_c={campaignid}&gp_as={adgroupid}&gp_ad={creative}`) [ПРОВЕРИТЬ синтаксис]. Auto-tagging и UTM не конфликтуют.
- Meta: параметры задаются в поле «URL parameters» объявления; динамические макросы подставляет Meta.
- Одна ссылка = один бизнес. Ссылки HomeStory ведут на `homestory-riga.com`, Polar - на `polar-recovery-club.com` или на публичный `/book`.
- Парсер панели: если `utm_campaign` не соответствует шаблону, touch сохраняется, но получает `naming_ok=false`; в панели показывается список «кампании с нестандартным именем» (тихая деградация вместо потери данных).
- В Лаборатории (`lab_bindings.utm_*`) использовать те же значения, не вводить второй стандарт.

### 2.2 Идентификаторы клика и что с ними делать

| Идентификатор | Откуда | Что значит / ограничение | Как использовать | Источник |
|---|---|---|---|---|
| `gclid` | URL при включённом auto-tagging Google Ads | клик по рекламе Google. Импорт конверсии по gclid возможен не позднее **90 дней** после клика; Google хранит gclid 90 дней; клик обрабатывается с задержкой: ошибку «не найден» лечить повторной загрузкой через 6-12 часов | хранить в touch и в lead_attribution; в Data Manager `adIdentifiers.gclid` | [O] support.google.com/google-ads/answer/10029210 |
| `gbraid` | URL (iOS-веб из приложений, ограничения ATT) | агрегированный идентификатор; приоритет при загрузке: `gclid` -> `wbraid` -> `gbraid`; при отсутствии `gclid` пользовательские идентификаторы для gbraid/wbraid игнорируются (по `03-google-ads.md` п.6.1) | хранить; слать, если нет gclid | [O-03] |
| `wbraid` | URL (веб-в-приложение, iOS) | то же | то же | [O-03] |
| `fbclid` | URL при клике по рекламе Meta (и по обычным ссылкам из Facebook) | **регистрозависим; не менять** | из него строится `fbc` | [O] developers.facebook.com/docs/marketing-api/conversions-api/parameters/fbp-and-fbc |
| `fbc` | cookie `_fbc` (ставит Pixel) или собирается на сервере | формат `fb.<subdomainIndex>.<creationTime_ms>.<fbclid>`; subdomainIndex: `com`=0, `example.com`=1, `www.example.com`=2; если cookie нет, creationTime = момент первого наблюдения fbclid; cookie 90 дней, ставить HTTP-ответом | слать в CAPI с каждым событием | [O] тот же URL |
| `fbp` | cookie `_fbp` (Pixel) | формат `fb.<subdomainIndex>.<creationTime>.<random>`; без Pixel можно сгенерировать самим, но смысла мало | слать в CAPI, дедуп-резерв | [O] тот же URL |
| `ctwa_clid` | `referral` в вебхуке WhatsApp `messages` при заходе из Click-to-WhatsApp рекламы; отсутствует для плейсмента WhatsApp Status | идентификатор клика; рядом `source_id` = ID рекламы, `source_url`, `headline`, `body`, `media_type` | сохранить в разговоре/контакте; для CAPI `user_data.ctwa_clid` (не хэшировать) | [O] developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/text ; CAPI: .../conversions-api/business-messaging |
| `referral.ad_id` (Instagram) | вебхук `messages` при заходе из Click-to-Direct рекламы (CTD); `source = ADS`; `ads_context_data.ad_title` | ID рекламы, но не клик-id; для CAPI используется `ig_sid` (IGSID) + `instagram_business_account_id` | сохранить `ad_id`, `ref`, IGSID | [O] developers.facebook.com/documentation/business-messaging/instagram-messaging/webhooks |
| `leadgen_id` / `lead_id` | Lead Ads (Meta instant form), вебхук `leadgen` | 15-17 значный ID, **не хэшируется**; `ad_id`, `form_id` приходят в вебхуке | сохранить; CAPI с `lead_id` | [O-02] |
| `gad_source`, `gad_campaignid`, `session_start_time_usec`, `sessionAttributes` | параметры/атрибуты сессии Google | альтернатива/дополнение gclid при загрузке в Data Manager («рекомендуемый способ - base64 `sessionAttributes`») | [ПРОВЕРИТЬ, как получить `sessionAttributes` на нашей стороне; сначала обойтись gclid] | [O] developers.google.com/data-manager/api/devguides/events/google-ads/offline/send-events |
| `visitor_id` (наш) | random UUID в first-party cookie `gp_vid` | не личные данные сами по себе; склейка с контактом только на форме/сообщении | ключ для touchpoints | наш |

Что НЕ собирать: TikTok/Yandex/LinkedIn и т.п. click-id (нет рекламы), сырой IP (для CAPI IP нужен, см. 5.1; хранить зашифрованно и недолго).

### 2.3 First touch / last touch: правила

Храним **все касания** (`touchpoints`), а модель считаем при чтении. Но для быстрого и дешёвого доступа на сайте ведём две cookie.

| Понятие | Определение | Хранение на сайте |
|---|---|---|
| First touch | самое раннее касание посетителя с известным источником (не `direct`) в пределах lookback | cookie `gp_ft` (set-once) |
| Last non-direct touch | последнее платное/реферальное касание перед лидом; direct и внутренние переходы не перезаписывают | cookie `gp_lt` (перезапись) |
| Last paid touch (основной для денег) | последнее касание с `utm_medium in (cpc, paid_social, paid_video)` или с click-id | выбирается при чтении из `touchpoints` |
| Lookback (окно) | Polar: 14 дней, HomeStory: 60 дней (цикл дольше) [ОЦЕНКА, настраивается `settings`] | |

Cookie `gp_*`: `Secure; SameSite=Lax; Path=/`; значение компактный JSON/base64 (`utm_*`, `gclid/gbraid/wbraid/fbclid`, время, `landing_path`, `referrer_host`, `naming_ok`), без PII.

Ограничение Safari/ITP [3P: usehardal.com/safari-itp-guide, stape.io/blog/safari-itp-update-limits-cookies-to-7-days-for-responses-from-3rd-party-ips; официальная страница WebKit https://webkit.org/tracking-prevention/ **не открылась (доступ не подтверждён)**, ПРОВЕРИТЬ]: cookie, записанные через `document.cookie`, живут до 7 дней, ссылки с «декорацией» (click-id) сокращают до 24 часов, ответы с чужого IP (CNAME на другой IP) тоже до 7 дней. Следствие: в Safari посетитель, вернувшийся через 8+ дней, потеряет cookie-атрибуцию. Для Polar (короткий цикл) приемлемо; для HomeStory (длинный) закрываем **идентификацией на форме/сообщении** (контакт сохраняет первый и последний touch в CRM навсегда) и полем «Откуда узнали?». Кроме того, Instagram/Facebook открывают ссылки во встроенном браузере: клик и последующая запись могут идти в разных браузерах; склейка только через телефон/email [ОЦЕНКА].

### 2.4 Как сохранять на сайтах обоих бизнесов

Сайты и CMS неизвестны [Неясно]; ниже два варианта развёртывания и матрица.

Единый механизм:
1. **GTM web-контейнер** на каждом сайте (один контейнер на бизнес), внутри CMP + Consent Mode (раздел 4), Meta Pixel, Google tag (Ads conversion), наш тег **«GP Track»** (custom HTML, ~2 КБ, без внешних зависимостей).
2. «GP Track» при загрузке: читает query (`utm_*`, `gclid`, `gbraid`, `wbraid`, `fbclid`, `gp_*`), `document.referrer` (только хост), создаёт/обновляет `gp_vid`, `gp_ft`, `gp_lt` **только если CMP сообщил `ad_storage=granted` (или `analytics_storage=granted` для UTM-статистики)**; иначе держит значения в памяти страницы.
3. Отправка в панель: при событии `form_submit`, клике по WhatsApp/Telegram/`tel:` и по ссылке на Altegio тег делает `navigator.sendBeacon`/`fetch` на `https://<панель>/api/t/intent` (CORS только для доменов из `tracking_sites`) с ключом сайта (публичный, ограничивает домен, не секрет) и возвращает `event_id` (UUID) для дедупликации браузерного пикселя и серверного события.
4. Если форма отправляется самим CMS (письмо/CRM сайта), «GP Track» дописывает в форму **скрытые поля**: `gp_ft`, `gp_lt`, `gp_vid`, `gp_event_id`, `gp_consent` (JSON: ad_storage, ad_user_data, ad_personalization, analytics_storage, версия баннера, время). Панель принимает такое письмо через существующий `handleEmail`/`/api/webhooks/email` и разбирает блок [ПРОВЕРИТЬ, как заявки с сайтов попадают в CRM сегодня: форма -> email -> `handleEmail`? форма -> прямой вызов? Неясно].
5. Лучше всего: форма сайта шлёт POST прямо в панель `/api/t/lead` (рядом с `/book/send`): тогда есть контакт, согласие, touches и `event_id` в одной транзакции (по образцу `src/app/(public)/book/send/route.ts`: advisory lock, `grantConsent`, `createTask`, `emit`).

Матрица по типам сайта [ОЦЕНКА, проверить на фактическом CMS]:

| CMS | GTM | Скрытые поля | Заметка |
|---|---|---|---|
| Tilda | через «Вставить в HEAD/BODY» (Settings -> More -> HTML) | форма Tilda принимает скрытые поля (поле «Скрытое»), UTM Tilda хранит сама в cookie `TildaUTM` | есть интеграция вебхука форм (POST), можно слать прямо в панель |
| WordPress | плагин/тема, `functions.php` | Contact Form 7/Fluent: hidden fields, JS-автозаполнение | удобно ставить CMP-плагин |
| Wix/Squarespace/Webflow | Custom code / Integrations | зависит от платформы | часто нельзя изменить `<head>` на бесплатном тарифе |
| Shopify (если `/shop` на нём) | Customer events (Web Pixels), не GTM в чекауте | | продажи купелей: Purchase отдельным потоком |
| Самописный | прямая вставка | любые | проще всего |

Публичный `/book` панели: источник читается **на сервере** из `req.url` при GET-рендере (скрытые поля формы заполняются серверно, JS не нужен); это единственная точка, где можно собрать атрибуцию без CMP-тега, но cookie ставить нельзя без согласия [ЮРИСТ]. Трафик на `/book` должен приходить со ссылками с UTM (Polar может вести рекламу сразу на `/book`; тогда Altegio остаётся этапом «Записать в Altegio» вручную).

### 2.5 Формы, мессенджеры, звонки: что и как

| Канал входа | Что сохраняем | Как | Что делает панель |
|---|---|---|---|
| Форма сайта (Polar «Request consultation», HomeStory «Оставить заявку/замер») | touches, `event_id`, согласия | скрытые поля или POST в `/api/t/lead` | создаёт контакт, `lead_attribution`, `conversion_event(lead)` |
| Meta Lead Ads | `leadgen_id`, `ad_id`, `adset_id`, `campaign_id`, `form_id`, `created_time` | расширить `fields=` в `handleLead`: `ad_id,adset_id,adset_name,campaign_id,campaign_name,ad_name,form_id,created_time` [ПРОВЕРИТЬ в Lead reference] | детерминированная атрибуция (confidence = deterministic) |
| Click-to-WhatsApp (реклама Meta) | `ctwa_clid`, `referral.source_id` (ID рекламы), `source_url`, `headline` | вебхук `messages` -> сохранить `referral` в первом сообщении разговора | `touchpoints(kind='ctwa')` + привязка к контакту; сообщения отвечает админ как сейчас |
| Кнопка WhatsApp на сайте | наш `ref`-код | ссылка `wa.me/<номер>?text=<приветствие> %5Bref%3AABCD%5D`, код `ABCD` выдаёт `/api/t/intent` и связывает с `visitor_id`/touch; `ingestInbound` ищет `ref:` в первом сообщении | органическая и платная атрибуция сайта -> WhatsApp. Приватность: код нейтральный, не содержит PII, описать в политике [ЮРИСТ] |
| Telegram (боты `tg-polar`, `tg-homestory`) | payload `/start <код>` | ссылка `t.me/<бот>?start=<код>` (deep link) [ПРОВЕРИТЬ: https://core.telegram.org/bots/features#deep-linking, страница не открывалась] | `handleTelegramClient` разбирает payload |
| Instagram DM: из рекламы CTD | `referral.ad_id`, `ads_context_data.ad_title`, `source=ADS` | вебхук `messages` | детерминированно |
| Instagram DM: органика (профиль, сторис, ig.me) | `ref` из ig.me-ссылки, если задана; но `messaging_referral` описан как событие для **существующих** разговоров [O], для новых диалогов ПРОВЕРИТЬ https://developers.facebook.com/documentation/business-messaging/instagram-messaging/features/ig-me-links | иначе источник = `instagram_dm_organic`, `unknown_campaign` | self-reported вопрос «Откуда вы о нас узнали?» первым сообщением-шаблоном |
| Звонок | см. 2.6 | | |
| Telegram/WhatsApp админ создал лид вручную | обязательный выбор источника в карточке («Откуда узнали») из словаря + «реклама Meta/Google/Instagram/сайт/рекомендация/другое» | UI панели | `confidence=self_reported` |

### 2.6 Звонки: отслеживаемые номера, законно ли и как

| Подход | Как работает | Правовая и техническая сторона | Решение |
|---|---|---|---|
| Google forwarding number (call reporting) | подмена номера Google на сайте/в объявлении | **Латвия не входит в список стран**; при недоступности call reporting отключается, чтобы работали call assets [O: support.google.com/google-ads/answer/2382961] | не использовать |
| Динамическая подмена номера (DNI) на сайте через cookie | сервис call-tracking (iovox/CallRail и т.п.) показывает номер из пула по источнику | нужны скрипты и cookie, то есть согласие по ePrivacy; данные текут к платформам только при согласии [3P: matelso.com/en/blog/gdpr-compliant-call-tracking-a-4-step-plan/], в Латвии это ст. 7.1 Informācijas sabiedrības pakalpojumu likums [O-07: likumi.lv/ta/id/96619], Google Ads: нужен Consent Mode [O: support.google.com/google-ads/answer/13695607]; поставщик номеров = обработчик, нужен договор (DPA) [3P matelso]; наличие LV-поставщиков не исследовано [Неясно] | фаза 3, только если звонки дают заметную долю (HomeStory) |
| Статические номера под источник (например, один номер на сайте, отдельный в Google Business Profile/в рекламных call assets, отдельный в Meta-рекламе) | счёт звонков по номеру, без cookie | без cookie ниже порог согласия [3P matelso: «метод можно использовать без cookie», но даёт агрегат и нужен договор с оператором]; точный вывод по Латвии [ЮРИСТ]. Стоимость доп. номеров/SIM [Неясно] | **рекомендация на старте для HomeStory** (2-3 номера) |
| Клик по `tel:` как событие на сайте | событие `phone_click` в GTM, `sendBeacon` в панель | это намерение, а не звонок; без cookie можно слать только агрегат | да, как лид-сигнал с пометкой `intent` |
| Ручной ввод звонка | админ отвечает на звонок и выбирает источник в карточке | единственный способ связать звонок с человеком и в итоге с деньгами | **обязательное поле** при создании лида `channel=phone` |
| Запись звонков | | требуется уведомление звонящего и основание обработки; в источниках про запись разговор не раскрыт [Неясно/ЮРИСТ] | не включать |

Мониторинг звонков Google: call assets без call reporting работают, но конверсию по длительности звонка Google в этом случае не засчитает как с forwarding number [ПРОВЕРИТЬ в https://support.google.com/google-ads/answer/6100664].

---

## 3. Altegio: записи и связь с рекламой

### 3.1 Что официально есть

| Возможность | Факт | Источник |
|---|---|---|
| Вебхуки | включаются в UI: Администрирование -> Настройки -> Системные настройки -> Для разработчиков; URL + выбор событий; или API `GET/POST /hooks_settings/{location_id}` | [O] alteg.io/en/support/knowledge-base/4870052386973/ ; developer.alteg.io/en/developers/openapi/webhooks |
| Ресурсы вебхука | `company`, `staff`, `service`, `service_category`, `client`, `record`, `loyalty_card`, `schedule`, `good`, `goods_operations_*`, финансовые транзакции | [O] developer.alteg.io |
| Событие `record` | «создана, изменена, удалена запись»; `data` совпадает с ответом `GET /record/{company_id}/{record_id}`; конверт: `company_id`, `resource`, `resource_id`, `status`; список значений `status` в документации не приведён (для delete событие шлётся один раз) | [O] developer.alteg.io |
| Аутентификация | общий `Authorization: Bearer` токен аккаунта (не секрет на URL), подписи нет; в нашем коде проверка `?key=` в URL | [O] developer.alteg.io; [КОД] |
| Надёжность | at-least-once; дедуп по `X-Hook-Id` (UUID, одинаков при повторах); повторы до 2 раз (через 5 и 30 с) при сбое соединения/429/5xx; не повторяются таймауты после отправки и прочие 4xx; таймаут 5 с на соединение и 10 с всего; **события могут прийти не по порядку; повтор может нести более свежие `data`; нет журнала доставок, тест-отправки и повторного воспроизведения** | [O] developer.alteg.io |
| Поля записи (API) | `from_url` («источник бронирования», в примере пустая строка), `created_user_id`, `comment`, `custom_fields`, `client{id,name,phone,email,success_visits_count,fail_visits_count}`, `paid_full`, `prepaid`, `prepaid_confirmed`, `attendance`/`visit_attendance`, `deleted`, `create_date`, `last_change_date`; всего 59 свойств, `online`, `source`, `utm` на открытой части не видны | [O] developer.alteg.io/en/b2b-v1/openapi/appointments/get_appointment |
| Создание онлайн-записи через API | нет полей UTM/source/referrer; можно `custom_fields` (ключи должны быть заранее созданы как поля записи в локации), `comment`, `type` («источник записи», пример `mobile`), `api_id` (ID во внешней системе) | [O] developer.alteg.io/en/public/openapi/online-booking/create_online_booking |
| Аналитика виджета | в настройках ссылки/формы онлайн-записи: Google Analytics (ID), Meta Pixel (ID), GTM (только на уровне формы, не ссылки), доп. счётчики `add_ga`, `add_fb` на ссылке; виджет шлёт ~26 событий во все счётчики сразу: `widget_loaded`, `service_selected`, `time_selected`, `send_contacts`, **`booked`** («запись создана»), `phone_approved`, `appointment_changed`, `appointment_deleted` и др. | [O] alteg.io/en/support/knowledge-base/4905099766557-online-booking-analytics/ ; .../4903410465437-description-of-events-for-analytics/ ; .../facebook-pixel-and-altegio-online-booking/ |
| Передача Client ID | галка «Pass the custom Client ID parameter» + custom dimension в Google Analytics (описано под Universal Analytics: «receptionist rights (Universal Analytics version)») | [O] alteg.io/en/support/knowledge-base/4903416722205-how-to-set-up-client-id-transfer ; применимость к GA4 [Неясно] |
| iframe, отдельный домен, кросс-доменность | **документация не описывает**; рекомендуют писать в поддержку | [O] те же страницы |
| UTM в записи | **не описано ни в виджете, ни в вебхуках** | [O] |

### 3.2 Как связываем (в порядке надёжности)

| # | Способ | Что даёт | Ограничения | Решение |
|---|---|---|---|---|
| A | **Через контакт**: клик -> заявка/сообщение/звонок/форма (с touch) -> контакт (телефон/email) -> запись Altegio по тому же телефону (`syncAltegio`/`findOrCreateContact` уже склеивают) | основная атрибуция записей; новые клиенты (`is_first_visit`) | если человек записался прямо в виджете без предыстории - атрибуции нет | **основной способ** |
| B | Заявка в панель `/book` (запрос) -> админ создаёт запись -> связываем запрос и запись по контакту и окну (запись создана в течение 14 дней после запроса) | цикл заявка->запись виден, время реакции, конверсия «запрос -> запись» | зависит от дисциплины админа | да |
| C | Pixel/GA внутри виджета Altegio (ID задаётся в настройках формы/ссылки) | события `booked` в Meta/Google платформенной атрибуции | виджет на чужом домене или в iframe: first-party cookie сайта недоступны, в Safari/Firefox сторонний контекст режется [3P/ОЦЕНКА]; fbclid/gclid не доедут, если ссылка на Altegio не несёт их; **нет consent-интеграции с нашим CMP** [Неясно] | включить как резерв и для ремаркетинга «начал запись и бросил» (`widget_loaded`, `service_selected`), но не как источник правды |
| D | Передать UTM в сам Altegio: ссылка/виджет открывается на странице с `?utm_...`, а `from_url` в записи хранит URL | если `from_url` содержит полный URL с query - получаем UTM «бесплатно» во вебхуке/API | **не подтверждено** [Неясно] | сделать дешёвый тест (см. 3.3) |
| E | Панель создаёт запись через API (`create_online_booking`) с `custom_fields.utm_*` или `comment` | UTM внутри записи; вебхук возвращает их | противоречит решению D-45 «Altegio - источник записей, /book - запрос» [КОД `book/page.tsx`]; нужен свой выбор слота; custom fields надо создать в Altegio | отложить; решение владельца |
| F | Мост «наша кнопка записи»: клик по ссылке на Altegio логируется в панели (`touchpoints(kind='booking_click')`, с `visitor_id`) -> запись появляется позже -> совпадение по времени (клик, затем создание записи <= 60 минут, без контакта) | вероятностная связь | слабая, ложные совпадения при >1 посетителе | не использовать для денег; только подсказка |
| G | Консолидация по e-mail/телефону клиента из GA/Pixel Advanced Matching | | в виджете нет | нет |

### 3.3 Тест-план для Altegio (1 час)

1. Открыть ссылку записи на сайте с `?utm_source=test&utm_campaign=prc_test&fbclid=TEST123`, сделать пробную запись -> через API `GET /record/{company}/{id}` посмотреть `from_url`, `comment`, `custom_fields`, `source`, `online` -> результат определяет, возможен ли вариант D.
2. Включить вебхук `record`, сделать запись, изменить, отменить -> зафиксировать значения `status` и порядок доставки; сравнить с `syncAltegio`.
3. Спросить в поддержке Altegio (вопросы в 8.3).

### 3.4 Что менять в обработке Altegio в панели (описание, код не трогаем)

- Вебхук: дополнительно проверять `Authorization: Bearer`, если Altegio его присылает (сейчас только `?key=`) [КОД]; сохранять сырой конверт `webhook_events` (уже `storeEvent`); отвечать 2xx быстро (сейчас только постановка в очередь: хорошо; лимит 10 с).
- `syncAltegio`: помимо `status`/`amount`, сохранять `from_url`, `created_user_id`, `comment`, `custom_fields`, `paid_full`, `prepaid`, `create_date`, `last_change_date` в `bookings.raw` (сейчас `raw` = `{id, attendance, source}`), потому что вебхук «пришлёт будущее» и повторы несут актуальные данные [O].
- Сверка: cron `*/30` оставить как страховку (вебхуки без replay), окно 30 назад/14 вперёд [КОД]; добавить недельную сверку глубже (90 дней) для поздних изменений `attendance`.
- Маппинг в конверсионные события: см. 5.4.

---

## 4. Согласие, баннер, Consent Mode v2, server-side vs свой эндпоинт, что можно без согласия

### 4.1 Правовая рамка [ЮРИСТ: не юридическая консультация]

| Норма | Суть | Источник |
|---|---|---|
| ст. 7.1 Informācijas sabiedrības pakalpojumu likums | хранение/доступ к информации на устройстве только с согласием, кроме строго необходимого | [O-07] likumi.lv/ta/id/96619 |
| Практика DVI (Datu valsts inspekcija) | аналитические cookie требуют предварительного согласия; технические не требуют, но информирование обязательно; принять и отклонить рядом, закрытие баннера не согласие, согласие должно быть доказуемым, легко отзываемым и обновляться; проверки и предупреждения 2022 | [3P] secureprivacy.ai/blog/latvia-dpa-dvi-cookie-guidelines (свод; оригинал DVI https://www.dvi.gov.lv/lv/media/3117/download открыт в 07, повторно не читался) |
| Политика Google в ЕЭЗ | чтобы использовать измерение, персонализацию и ремаркетинг, нужно собирать согласие у пользователей ЕЭЗ и передавать сигналы Google; без Consent Mode «Google не сможет проверить выбор пользователей, возможна потеря данных» | [O] support.google.com/google-ads/answer/13695607 |
| Здоровье | анкеты противопоказаний Polar - особая категория данных; не в пиксель/CAPI/аудитории | [O-07] |
| Язык | интерфейс баннера и политики: LV по умолчанию, RU и EN переключаемы; закон о госязыке по ст. 21 | [O-07] |

### 4.2 Consent Mode v2 и баннер: как настроить

- Типы: `ad_storage`, `analytics_storage`, **`ad_user_data`** (отправка пользовательских данных Google для рекламы; нужна для измерения, в т.ч. enhanced conversions), **`ad_personalization`** (персонализация). v2 с ноября 2023 [O] developers.google.com/tag-platform/security/guides/consent ; support.google.com/tagmanager/answer/10718549.
- Порядок: `gtag('consent','default',{...})` на каждой странице **до** любых `config/event`; по умолчанию для ЕЭЗ все четыре `denied`; `wait_for_update` ~500 мс; при выборе пользователя `gtag('consent','update',...)`; **Consent Mode сам выбор не хранит, хранить надо на стороне CMP/cookie/localStorage** [O] тот же URL. В GTM: триггер Consent Initialization для тега CMP, на тегах «Additional Consent Checks» [O] support.google.com/tagmanager/answer/10718549.
- Basic vs Advanced: Basic = теги Google не грузятся до согласия; Advanced = грузятся и шлют «cookieless pings» при denied для моделирования. Различие на открытых страницах не описано (страница с концептом не открывалась) [ПРОВЕРИТЬ]. Рекомендация [ЮРИСТ/ОЦЕНКА]: **Basic** для обоих сайтов, т.к. юридически консервативнее, а при малом трафике моделирование Google вероятно не включится (`03-google-ads.md` п.6.3 [П]; порог моделирования [ПРОВЕРИТЬ]). Продуктовая цена: часть конверсий не будет видна платформе, но она есть в CRM и будет передана оффлайн с согласием.
- Дополнительно: `url_passthrough`/`ads_data_redaction` настройки gtag [ПРОВЕРИТЬ]; не использовать `url_passthrough`, пока не решено юридически.
- Meta Pixel: загружать только после согласия `ad_storage`/маркетинг (в CMP-интеграции GTM «consent required»); Meta своего Consent Mode не требует в Pixel, но обязанность собирать согласие на рекламодателе [ЮРИСТ; Meta policy страницу не открывал].
- CMP: нужен баннер с тремя категориями (необходимые, аналитика, маркетинг) и равными кнопками «Принять»/«Отклонить»/«Настроить», тексты LV/RU/EN, журнал согласий (ID согласия, время, версия). Варианты [3P, ПРОВЕРИТЬ цены и сертификацию Google CMP Partner]: Cookiebot, CookieYes, Usercentrics, Complianz (для WordPress), open-source `orestbida/cookieconsent`. Для малых сайтов подойдёт платный CMP с автоматическим Consent Mode v2 и шаблоном GTM, чтобы не писать самому [ОЦЕНКА].
- **Наш слой согласий на форме**: отдельный необязательный чекбокс (по умолчанию не отмечен): «Ļauju izmantot manus kontaktdatus reklāmas efektivitātes mērīšanai (nosūtīt Meta/Google šifrētā veidā)» / RU / EN; результат пишется в `consent_records` новой целью `ads_measurement` (рядом с `data_processing`), а на touch сохраняется `consent_snapshot` CMP на момент клика/лида.
- Правило отправки (жёсткое, реализуется в воркере доставки): **событие уходит в платформу только если** (а) на touch/лиде зафиксирован `ad_user_data=granted` (и `ad_personalization=granted` для персонализации/ремаркетинга) **или** (б) контакт дал явное согласие `ads_measurement`. Иначе `status=skipped_consent`, причина в журнале.

### 4.3 Server-side GTM или свой эндпоинт

| Критерий | Server-side GTM (Cloud Run / Stape / Addingwell) | Свой эндпоинт в панели (`/api/t/*` + воркер доставки) |
|---|---|---|
| Что решает | first-party домен для сбора браузерных событий, продление cookie (ограничено ITP при CNAME на чужой IP), фильтрация данных, меньше JS на странице | сбор намерений/лидов, склейка с CRM, CRM-события (стадии, оплаты, визиты) в CAPI и Data Manager |
| События «в браузере» (просмотр страницы, `Lead` на сайте) | да | только события, которые мы сами отправляем из тега |
| Оффлайн/CRM-стадии (квалифицирован, оплатил) | всё равно нужен источник из CRM: sGTM для них не нужен | **необходим, источник правды** |
| Согласие | наследует CMP-контекст, но легко «обойти» ошибкой в конфиге | проверка в нашем коде (раздел 4.2), журналируется |
| Стоимость | Stape Enterprise 20 млн запросов 2 000 EUR/год (~167 EUR/мес); Cloud Run на реальном магазине ~65 EUR/мес после оптимизации (экстраполяция одного теста) [3P: analyzify.com/hub/google-cloud-run-vs-stape-pricing]; для двух малых сайтов минимальный уровень [ОЦЕНКА] десятки EUR/мес, нижние тарифы Stape [ПРОВЕРИТЬ] | инфраструктура панели (уже есть) |
| Сложность | выше: два контейнера, DNS, лимиты, мониторинг | ниже: код на уже существующем стеке (pg-boss, `mutate`, `redact`) |
| Риск | лишняя точка отказа и потеря событий при ошибке | то же, но контролируем |

Рекомендация:
- **Фаза 1-2: браузер (GTM web + CMP + Pixel + Google tag) + свой эндпоинт и воркер доставки.** Дедуп по `event_id`/`transactionId`.
- **sGTM только если** (а) доля Safari/iOS высока и потеря cookie-атрибуции подтверждена данными панели (`% лидов без touch`), или (б) трафик вырастет до уровня, где потеря браузерных событий дороже 60-170 EUR/мес [ОЦЕНКА]. Не внедрять «потому что модно».

### 4.4 Что законно без согласия (консервативно) [ЮРИСТ]

| Действие | Без согласия? | Комментарий |
|---|---|---|
| Работа сайта, сессия формы, CSRF, балансировка, защита от спама (необходимые) | да | исключение «строго необходимо» |
| Приём заявки и создание контакта в CRM, договор/запрос клиента, задача админу | да, на основании запроса/договора и (на `/book`) обязательного согласия `data_processing` [КОД] | отдельно информировать в политике |
| Чтение UTM/click-id из URL **в момент отправки формы** и отправка вместе с формой (без записи в cookie/localStorage) | спорно; чаще допускают как данные запроса/сервера. Без записи на устройство ст. 7.1 не вступает, но обработка персональных данных требует основания (законный интерес/согласие) | [ЮРИСТ] |
| Серверные логи (URL с UTM, `Referer`) короткий срок | как обычные серверные логи | не использовать для профилирования |
| Cookie `gp_vid/gp_ft/gp_lt` | **нет**: аналитика/маркетинг, нужно согласие | после согласия |
| Агрегированная cookie-less статистика (счётчики без идентификаторов) | нет единого ответа DVI в источниках [Неясно] | не полагаться |
| Передача хэшированных email/телефона или click-id в Meta/Google | **нет**: раскрытие третьей стороне в рекламных целях, нужны согласие (`ad_user_data`/форма) и запись в политике | реализовано правилом 4.2 |
| Lead Ads: лид пришёл от Meta, возврат события с `lead_id` без хэшей PII | наименьший риск (идентификатор принадлежит Meta; человек оставил данные в форме Meta) | всё равно в политике; [ЮРИСТ] |
| CTWA: возврат события по `ctwa_clid` | то же | то же |
| Любая отправка данных анкеты здоровья | **никогда** | [O-07] |

---

## 5. Передача конверсий обратно

### 5.1 Meta Conversions API (CAPI)

Эндпоинт: `POST https://graph.facebook.com/{API_VERSION}/{DATASET_ID}/events?access_token=...`; до **1 000 событий** на запрос, при невалидном событии отклоняется вся пачка; `test_event_code` из Events Manager для тестов; события видны в Events Manager до 20 минут [O] developers.facebook.com/docs/marketing-api/conversions-api/using-the-api. Версия Graph: использовать ту же, что для Marketing API (`META_GRAPH_VERSION`, в коде по умолчанию `v25.0` [КОД]; `02-meta-ads.md`: актуальна v26.0).

**Параметры сервера события** [O] developers.facebook.com/docs/marketing-api/conversions-api/parameters/server-event:
- `action_source` (обязателен): `email`, `website`, `app`, `phone_call`, `chat`, `physical_store`, `system_generated`, `business_messaging`, `other`.
- `event_time` (обязателен): Unix, секунды, GMT; **не старше 7 дней; если хоть одно событие в запросе старше, отклоняется весь запрос**.
- `event_id`: для дедупликации с браузером; **`event_source_url` обязателен для `website`**.
- `user_data` обязателен; `data_processing_options` (`LDU`) относится к США, для Латвии не применять.

**Хэширование** [O] .../parameters/customer-information-parameters: SHA-256 после нормализации для `em` (trim+lowercase), `ph` (только цифры, с кодом страны, без ведущих нулей), `fn`, `ln`, `ct`, `country` (ISO alpha-2, lowercase) и др.; `external_id` хэшировать рекомендуется; **не хэшируются**: `client_ip_address` (должен быть валидным IPv4/IPv6), `client_user_agent`, `fbc`, `fbp`, `lead_id`, `ctwa_clid`, `ig_sid`, `ig_account_id`, `page_id`, `page_scoped_user_id`.

**Дедупликация** [O] .../deduplicate-pixel-and-server-events:
- Рекомендуется пара `event_name + event_id` одинаковая в Pixel (`eventID`) и CAPI; второе событие отбрасывается, если пришло в пределах **48 часов** после первого с тем же `event_id`.
- Резерв: `event_name` + `fbp` и/или `external_id`; работает только в порядке «браузер, затем сервер»; для двух серверных событий дедуп не гарантируется. Поэтому защиту от дублей между серверными отправками обеспечиваем **собственной идемпотентностью** (`request_key`), а не Meta.

**CAPI для мессенджеров (CTWA и Instagram DM)** [O] developers.facebook.com/docs/marketing-api/conversions-api/business-messaging:
- `action_source = business_messaging`, `messaging_channel` = `whatsapp` | `instagram` | `messenger`.
- WhatsApp: `user_data.whatsapp_business_account_id` + `ctwa_clid` (из `referral` вебхука; хранить вместе с разговором).
- Instagram: `instagram_business_account_id` + `ig_sid`.
- События: `Purchase`, `LeadSubmitted`, `QualifiedLead`, `InitiateCheckout`, `OrderCreated` и др.; события должны отражать взаимодействия внутри диалога; конверсии на сайте шлём через обычный CAPI. Срок отправки в документе не указан [ПРОВЕРИТЬ].

**Lead Ads + CRM:** «Conversions API for CRM / Conversion Leads»: только для Lead Ads, нужно >= 200 лидов/мес, загрузка не реже раза в сутки, целевая стадия в пределах 28 дней, `lead_id` 15-17 цифр [O-02]. На бюджетах 5-50 EUR/день условие по объёму, скорее всего, не выполнится [ОЦЕНКА]; отправку делаем только для отчётности/подготовки, оптимизацию не обещаем.

**Карта событий панели -> Meta:**

| Событие панели | Когда | `event_name` | `action_source` | Идентификаторы | Значение | Защита |
|---|---|---|---|---|---|---|
| `lead` (форма сайта) | форма принята | `Lead` | `website` (+ `event_source_url`, IP, UA, `fbc`, `fbp`, `em`, `ph`, `external_id`) | как слева | нет | согласие; `event_id` = `lead_event_id` из `/api/t/lead`, тот же в Pixel |
| `lead` (Lead Ads) | вебхук `leadgen` | не нужно (Meta знает лид) | - | - | - | отправляем только стадии (ниже) с `lead_id` |
| `lead` (CTWA/DM) | первое сообщение с referral | `LeadSubmitted` | `business_messaging` | `ctwa_clid`/`ig_sid` | нет | не слать, если нет `ctwa_clid`/`ig_sid` |
| `qualified` (Polar: запись создана в Altegio; HomeStory: замер назначен) | вебхук/смена этапа | `QualifiedLead` (мессенджеры) / `Schedule` (сайт/Lead Ads) [ПРОВЕРИТЬ допустимость стандартного `Schedule` для вашего dataset] | `system_generated`/`other` для события на сервере без браузерного контекста [Неясно, проверить в Test Events] | `lead_id` / `ctwa_clid` / `fbc`+`em`+`ph` | нет | `event_time` = время события |
| `attended` / `visit` (Polar, оплата на месте) | `bookings.status = attended` | `Purchase` | `physical_store` [O-02: для оффлайн] | `em`, `ph`, `fbc` из lead_attribution, `external_id` | `amount` EUR | старше 7 дней не отправлять (событие `expired`) |
| `paid` (HomeStory: платёж по заказу) | `payments` запись | `Purchase` | `phone_call` / `chat` / `other` по каналу сделки | как выше | сумма платежа | **частичные оплаты как отдельные события с уникальным `event_id` по `payment.id`** |
| Возврат/отмена | `no_show`, `cancelled`, refund | **ничего** (Meta не умеет отзывать) | - | - | - | отражаем только в CRM-отчёте |

Причина «слать мало»: чем больше событий с PII, тем выше правовая нагрузка; приоритет Фазы 2: `Lead` (сайт, с дедупом), `LeadSubmitted`/`QualifiedLead` (мессенджеры), `Purchase` (с суммой).

`physical_store`/62 дня: в офлайн-доке есть противоречие «7 дней» и «62 дня» для `physical_store` [O-02: developers.facebook.com/docs/marketing-api/conversions-api/offline-events] - ПРОВЕРИТЬ в Test Events; **в коде защитно считать 7 дней**.

### 5.2 Google Data Manager API (вместо `UploadClickConversions`)

Факты [O]:
- API: `POST https://datamanager.googleapis.com/v1/events:ingest`; **до 2 000 событий на запрос**; поля запроса `destinations[]`, `events[]`, `consent` (на запрос; перекрывается `consent` события), `validateOnly`, `encoding` (HEX или Base64 для хэшей), `encryptionInfo`; ответ `requestId`, `fieldWarnings[]`. Scope `https://www.googleapis.com/auth/datamanager`. Страница справочника обновлена 2026-11-03; статус релиза (GA/beta) на страницах не указан [Неясно]. Источники: developers.google.com/data-manager/api/reference/rest/v1/events/ingest ; developers.google.com/data-manager/api ; доступ: developers.google.com/data-manager/api/get-started/set-up-access [O-03].
- Назначение (destination): `operatingAccount {accountType: GOOGLE_ADS, accountId: 10-значный ID без дефисов}` (владелец конверсионного действия); `loginAccount` (для Advertiser: аккаунт, где пользователь Google-аккаунта-учётки; для Data Partner: ID партнёра); `productDestinationId` = ID конверсионного действия.
- **Два типа конверсионных действий:**
  - онлайн-события: действие типа `WEBPAGE` («Website»), `transactionId` дедуплицирует с конверсиями Google tag [O: .../devguides/events/google-ads/online/send-events];
  - оффлайн (клики): действие типа **`UPLOAD_CLICKS`** («Website (Import from clicks)») [O: .../devguides/events/google-ads/offline/send-events]. Для CRM-стадий нужен именно этот тип.
- События: `eventTimestamp` (обязателен, ISO 8601 со смещением, например `2026-11-18T15:07:01+02:00`), `transactionId` (**обязателен**; при повторе с тем же ID первая конверсия остаётся, следующие считаются корректировками), `eventSource` (`WEB`|`APP`), `conversionValue`+`currency` (ISO 4217), `userData.userIdentifiers` (хэшированные `emailAddress`, `phoneNumber`, `address`; при адресе обязательны `givenName`, `familyName`, `regionCode`, `postalCode`), `userProperties`, `cartData`, `destinationReferences` (при нескольких назначениях).
- Идентификаторы (нужен минимум один): `adIdentifiers.gclid|gbraid|wbraid`, `landingPageDeviceInfo.ipAddress`, `leadId`, `matchId`; `sessionAttributes`; `userData`; `eventDeviceInfo.ipAddress`. **Атрибуция только по `leadId` или `matchId` «пока недоступна»**; события только с ними не будут атрибутированы [O]. Следствие: не строить сценарии на Google Lead Form assets; если они включены, заявки Google lead forms вносить в CRM и отдельно учитывать без возврата.
- Хэширование: нормализовать (email trim+lowercase, телефон E.164), затем SHA-256, hex или Base64; `encoding` в запросе соответствует [O].
- Согласие: `consent.adUserData`, `consent.adPersonalization` (`CONSENT_GRANTED`/`CONSENT_DENIED`); в примерах `GRANTED`.
- Enhanced conversions for leads (ECL): поддержанный сценарий на offline-странице (идентификаторы пользователя хэшируются SHA-256); отдельных шагов настройки на открытом тексте нет [O]. Включение ECL в аккаунте Google Ads («Conversions -> Settings -> Enhanced conversions for leads», принятие условий) [ПРОВЕРИТЬ: справка Google Ads, не открывалась].
- Сроки (из справки по оффлайн-импорту, **для Data Manager страницы возраста события не нашлось [ПРОВЕРИТЬ]**) [O: support.google.com/google-ads/answer/10029210]: gclid-конверсия должна быть не позднее **90 дней** после клика; с персональными данными (enhanced conversions) **63 дня**; корректировки (отзыв/изменение значения) **до 55 дней** после записи конверсии; Google хранит gclid 90 дней; ошибка «клик ещё не обработан» лечится повтором через 6-12 часов; для Smart Bidding загружать не реже раза в день.
- Аутентификация: user OAuth с scope `datamanager` (для приложений с user-credentials потребуется верификация «в итоге») либо service account, добавленный пользователем в аккаунт Google Ads [O-03: set-up-access]. Для одного владельца и двух кабинетов практичнее **service account** (нет 7-дневного refresh token в режиме Testing) [O-03]. Developer token на страницах Data Manager не упомянут [O-03: ПРОВЕРИТЬ для создания conversion actions через Ads API; проще создать действия вручную в UI].

**Карта событий панели -> Google:**

| Событие | Канал | Конверсионное действие (создать вручную) | Идентификаторы | Значение | Окно |
|---|---|---|---|---|---|
| `lead` (сайт) | **браузер**: Google tag, тег Conversion (с условием consent), `transaction_id = lead_event_id` | `Lead (website)`, WEBPAGE, primary на старте | gclid из cookie тега | нет | в тот же момент |
| `qualified`/`booked` | Data Manager, оффлайн | `PRC Booking (offline)` / `HS Measure booked (offline)`, UPLOAD_CLICKS | `gclid` (иначе `wbraid`, `gbraid`), + `em`/`ph` для ECL | нет или усл. | gclid <= 90 дн., ECL <= 63 дн. |
| `attended` | то же | `PRC First visit (offline)` | то же | сумма | то же |
| `paid` | то же | `HS Paid order (offline)` | то же | сумма платежа, EUR | то же |
| отмена/возврат | корректировка (retract/restate) [Data Manager: ПРОВЕРИТЬ тип «conversion adjustments» из обзора] | | `transactionId` исходной | | <= 55 дн. |

Стратегия ставок [ОЦЕНКА, `03-google-ads.md` п.7.1]: при бюджете < ~10-20 x целевой CPA в день Smart Bidding не наберёт данных; на старте primary = `Lead (website)` и `Booking (offline)`; `Attended/Paid` вторичные (секундарные, для отчёта), пока нет >= ~30 действий/мес [ОЦЕНКА].

### 5.3 Порядок проверки и отладки

- Meta: `test_event_code` + Test Events, Diagnostics в Events Manager (EMQ не исследовалось [ПРОВЕРИТЬ]).
- Google: `validateOnly: true` до включения, затем ограниченная партия 5 событий, наблюдение в «Conversions -> Diagnostics» [ПРОВЕРИТЬ путь].
- Логи: что отправлено, ответ API (`requestId`, `fieldWarnings`), ошибки по строкам; всё через `redact` [КОД: расширить `PATTERNS` как в `01-code-audit.md` п.5].

### 5.4 Какие стадии CRM становятся событиями (по бизнесам)

| Бизнес | Этапы | Событие панели | Основание |
|---|---|---|---|
| Polar | заявка/сообщение/звонок | `lead` | `contacts` + touch |
| Polar | запись в Altegio создана | `booked` | вебхук `record` create + контакт |
| Polar | пришёл (attendance=1) | `attended` (+ `first_visit` если `is_first_visit`) | `bookings.status='attended'`, `amount` |
| Polar | абонемент/повтор | `repeat` (для LTV, в платформы не слать на старте) | `passes`, платежи |
| HomeStory | заявка | `lead` | форма/сообщение/звонок |
| HomeStory | замер назначен | `qualified` | задача/этап `hs_sewing:*` |
| HomeStory | КП отправлено | `quote_sent` (только в панель) | `quote` |
| HomeStory | заказ создан | `order` | `orders` |
| HomeStory | оплата/предоплата | `paid` (сумма, по платежу) | `payments` |
| HomeStory химчистка | заявка -> приём -> оплата | `lead`, `order`, `paid` | `orders.kind` = dry cleaning |

---

## 6. Модель атрибуции в панели

### 6.1 Слои данных и «кто прав»

| Слой | Что даёт | Откуда | Слабость |
|---|---|---|---|
| Платформа (Meta/Google) | `spend`, показы, клики, конверсии по своей модели и окнам | Insights / Ads API (синк из `02-meta-ads.md`, `03-google-ads.md`) | модельные и view-through конверсии, окна, задержки (Meta правит данные до 28 дней), согласия, дубль-учёт |
| CRM-факт | заявка, запись, визит, платёж, сумма | `contacts`, `deals`, `orders`, `payments`, `bookings`, банк | привязка к рекламе возможна не для всех (раздел 3, 2) |
| Тождество | какой клик привёл к человеку | `touchpoints` + `visitor_links` + `lead_attribution` | cookie/ITP/согласия, смена устройства |

**Правило:** деньги и CPA/ROAS по бизнесу считаем **по CRM-факту**; данные платформы показываем как справочные и для диагностики расхождений. Платформенный ROAS не суммируем с CRM-ROAS.

### 6.2 Правило привязки лида к кампании

Приоритет доказательств (поле `method`, `confidence`):

| # | method | confidence | Пример |
|---|---|---|---|
| 1 | `leadgen` / `ctwa_ad` / `ig_ctd_ad` (платформа сама отдала `ad_id`) | deterministic | Lead Ads, CTWA, CTD |
| 2 | `click_id` (`gclid` + разбор `click_view`/UTM) или `fbclid` + `utm_id/gp_c` | high | сайт + согласие |
| 3 | `utm` (кампания, без click-id) | medium | |
| 4 | `referrer` (платный/органический канал без кампании) | low | |
| 5 | `self_reported` («Откуда узнали?») | self | звонок |
| 6 | `inferred` (контактный граф: касание другого лида того же контакта) | low | |
| 7 | `unknown` | - | |

Правила:
- **Основная** модель для CPL/CPA/ROAS: *last paid touch* в окне lookback до `lead_at` (Polar 14, HomeStory 60 дней, [ОЦЕНКА], настраивается); одновременно показываем *first touch* как справочный разрез «что приводит новых людей».
- Лид относится к платформе/кампании/объявлению по ID; дальнейшие стадии наследуют атрибуцию лида (сделка/заказ/платёж -> `lead_attribution` по `contact_id` и дате).
- Если у контакта несколько лидов: каждый лид = своя строка; платёж относится к последнему лиду до платежа, если между ними не больше окна; иначе `repeat` без рекламы.
- **Новые клиенты:** CPA считаем по `is_first_visit` / первому платежу (повторные визиты не засчитываем как «покупку по рекламе»).
- Дедупликация лидов: один человек = один лид за 30 дней; спам/«не целевой»/дубль не считаются в CPL (поле причины в CRM).
- Окно Altegio-записей: запись относится к лиду, если создана в течение lookback после лида.

### 6.3 Окна и когнитивная честность

| Показатель | Как считать | Как показывать |
|---|---|---|
| CPL | `spend(кампания, период) / лидов, чей lead_at в периоде` | сначала по `lead_at`; в подписи: «лидов с привязкой X из Y» |
| CPA записи | `spend / записей (booked)` когорты по дате лида | пометка «когорта по дате лида» |
| CPA визита / оплаты | `spend / первых визитов (attended) или оплат`; когорта по дате лида | значок «зрелость когорты»: дата лида + типичный цикл (Polar 14 дн., HomeStory 60 дн. [ОЦЕНКА]) |
| ROAS (кэш) | `сумма платежей лидов когорты / spend когорты` | две колонки: «на сегодня» и «ожидаем» (не показывать «ожидаем» без метки оценки) |
| «Платёжный» вид | кэш за период / расход за период | вторая вкладка для сверки с бухгалтерией |

Незрелые когорты (лиды моложе цикла) отображаются серым «ещё не созрела», ИИ-ассистент не имеет права делать по ним выводы о CPA/ROAS (согласуется с правилами малых выборок в `02-meta-ads.md` п.7.2: 20-30 заявок/объявление для решений; при 10 EUR/день решения принимать по «стоимости до выбывания», не по заявкам).

Окна платформ: Meta Insights сейчас отдаёт `1d_click, 7d_click, 28d_click, 1d_ev, 1d_view` и значение по настройке рекламодателя; `7d_view`/`28d_view` убраны с 12.01.2026; `use_unified_attribution_setting` и `action_report_time` игнорируются с 10.06.2025 [O-02: developers.facebook.com/blog/post/2025/10/16/ads-insights-api-metric-availability-updates/]. Для сопоставления с CRM **хранить click-окна (`1d_click`, `7d_click`) отдельно от view**, чтобы показывать «Meta (только клики)» против CRM и объяснять разрыв. Google: разделять «по дате клика» и «по дате конверсии» (в отчётах Google Ads есть оба вида; точное имя сегмента `segments.conversion_date`/колонка «by conv. time» [ПРОВЕРИТЬ]).

### 6.4 Расхождения: как показывать честно

Для каждого бизнеса и платформы на странице «Расхождения»: три числа за период и разложение.

| Показатель | Meta/Google говорит | CRM подтверждает | Не привязано |
|---|---|---|---|
| Лиды | из Insights (`actions` по типу) | `lead_attribution` | лиды без платформы/кампании + доля |
| Записи/оплаты | из платформы (если отправляли) | CRM | |

Причины расхождения (текстовые «объяснения» в UI):
1. View-through и engaged-view (1d_view, 1d_ev) в Meta, которых нет в CRM.
2. Модельные конверсии без согласия (Meta и Google).
3. Платформа засчитала действия до очистки спама, CRM после дедупликации.
4. Клики на оффере без согласия: касание не сохранено (`consent_denied`).
5. Запись в Altegio без предыстории (нет контакта).
6. Звонки без номера под источник.
7. Окна: платформа 7 дней клика, CRM lookback другое.
8. Задержки (Meta дозревает до 28 дней; оффлайн-импорт Google с задержкой).
9. Часовой пояс кабинета и валюта.
10. Смена устройства/браузера (встроенный браузер Instagram).

Правила визуализации:
- **CRM-ROAS и CRM-CPA крупно; платформенные серым, подпись «по данным платформы (модель)».**
- Доля «не привязано» показывается всегда; цвет: до 20% зелёный, 20-40% жёлтый, >40% красный [ОЦЕНКА, калибровать после месяца данных].
- Опция «Оценка с распределением непривязанных» выключена по умолчанию; при включении все числа помечаются «оценка» и считаются пропорционально доле привязанных (без «выдуманной точности»).
- ИИ-ассистент: получает именно эти агрегаты, пороги достаточности (см. `02-meta-ads.md` п.7) и **запрещено** отвечать «ROAS = X», если когорта незрелая или доля непривязанного > 40%.

### 6.5 Сверка расхода

| Проверка | Что сравниваем | Допуск | Действие |
|---|---|---|---|
| R1 | сумма `ads_ad_daily.spend_cents` по ad-уровню vs `Insights level=account` за день | 0.5% | расхождение = пропущенные/удалённые объявления, перезагрузить день |
| R2 | сумма суток vs месяц из Ads Manager/Google Ads (CSV из `parseAdsCsv`) | 1% | ручная сверка раз в месяц |
| R3 | расход платформы vs списания в банке/по карте (модуль `src/lib/bank`) и счета | зависит от порога списания и НДС | отчёт «выставлено/списано/расход». НДС и валюта кабинета: **ПРОВЕРИТЬ с бухгалтером** (включён ли налог в `spend`) |
| R4 | часовой пояс и валюта | - | хранить `account_timezone`, `currency`; переводить в Europe/Riga при отображении |
| R5 | «дозревание»: пересинк последних 28 дней (Meta) / 30 дней (Google) | - | еженочный пересчёт (в `02-meta-ads.md` п.2.3 рекомендовано то же) |
| R6 | кампании без бизнеса | 0 | алерт: расход без `business` не попадает в CPL/ROAS (см. `adScope`) |

---

## 7. Таблицы и события в БД панели, фоновые задачи

Миграция: новый номер после существующих `0000-0015` [КОД]; `01-code-audit.md` резервирует `0016_*` под пул материалов, поэтому номер уточнить при реализации. Только `CREATE/ADD`, в стиле остального кода (Drizzle, `business` enum, `ts()` helper).

### 7.1 Таблицы

| Таблица | Назначение | Ключевые поля / индексы |
|---|---|---|
| `tracking_sites` | сайты и точки входа | `id`, `business`, `kind` (`site`,`altegio`,`panel_public`), `domain`, `site_key` (публичный), `allowed_origins jsonb`, `gtm_container_id`, `cmp_vendor`, `active` |
| `touchpoints` | касания (append-only) | `id uuid`, `business`, `site_id`, `visitor_id`, `occurred_at`, `kind` (`web`,`booking_click`,`phone_click`,`wa_click`,`ctwa`,`ig_dm`,`meta_lead`,`call`,`manual`), `landing_path` (без query PII), `referrer_host`, `utm_source/medium/campaign/content/term`, `utm_id`, `platform` (`meta`,`google`,`organic`,`direct`,`other`), `campaign_id`, `adset_id`, `ad_id`, `click_ids jsonb` (`gclid`,`gbraid`,`wbraid`,`fbclid`,`fbc`,`fbp`,`ctwa_clid`,`leadgen_id`), `naming_ok`, `consent_snapshot jsonb` (`ad_storage`,`analytics_storage`,`ad_user_data`,`ad_personalization`, `cmp_version`, `at`), `ip_enc` (шифрованный, **TTL <= 7 дней**, только для CAPI), `ua_hash`, индексы по `(visitor_id, occurred_at)`, `(business, occurred_at)`, `(click_ids->>'gclid')` |
| `visitor_links` | склейка посетителя и контакта | `visitor_id`, `contact_id`, `linked_at`, `via` (`form`,`wa_ref`,`tg_start`,`email_hidden`), уникально `(visitor_id, contact_id)` |
| `lead_attribution` | итог атрибуции лида (одна строка на лид) | `id`, `business`, `contact_id`, `deal_id?`, `order_id?`, `booking_id?`, `lead_kind` (`form`,`wa`,`ig_dm`,`tg`,`call`,`altegio`,`meta_lead`,`manual`), `lead_event_id uuid` (для `event_id`), `lead_at`, `first_touch_id`, `last_touch_id` (last paid), `platform`, `campaign_id`, `adset_id`, `ad_id`, `method`, `confidence`, `lookback_days`, `unattributed_reason`, `self_reported_source`, `model_version`, `spam` bool, `created_at/updated_at` |
| `conversion_events` | исходящий журнал событий (outbox) | `id`, `business`, `contact_id`, `lead_attribution_id`, `kind` (`lead`,`qualified`,`booked`,`attended`,`order`,`paid`,...), `source_ref` (`payment:<id>`,`booking:<id>`,`deal:<id>`), `occurred_at`, `value_cents`, `currency`, `event_id` (стабильный хэш `kind+source_ref`), уникально `(kind, source_ref)` |
| `conversion_deliveries` | доставка по назначению | `id`, `event_id`, `destination` (`meta_capi`,`meta_capi_msg`,`google_dm`), `request_key`, `status` (`queued`,`sending`,`sent`,`rejected`,`skipped_consent`,`expired`,`unknown`,`blocked_sensitive`), `attempts`, `request_id`, `response jsonb` (redacted), `error`, `sent_at`, `validate_only` |
| `conversion_destinations` | куда и какие действия | `business`, `platform`, `account_id`/`dataset_id`, `kind -> external_action_id`, `login_account_id`, `status`, `connection_id` (шифрованное соединение по образцу `social_connections`) |
| `ads_ad_daily_actions` | платформенные конверсии по разрезам | `ad_id`, `date`, `action_type`, `window` (`1d_click`,`7d_click`,`28d_click`,`1d_view`,`1d_ev`,`default`), `count`, `value_cents`, уникально по всем полям (разрезы Insights `actions`) |
| `ads_spend_recon` | сверка расхода | `date`, `business`, `platform`, `account_id`, `ad_level_cents`, `account_level_cents`, `csv_cents?`, `bank_cents?`, `diff`, `status`, `note` |
| `call_events` | звонки | `id`, `business`, `started_at`, `duration_sec`, `caller_hash`, `number_label` (`source`), `touch_id?`, `contact_id?`, `source_manual`, `recording` (всегда `none` по умолчанию) |
| `consent_records` (существующая) | | добавить цель `ads_measurement` и источник `web_banner`; контактные согласия остаются в ней |

Хранение данных: `touchpoints` без PII (нет телефона/email); срок хранения сырых касаний 13 месяцев (`lead_attribution` хранится столько же, сколько CRM), `ip_enc` удаляется в течение 7 дней; при стирании контакта (`src/lib/data/erasure.ts`) удаляются `visitor_links`, `lead_attribution`, связанные `conversion_*` и `touchpoints` по `visitor_id` [КОД: добавить в erasure].

### 7.2 События домена (в `emit`, только при наличии потребителя, правило D-03 [КОД])

`touch.recorded`, `lead.created`, `lead.attributed`, `booking.created` (из Altegio), `booking.attended`, `deal.stage_changed`, `payment.recorded`, `consent.changed`, `conversion.expired`. Потребители: движок атрибуции, постановщик конверсий, отчёты.

### 7.3 Фоновые задачи (pg-boss, расписание в `src/worker/index.ts`)

| Задача | Триггер / расписание | Что делает |
|---|---|---|
| `tracking.resolve_lead` | событие `lead.created` | ищет touches по `visitor_id`/`contact_id`/referral, строит `lead_attribution`; идемпотентно |
| `tracking.link_altegio` | после `syncAltegio` | привязывает записи к лидам по контакту и окну |
| `meta.lead.enrich` | вебхук `leadgen` | дозапрашивает `ad_id/adset_id/campaign_id/form_id` |
| `conv.enqueue` | события `booking.*`, `deal.stage_changed`, `payment.recorded` | пишет `conversion_events` + `conversion_deliveries(status=queued)`, проверка согласия |
| `conv.deliver.meta` | каждые 5 минут | пачки до 1 000, защитные проверки (`event_time` <= 7 дней, иначе `expired`), `request_key`, статус `unknown` без автоповтора после сетевой неопределённости (шаблон `publication_deliveries` [КОД]) |
| `conv.deliver.google` | раз в 1-3 часа (и ночью повтор для «клик не обработан» через 6-12 ч) | пачки до 2 000, `validateOnly` в режиме обкатки, ответ `requestId/fieldWarnings` в журнал |
| `ads.sync.insights` | как в `02-meta-ads.md` п.2.3 (раз в 1-3 ч в рабочее время + ночной пересчёт 28 дней) | наполняет `ads_ad_daily`, `ads_ad_daily_actions` |
| `ads.sync.google` | аналогично | то же для Google |
| `ads.recon.daily` | ночью | R1-R6 |
| `altegio.reconcile.deep` | раз в неделю | 90-дневная сверка записей |
| `tracking.prune` | ночью | удаляет `ip_enc` старше 7 дней, сырые touches старше 13 мес. |
| `tracking.health` | раз в сутки | метрики качества: % лидов с touch, % без привязки, доля `consent_denied`, доля Safari, отклонённые доставки; алерт владельцу (Telegram через `alertFailure`) |

Рекомендации по безопасности (повтор из `01-code-audit.md` п.5): токены Meta/Google только через шифрованные соединения, ошибки внешних API через `redact`, лимиты `hitRate` на `/api/t/*`, CORS по `tracking_sites`, step-up на выдачу прав и конверсионные действия, пауза «все исходящие конверсии» (аварийная кнопка) по образцу `isOutboundPaused`.

---

## 8. Чек-лист внедрения и что нужно от владельца

### 8.1 Порядок работ [ОЦЕНКА по срокам]

| Фаза | Срок | Содержание | Результат |
|---|---|---|---|
| P0 | неделя 1 | UTM-стандарт и словарь; именование кампаний; обязательное поле «Откуда узнали» в CRM; расширенный `handleLead` (ad_id/adset/campaign/form); сохранение `referral`/`ctwa_clid`/`ad_id` в WhatsApp/IG вебхуках; таблицы `touchpoints`, `lead_attribution`; захват источника на `/book`; тест Altegio (3.3) | детерминированная атрибуция для Lead Ads/CTWA/CTD/`/book`; ручной источник для звонков |
| P1 | недели 2-3 | CMP + Consent Mode v2 + GTM на обоих сайтах; «GP Track»; `/api/t/intent`/`lead`; скрытые поля в формах; WhatsApp `ref`-код, Telegram deep link; вебхук Altegio (Bearer, `from_url`); связка записей по контакту; Meta Pixel, Google tag | атрибуция сайта -> заявка -> запись |
| P2 | недели 3-5 | `conversion_events/deliveries`, CAPI (`Lead`, `LeadSubmitted`, `Purchase`), Data Manager (`booked`, `attended`, `paid`, ECL), согласия `ads_measurement`, `validateOnly`/Test Events, затем боевой режим | возврат конверсий |
| P3 | недели 5-8 | сверка расхода, страница расхождений, `ads_ad_daily_actions`, call tracking (статические номера), sGTM по условию, health-алерты | честная отчётность CPL/CPA/ROAS |

### 8.2 Чек-лист по сайтам

| Пункт | Polar | HomeStory |
|---|---|---|
| Выяснить CMS и права на `<head>`/формы | да | да |
| GTM контейнер создан (аккаунт на владельца) | да | да |
| CMP на LV/RU/EN, Consent Mode v2 по умолчанию denied | да (сайт EN/LV; добавить RU?) | да (сайт RU; LV основной по закону о госязыке [O-07]) |
| Политика конфиденциальности и cookie-политика обновлены (перечислены Meta, Google, Altegio, обработчики) | да | да |
| GA4 (необязательно): события просмотров/форм | ПРОВЕРИТЬ нужность | ПРОВЕРИТЬ |
| Meta Pixel + Google tag (consent-gated) | да | да |
| «GP Track», скрытые поля формы, `event_id` | да | да |
| Кнопки WhatsApp/Telegram/`tel:` с событиями | да | да |
| Ссылка на Altegio: тест `from_url`, `add_fb`/`add_ga` | да | нет |
| Страницы благодарности (`/thanks`) на домене сайта (для событий и тестов) | да | да |
| Тест: 10 тестовых лидов по каналам (Meta, Google, органика, WhatsApp, звонок), сверка в панели и в Events Manager/Test Events | да | да |

### 8.3 Что нужно от владельца

| Что | Зачем |
|---|---|
| Админ-доступ (или права редактора) к CMS и хостингу обоих сайтов; домены и DNS (если sGTM/суб-домен) | вставка GTM, скрытых полей, CMP |
| Аккаунт Google Tag Manager (создать на владельца, дать права «Publish» инженеру) | контейнеры |
| Google Ads: customer ID, роль для service account/пользователя, **auto-tagging включён**, созданные конверсионные действия (`Lead` WEBPAGE, `Booking/Attended/Paid` UPLOAD_CLICKS), принятие условий ECL | Data Manager API |
| Meta Business: доступ Admin; dataset (pixel) на каждый бизнес; Page и Instagram связаны; доступ к WhatsApp Business Platform (номера Cloud API); токен CAPI для dataset (создаётся в Events Manager) [ПРОВЕРИТЬ шаги] | CAPI, вебхуки, Lead Ads |
| Altegio: админ-вход; включить вебхуки (Настройки -> Системные -> Для разработчиков); partner/user токены для API (уже в env [КОД]); в блоке «Аналитика» ссылки/формы указать Pixel/GA; создать в записи поля `utm_*` (если вариант E) | синхронизация и аналитика виджета |
| Решения владельца (список): (1) Basic vs Advanced Consent Mode; (2) выбор CMP и бюджет; (3) статические номера под источник и их оператор; (4) записывать ли клиентов из панели в Altegio через API (вариант E) | |
| Юридика: DPO/юрист проверяют тексты баннера, согласий формы, политик; DPA с поставщиками (call tracking, CMP, хостинг sGTM) | раздел 4.4 |
| Время сотрудников: админ вносит источник звонков, задаёт вопрос «Откуда вы о нас узнали?» | иначе доля `unknown` > 40% |

Вопросы в поддержку Altegio (на их live-chat, как рекомендует их документация [O]): (1) возможна ли передача UTM/URL в запись (поле `from_url`, `custom_fields`, `source`); (2) поддерживает ли виджет сквозную кросс-доменную идентификацию при встраивании на сайт (iframe/скрипт); (3) есть ли консент-интеграция (отложенная загрузка пикселя/GA до согласия); (4) значения `status` в вебхуке `record` и порядок; (5) доступны ли вебхуки на нашем тарифе; (6) работает ли Client ID transfer с GA4; (7) есть ли редирект на «страницу благодарности» после записи.

---

## 9. Что я не смог проверить (сводка для следующего шага)

- Страницы WebKit о ITP не открылись (запрос доступа не был подтверждён): выводы про 7 дней/24 часа - [3P].
- Официальная страница Google про различие Basic/Advanced Consent Mode, порог моделирования для малого трафика, настройка ECL в аккаунте, страница `call reporting` без forwarding number.
- Конверсионные поля Data Manager для корректировок (adjustments) и срок возраста события в Data Manager (взяты из справки по оффлайн-импорту).
- Meta: страница Conversion Leads (payload `lead_event_source`), допустимые стандартные события для оффлайн (`Schedule`), страница ig.me-ссылок для `ref`, Meta URL Parameters макросы.
- Altegio: полный список полей записи (59 свойств) и `status` вебхука.

---

## 10. Неясно (вопросы для уточнения)

1. На чём построены `polar-recovery-club.com` и `homestory-riga.com` (CMS, где живут формы, куда они шлют заявки), можно ли править `<head>` и формы. Как сегодня заявки с сайтов попадают в CRM (email -> `handleEmail`, напрямую, вручную).
2. Публичный домен панели (где живёт `/book` и куда пойдёт `/api/t/*`) и допустим ли отдельный поддомен трекинга на домене каждого сайта.
3. Как Polar встраивает Altegio: прямая ссылка на `prc.altegio.me`, iframe или скрипт виджета.
4. Передаёт ли Altegio в `from_url` URL страницы с query; существует ли поле `source/online` в записи.
5. Тариф Altegio и доступность вебхуков; значения `status` в событии `record`.
6. WhatsApp: используется ли Cloud API (в панели `WHATSAPP_TOKEN` и `WHATSAPP_PHONE_ID_*` есть) на тех же номерах, что и Click-to-WhatsApp реклама; нужен ли режим сосуществования с приложением WhatsApp Business [ПРОВЕРИТЬ].
7. Instagram Direct: сколько обращений приходит из рекламы CTD и сколько из органики; для органики `ref` не подтверждён.
8. Есть ли GA4 и Meta Pixel сейчас на сайтах и в Altegio; какие у них ID; есть ли действующий CMP.
9. Кому принадлежат кабинеты Meta/Google (один или два портфеля), нужен ли Business Verification для Pixel/CAPI [`02-meta-ads.md` п.8].
10. Нужен ли Data Manager API доступ по заявке (allowlist) и статус релиза (GA/beta).
11. Объём: сколько лидов в месяц сейчас по каждому бизнесу (определяет, есть ли смысл в стадийных событиях и в sGTM).
12. Юридически: позиция DVI по cookie-less агрегированной аналитике; допустимость чтения UTM из URL на форме без записи на устройство; требования к записи звонков; основание для отправки хэшей в Meta/Google и необходимость отдельного чекбокса помимо баннера.
13. НДС в Meta/Google `spend` и порядок выставления счетов/списаний (для R3).
14. Поддерживает ли Altegio редирект на страницу благодарности после записи.
15. Нужен ли отдельный набор показателей для SMM (метрики креатива без денег; `01-code-audit.md` п.6.20).

---

## 11. Ссылки

Официальные:
- Meta CAPI: server event parameters https://developers.facebook.com/docs/marketing-api/conversions-api/parameters/server-event ; дедупликация https://developers.facebook.com/docs/marketing-api/conversions-api/deduplicate-pixel-and-server-events ; fbp/fbc https://developers.facebook.com/docs/marketing-api/conversions-api/parameters/fbp-and-fbc ; customer info parameters https://developers.facebook.com/docs/marketing-api/conversions-api/parameters/customer-information-parameters ; использование API https://developers.facebook.com/docs/marketing-api/conversions-api/using-the-api ; business messaging https://developers.facebook.com/docs/marketing-api/conversions-api/business-messaging ; offline events https://developers.facebook.com/docs/marketing-api/conversions-api/offline-events ; conversion leads https://developers.facebook.com/documentation/ads-commerce/conversions-api/conversion-leads-integration
- WhatsApp `referral` (ctwa_clid) https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/text
- Instagram messaging webhooks (referral, ad_id) https://developers.facebook.com/documentation/business-messaging/instagram-messaging/webhooks
- Meta Insights: убраны 7d_view/28d_view https://developers.facebook.com/blog/post/2025/10/16/ads-insights-api-metric-availability-updates/
- Google Data Manager API: обзор https://developers.google.com/data-manager/api ; events.ingest https://developers.google.com/data-manager/api/reference/rest/v1/events/ingest ; Google Ads online events https://developers.google.com/data-manager/api/devguides/events/google-ads/online/send-events ; Google Ads offline events https://developers.google.com/data-manager/api/devguides/events/google-ads/offline/send-events ; доступ https://developers.google.com/data-manager/api/get-started/set-up-access
- Google Ads: оффлайн-импорт FAQ (90 дней, 63 дня, 55 дней) https://support.google.com/google-ads/answer/10029210 ; forwarding number https://support.google.com/google-ads/answer/2382961 ; EEA consent mode https://support.google.com/google-ads/answer/13695607
- Consent mode: https://developers.google.com/tag-platform/security/guides/consent ; GTM consent settings https://support.google.com/tagmanager/answer/10718549
- Altegio: вебхуки https://developer.alteg.io/en/developers/openapi/webhooks ; настройка вебхуков https://alteg.io/en/support/knowledge-base/4870052386973/ ; запись (get appointment) https://developer.alteg.io/en/b2b-v1/openapi/appointments/get_appointment ; создание онлайн-записи https://developer.alteg.io/en/public/openapi/online-booking/create_online_booking ; аналитика виджета https://alteg.io/en/support/knowledge-base/4905099766557-online-booking-analytics/ ; события аналитики https://alteg.io/en/support/knowledge-base/4903410465437-description-of-events-for-analytics/ ; Meta Pixel в виджете https://alteg.io/en/support/knowledge-base/facebook-pixel-and-altegio-online-booking/ ; Client ID https://alteg.io/en/support/knowledge-base/4903416722205-how-to-set-up-client-id-transfer
- Латвия: Informācijas sabiedrības pakalpojumu likums https://m.likumi.lv/ta/id/96619 ; DVI материалы https://www.dvi.gov.lv/lv/media/3117/download [O-07]

Сторонние [3P]:
- DVI и cookie (свод) https://www.secureprivacy.ai/blog/latvia-dpa-dvi-cookie-guidelines
- ITP: https://usehardal.com/safari-itp-guide ; https://stape.io/blog/safari-itp-update-limits-cookies-to-7-days-for-responses-from-3rd-party-ips
- Call tracking и GDPR: https://www.matelso.com/en/blog/gdpr-compliant-call-tracking-a-4-step-plan/
- Стоимость sGTM: https://analyzify.com/hub/google-cloud-run-vs-stape-pricing
- Meta CAPI для WhatsApp (вендорский разбор): https://stape.io/news/whatsapp-conversion-api
