# 03. Google Ads и Google Ads API — ресерч для кабинета в панели

Дата ресерча: 2026-11-17/18. Объект: два малых бизнеса в Риге (Polar Recovery Club, HomeStory Riga), один владелец, 1–2 рекламных аккаунта.
Метки достоверности: **[В]** — прочитано на официальной странице в этом ресерче; **[П]** — по памяти/косвенным источникам, страницу не удалось открыть (developers.google.com часть страниц отдавал ошибку) — проверять; **[Н]** — неофициальный источник (блог/форум), только как ориентир.

## 0. Главное за 30 секунд

1. **Developer token больше не существует** (sunset 9 сентября 2026). Уровень доступа теперь привязан к **Google Cloud проекту**, MCC не обязателен. Это меняет весь план «получить токен» из старых инструкций. [В]
2. Самый короткий путь: Cloud-проект → включить Google Ads API (Test) → заявка **Explorer** (в основном автоматически, 2 880 операций/день на прод-аккаунт) → при нехватке — **Basic** (15 000/день, нужна brand verification, ревью «в течение минут»). Standard нам не нужен. [В]
3. **Auction Insights через API недоступен** (только закрытый allowlist; программа закрыта; последнее подтверждение Google — ноябрь 2025). Обходы: ручной/запланированный CSV-экспорт из UI, Report Editor, скрейпинг (хрупко). Scripts тоже не умеют. [В для статуса, Н для обходов]
4. **Офлайн-конверсии (UploadClickConversions)** с 15 июня 2026 заблокированы для новых интеграций → новые проекты должны использовать **Data Manager API**. [В]
5. **Данных о IP кликов в API нет** (click_view — gclid, не IP) [П]; `metrics.invalid_clicks` есть, но это уже отфильтрованные (не оплаченные) клики. Детектор скликивания надо строить по собственным логам сайта + GCLID; IP-исключения — лимит **500 на кампанию**, для PMax на уровне кампании не работают, только на уровне аккаунта. [В]
6. Для OAuth: если consent screen в статусе **Testing** — refresh token живёт **7 дней** (для external-приложения). Нужно либо публиковать в Production (для scope `adwords` — sensitive, Google потребует verification для >100 пользователей, для одного владельца допустим unverified-режим с предупреждением) [П], либо использовать **service account** (нет 7-дневного лимита). [В для 7 дней]

---

## 1. Доступ

### 1.1. Уровни доступа (актуально на конец 2026)

| Уровень | Какие аккаунты | Лимит операций/день | Требования | Срок | Источник |
|---|---|---|---|---|---|
| Test | только тестовые | 15 000 | включить API в Cloud-проекте | сразу | [access-levels](https://developers.google.com/google-ads/api/docs/api-policy/access-levels) [В] |
| **Explorer** (введён 6 фев 2026) | тестовые + **боевые** | **2 880** на боевых, 15 000 на тестовых | заявка на странице «Google Ads API Overview» в Cloud Console; чаще всего автоматически | «usually automated» | [dev-token / first call](https://developers.google.com/google-ads/api/docs/first-call/dev-token) [В]; дата введения [Н: ppc.land](https://ppc.land/google-drops-developer-tokens-from-ads-api-access-decisions/) |
| **Basic** | тестовые + боевые | 15 000 для обоих | **brand verification** проекта обязательна для новых заявок | автоматически, «в течение минут» после верификации и отправки | [dev-token](https://developers.google.com/google-ads/api/docs/first-call/dev-token), [блог 10.09.2026](https://developers.google.com/ads/blog/posts/2026/09/new-onboarding-experience-for-google-ads-api) [В] |
| Standard | тестовые + боевые | без лимита (остаются rate limits сервисов) | ручной аудит Compliance, permissible use | ~10 рабочих дней | [access-levels](https://developers.google.com/google-ads/api/docs/api-policy/access-levels) [В] |

Ключевые изменения (всё [В], [блог 10.09.2026](https://developers.google.com/ads/blog/posts/2026/09/new-onboarding-experience-for-google-ads-api), [deprecations](https://developers.google.com/google-ads/api/docs/deprecations)):
- 9.09.2026 developer tokens «deprecated and sunset»; заголовок `developer-token` необязателен и игнорируется; в одной из будущих major-версий токен начнут отклонять (дата не названа) — обновить клиентские библиотеки, перестать зависеть от токена.
- Уровни доступа перенесены на Cloud-проекты автоматически по недавней активности. Нужно сверить уровень проекта в Overview с прежним токеном.
- **Manager account (MCC) больше не обязателен**; нужен только если управлять несколькими аккаунтами через одну связку. API Center в MCC остаётся лишь для просмотра старых данных; заявки оттуда не обрабатываются.
- Все висевшие заявки Basic из API Center закрыты — надо подавать заново.
- В v25+ вызов боевого аккаунта проектом с Test-доступом даёт `CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION` (в старых версиях `ACTION_NOT_PERMITTED`).
- Известная проблема: проекты на **Free Trial** или с отключённым биллингом могли получить отказ на Basic/Explorer — подключить платный биллинг или другой проект.
- Нужны права на Cloud-проекте: Owner/Editor/Quota Administrator/Service Usage Admin.

### 1.2. Как считаются «операции» (важно для расчёта нагрузки)

Источник: [quotas](https://developers.google.com/google-ads/api/docs/best-practices/quotas) [В].
- Каждый `Search`/`SearchStream` запрос = 1 операция (SearchStream = 1 независимо от числа батчей). Страницы с валидным page token не считаются.
- Каждая отдельная mutate-операция = 1. Запросы с ошибкой (GoogleAdsFailure) тоже считаются.
- Лимиты: до 10 000 операций в одном mutate; ответ gRPC до 64 МБ; `IN` в GAQL до 20 000 элементов.
- Keyword Planning (`GenerateKeywordIdeas`, `GenerateKeywordHistoricalMetrics`, `GenerateKeywordForecastMetrics`): 1 запрос/сек на CID, `GenerateAdGroupThemes` 2/сек; для KeywordPlanIdeaService правила строже, чем для других сервисов (в т.ч. при Basic/Standard) — [keyword-planning overview](https://developers.google.com/google-ads/api/docs/keyword-planning/overview) [В].
- Бюджеты на уровне account budget: ≥12 часов между изменениями (относится к биллинговым account budgets, не к campaign budget) [В].

**Вывод для панели (расчёт):** Explorer = 2 880 ops/день ≈ 2 запроса в минуту. Для 2 аккаунтов: ~15 SearchStream-запросов на синхронизацию (campaign, ad_group, keyword_view, search_term_view, geo/device/hour сегменты, change_event, recommendation) × 4 раза в день = 60/день на аккаунт, плюс алерты каждые 30–60 мин (1–3 лёгких запроса) = ещё ~100–150/день. Хватает с большим запасом; но при проверке «каждые 5 минут» на 2 аккаунта × 5 запросов = 2 880 — упрёмся. Правило: кэшировать в своей БД, дёргать API по расписанию, не по каждому открытию страницы. Если Explorer не хватит — Basic (15 000), он автоматический.

### 1.3. OAuth 2.0

| Вопрос | Ответ | Источник |
|---|---|---|
| Scope | `https://www.googleapis.com/auth/adwords` | [П], подтверждён косвенно: Data Manager doc говорит «add `adwords` for the Google Ads API» ([set-up-access](https://developers.google.com/data-manager/api/get-started/set-up-access)) [В] |
| Где живёт доступ | Cloud-проект, которому принадлежит OAuth client (user flow) или service account | [dev-token](https://developers.google.com/google-ads/api/docs/first-call/dev-token) [В] |
| Рекомендация Google | для аккаунтов, к которым у вас уже есть доступ — **service account** (или single-user flow, если org policy запрещает SA) | [oauth overview](https://developers.google.com/google-ads/api/docs/oauth/overview) [В] |
| 7-дневный refresh token | external consent screen в статусе **Testing** → refresh token истекает через 7 дней (кроме scope email/profile/openid). Также: отзыв, 6 месяцев неактивности, лимит 100 токенов на клиент, политика админа | [Google OAuth2 doc, expiration](https://developers.google.com/identity/protocols/oauth2#expiration) [В] |
| Verification для adwords | `adwords` — чувствительный scope; для публикации приложения в Production для внешних пользователей Google требует verification. Для личного приложения одного владельца (1–2 пользователя) допустимо «In production, unverified» с предупреждением и лимитом 100 пользователей | [П] — **проверить в Google Auth Platform → Verification Center** |
| Data Manager API | отдельный scope `https://www.googleapis.com/auth/datamanager`; приложениям с user-credentials «eventually need verification», service accounts — нет | [set-up-access](https://developers.google.com/data-manager/api/get-started/set-up-access) [В] |

**Самый короткий законный путь для владельца с 1–2 аккаунтами:**
1. Владелец (или мы по его доступу) создаёт Cloud-проект с **платным биллингом** (не Free Trial).
2. Включить Google Ads API → автоматически Test-доступ.
3. Подать **Explorer** в «Google Ads API Overview» (минуты/часы). Если нужен запас — Basic после brand verification.
4. Авторизация: **service account**, JSON-ключ; добавить email сервис-аккаунта пользователем в Google Ads аккаунт (роль «Стандартный» для управления/«Только чтение» для чтения) — [П, точный механизм «service account как пользователь Google Ads» проверить на живом аккаунте]. Если организация/политика не даёт — user OAuth, consent screen в Production (не Testing), чтобы не терять токен каждые 7 дней.
5. Если один владелец имеет 2 разных клиента/аккаунта (Polar и HomeStory): либо оба аккаунта отдельно привязаны к одному сервис-аккаунту, либо создать MCC (бесплатно) и связать оба — удобно для единого `login-customer-id`.
6. Ограничение permissible use (Standard-only) нас не касается; всё равно соблюдать политику: не ретранслировать данные третьим лицам, не делать «black-box» для чужих клиентов.

### 1.4. Альтернативы, если Explorer/Basic не дадут

| Вариант | Что умеет | Ограничения | Источник |
|---|---|---|---|
| **Google Ads Scripts** (в аккаунте, JS) | GAQL-отчёты (`AdsApp.search`), запись в Google Sheets, мутации (пауза, бюджет, минус-слова), запуск по расписанию (до ежечасно), без developer token/OAuth | скрипт отменяется после **30 мин**; итераторы по умолчанию до 50 000; логи 100 КБ; макс. **250** авторизованных скриптов на аккаунт; **Auction Insights не поддерживается**; пределы могут меняться без предупреждения | [limits](https://developers.google.com/google-ads/scripts/docs/limits?authuser=0) [В]; Auction Insights: [Н: nilsrooijmans.com](https://nilsrooijmans.com/daily/are-you-tired-of-downloading-auction-insights-data) |
| Скрипт → Google Sheets / webhook в панель | скрипт сам пушит JSON в панель через `UrlFetchApp` (если не заблокировано) | панель только принимает данные; запись обратно — через опрос панели из скрипта (pull «очереди команд») [П] | — |
| **BigQuery Data Transfer Service for Google Ads** | регулярная выгрузка в BigQuery, standard set отчётов + custom GAQL; refresh window 1–30 дней (по умолчанию 7); до 8 000 CID на MCC; коннектор на Google Ads API v26 | только чтение; нужен проект BQ и BigQuery Admin; сервис-аккаунт рекомендуется; про developer token на странице в видимой части не сказано — **проверить** | [BQ transfer](https://docs.cloud.google.com/bigquery/docs/google-ads-transfer) [В частично] |
| Ручные выгрузки CSV из UI / Report Editor / scheduled reports на email | всё, включая Auction Insights | ручное, но можно автоматизировать парсингом писем | support.google.com/google-ads (раздел отчётов) [П] |
| Looker Studio коннектор | дашборды | Auction Insights поля удалены из коннектора (новые источники — сразу, существующие — с 23 сентября, год в статье не указан) | [Н: Search Engine Land](https://searchengineland.com/google-removes-auction-insights-looker-studio-446073) |

---

## 2. Отчёты (GAQL)

Версия API: **v26 (major, 14.10.2026)**, текущий минор **v26.2 (11.11.2026)**; v23 вышла 28.01.2026 ([release notes](https://developers.google.com/google-ads/api/docs/release-notes)) [В]. Рекомендация: закладывать клиент на v26.x, не хардкодить версию; проверять sunset-график предыдущих версий в [deprecations/sunset](https://developers.google.com/google-ads/api/docs/deprecations) (в видимой части страницы дат sunset версий нет — [П]).

Хранение данных: с 1.06.2026 детализированные (по дням/часам/неделям) данные хранятся **37 месяцев**, месячные/квартальные/годовые — 11 лет ([deprecations](https://developers.google.com/google-ads/api/docs/deprecations)) [В].

### 2.1. Ресурсы для кабинета

| Задача | Ресурс GAQL | Заметки | Достоверность |
|---|---|---|---|
| Кампании | `campaign` | метрики + сегменты date/device/hour/day_of_week | [П] общий |
| Группы | `ad_group` | не возвращает данные PMax ([PMax reporting](https://developers.google.com/google-ads/api/docs/performance-max/reporting)) | [В] |
| Объявления | `ad_group_ad` | для PMax данных нет | [В] |
| Ключевые слова | `keyword_view` / `ad_group_criterion` (type=KEYWORD) | статус, ставки, quality_info | [П] |
| Поисковые запросы Search | `search_term_view` | на уровне ad group; **не включает PMax** | [В] ([PMax criterion reporting](https://developers.google.com/google-ads/api/performance-max/campaign-criterion-reporting)) |
| Поисковые запросы Search+PMax | `campaign_search_term_view` | на уровне кампании; сегменты по ключу (`keyword.info.text`) **отфильтровывают PMax**; метрики ~40 (clicks, impressions, cost_micros, ctr, average_cpc, conversions, conversions_value, top/abs-top…) | [В] ([поля v24](https://developers.google.com/google-ads/api/fields/v24/campaign_search_term_view)) |
| Категории запросов PMax | `customer_search_term_insight` (сначала), затем `campaign_search_term_insight` | перерасход `campaign_*` ведёт к `RESOURCE_EXHAUSTED` | [В] |
| Asset group PMax | `asset_group`, `asset_group_asset`, `asset_group_top_combination_view` | ad strength, performance по каналам | [В] |
| История изменений | `change_event` | только последние **30 дней**, обязателен фильтр даты и `LIMIT` ≤ **10 000**; задержка до 3 мин; пользователь виден не всегда; изменения Google Ads Editor только через `change_status` | [В] ([change-event](https://developers.google.com/google-ads/api/docs/change-event)) |
| Рекомендации | `recommendation` + `RecommendationService` (apply/dismiss) | страница не открылась, структуру знаю по памяти | [П] |
| Quality Score | `ad_group_criterion.quality_info.quality_score`, `creative_quality_score`, `post_click_quality_score`, `search_predicted_ctr` | значение 1–10 и три компонента (ниже/среднее/выше среднего); у ключей без достаточных показов поля пустые; метрики историч. QS в `metrics.historical_*` | [П] — страница quality-score не открылась, **проверить на живом аккаунте** |

### 2.2. Метрики

| Метрика | Поле | Достоверность |
|---|---|---|
| Показы, клики, стоимость | `metrics.impressions`, `clicks`, `cost_micros` (÷1 000 000) | [П]/[В через список полей campaign_search_term_view] |
| CTR, средний CPC | `metrics.ctr`, `average_cpc` | [В] |
| Конверсии и ценность | `metrics.conversions`, `conversions_value`, `all_conversions`, `cost_per_conversion` | [В] |
| Доля показов | `search_impression_share`, `search_budget_lost_impression_share`, `search_rank_lost_impression_share`, `search_top_impression_share`, `search_absolute_top_impression_share` | [П] имена; поля на странице metrics не удалось прочитать (страница >1 МБ) |
| Top / Abs-top доля показов (не IS) | `metrics.top_impression_percentage`, `absolute_top_impression_percentage` | [В] |
| Invalid clicks | `metrics.invalid_clicks`, `metrics.invalid_click_rate` | есть в API [В косвенно — Google API team обсуждает совместимость с сегментами, [тред](https://groups.google.com/g/adwords-api/c/zUeS51d3HrQ)]; **несовместимы с `segments.device`**; запрос на изменение «subject for review» без сроков (тред помечен deprecated) |

### 2.3. Сегменты и лимиты на сочетания

- Доступны: `segments.device`, `segments.date`, `segments.day_of_week`, `segments.hour`, geo (`geographic_view`, `user_location_view`, `location_view`). Совместимость сегментов с метриками проверять через field reference (`Selectable With`): не любые сочетания допустимы (пример: invalid_clicks × device). [В/П]
- Для сегментации по часам использовать `segments.hour` в campaign/ad_group.

### 2.4. Invalid clicks и скликивание — что реально доступно

| Источник | Что даёт | Ограничения |
|---|---|---|
| `metrics.invalid_clicks`, `invalid_click_rate` (API) | число/доля кликов, которые Google признал недействительными (они не тарифицируются) | Google фильтрует в основном до биллинга; это не «ваш» сигнал о скликивании, а результат их фильтра; нельзя по device |
| **Invalid Activity Credit Report** (Report Editor → шаблон «Invalid Activity Credit Report: Search & PMax») | кредиты за недействительную активность по кампаниям и сетям: кредитованные клики, взаимодействия, сумма | только Search и PMax; в UI; кредиты выдаются за активность, обнаруженную после выставления счёта, «where appropriate and possible»; по подозрению — **Click Quality Form** ([support](https://support.google.com/google-ads/answer/16826168?hl=en)) [В] |
| `click_view` (GAQL) | по каждому клику: gclid, место, ключ, объявление (дата, ограничение «только один день за запрос», хранится ~90 дней) | **IP адреса нет** [П]; запрос только за один день, ограниченный срок хранения [П] — проверить |

**Следствие для функции «алерт/автоотключение при скликивании»:** надёжный детектор строится по собственной стороне: лог сайта/лендингов (IP, user-agent, время на странице, GCLID/UTM), всплески CTR при нулевых лидах, всплески кликов по часу/гео/устройству/запросу. API Google дополнит метриками (clicks, cost, CTR, invalid_clicks, search_term). Решение об IP-блокировке принимать по данным сайта.

---

## 3. Auction Insights через API — статус на конец 2026

| Факт | Детали | Источник |
|---|---|---|
| Публичного доступа нет | Метрики auction insight (overlap rate, outranking share, position above rate, top of page rate и т.д.) доступны **только для allowlist-аккаунтов**; allowlist **закрыт**; для всех типов кампаний, в т.ч. PMax и Shopping. Google не называет сроков | Google Ads API Forum Advisor: [тред 06.2025](https://groups.google.com/g/adwords-api/c/xhwhOAA5854), [тред 11.2025](https://groups.google.com/g/adwords-api/c/xhwhOAA5854), [другой тред](https://groups.google.com/g/adwords-api/c/30s21wGZkOU) [В — последний ответ 3 ноября 2025] |
| Нет в release notes/deprecations | в видимой части release notes и в [deprecations](https://developers.google.com/google-ads/api/docs/deprecations) упоминаний нет | [В — частично, release notes не прочитаны полностью] |
| Scripts | не поддерживает | [Н: nilsrooijmans.com](https://nilsrooijmans.com/daily/are-you-tired-of-downloading-auction-insights-data) (статья старая) |
| Looker Studio | поля удалены | [Н: SEL](https://searchengineland.com/google-removes-auction-insights-looker-studio-446073) |
| BigQuery DTS | не подтверждено, что есть таблица Auction Insights — **проверить** | — |

**Статус 2026:** на ноябрь 2026 я **не нашёл** официального объявления об открытии. Данные 2025 года; статус «всё ещё закрыт» — вероятный, но не подтверждённый на дату по 2026 источниками. Помечено в разделе «Неясно».

**Обходы (от лучшего к худшему):**
1. **UI → Insights → Reports → Auction Insights → Download** (CSV) на уровне кампании/группы/ключа, раз в неделю; импорт CSV в панель (загрузка файла). Для двух малых аккаунтов — приемлемо. [В, официальная рекомендация Advisor]
2. **Scheduled report** (UI): расписание → email/CSV; парсить письмо в панель через Gmail API/пересылку. [П]
3. Конкуренты по ключам — не из Auction Insights, а из **выдачи** (SERP-сканер, см. `04-competitors-fraud.md`) и Keyword Planner (диапазон ставок «top of page»). Именно «сканер конкурентов по ключевым словам» стоит строить на SERP-мониторинге, а не на ожидании API.
4. Скрейпинг UI роботом — **не рекомендую**: нарушение ToS/хрупко.

---

## 4. Keyword Planner через API

Источник: [overview](https://developers.google.com/google-ads/api/docs/keyword-planning/overview), [historical metrics](https://developers.google.com/google-ads/api/docs/keyword-planning/generate-historical-metrics) [В].

| Метод `KeywordPlanIdeaService` | Что даёт |
|---|---|
| `GenerateKeywordIdeas` | идеи по seed-ключам/URL/сайту + historical metrics |
| `GenerateKeywordHistoricalMetrics` | объём поиска, competition, top-of-page bid для до **10 000** ключей на запрос |
| `GenerateKeywordForecastMetrics` | прогноз кликов/стоимости/конверсий для `CampaignToForecast` на период в будущем до года |
| `GenerateAdGroupThemes` | группировка ключей по темам |

Условия и параметры:
- **Спрос на траты:** на странице нет требования «нужно тратить»; Google в UI сам ограничивает точность данных для аккаунтов без активной рекламы (диапазоны вместо чисел) — [П], **проверить на живом аккаунте**, дают ли точные числа.
- Данные обновляются **ежемесячно** (по прошлому месяцу) → кэшировать у себя на месяц.
- Лимиты: 1 запрос/сек на CID; для Keyword Planning правила строже. Результат стабилен часы/дни.
- Гео: до 10 `geo_target_constants` на запрос; язык — **один** `language_constant` на запрос. Примеры: США 2840, английский 1000 [В].
- **Латвия:** ID `geoTargetConstants/2428` — по памяти [П]; **Рига** (город) — найти через `GeoTargetConstantService.SuggestGeoTargetConstants("Riga")` [П]. Языки по памяти: английский 1000, русский 1031, латышский 1020 [П] — **обязательно проверить** запросом к `language_constant`.
- Практика для LV/RU: объёмы по латышскому/русскому в Латвии маленькие и часто «ниже порога»; русскоязычная аудитория ищет по-русски и по-английски; дублируйте запросы по 3 языкам и сводите. Для нишевых запросов (купель, сауна, химчистка штор, пошив штор) метрики могут быть «0–10» — не доверять как абсолюту. [Практика, не источник]

---

## 5. Управление через API

### 5.1. Операции

| Действие | Сервис / поле | Достоверность |
|---|---|---|
| Пауза/включение кампании | `CampaignService.MutateCampaigns` → `status = PAUSED/ENABLED` (update_mask) | [П] |
| Группа | `AdGroupService` → `status` | [П] |
| Ключ | `AdGroupCriterionService` → `status` | [П] |
| Объявление | `AdGroupAdService` → `status` | [П] |
| Бюджет | `CampaignBudgetService` → `amount_micros` (budget — отдельный ресурс; может быть общим для нескольких кампаний) | [П] |
| Минус-слова (кампания/группа) | `CampaignCriterionService`/`AdGroupCriterionService` с `negative=true` | [П] |
| Минус-слова списком | `SharedSetService` (тип `NEGATIVE_KEYWORDS`) + `SharedCriterionService` + `CampaignSharedSetService` | [П] страница не открылась; лимиты списков (кол-во списков/ключей) — **проверить в разделе лимитов Google Ads API** |
| Ставки | `AdGroupCriterion.cpc_bid_micros`, стратегия ставок `BiddingStrategy` / поля кампании (target_cpa, maximize_conversions и т. д.) | [П] |
| Расписание показов | `CampaignCriterion` с `AdScheduleInfo` | [П] |
| **IP-исключения** | `CampaignCriterion` с `IpBlockInfo` (negative) | существование типа — [В косвенно, страница IpBlockInfo найдена в поиске]; лимит и поддержка — ниже |

### 5.2. IP-исключения (проверка лимита)

Источник: [Google Ads Help: Exclude IP addresses](https://support.google.com/google-ads/answer/2456098?hl=en) [В]:
- «You can exclude up to **500** IP addresses per campaign» — подтверждено.
- Для **Performance Max, Video, Hotel, App, Smart Display** кампании **campaign-level** исключения недоступны. **Account-level** IP-исключения применяются к PMax, App, Demand Gen, Search, Shopping, Display, Discover, YouTube.
- Поддерживаются wildcard (`*` вместо последнего октета/трёх цифр); CIDR на странице не упомянут.
- Есть ли account-level IP-исключения в API (какой ресурс) и их лимит — **не проверено** → раздел «Неясно».
- Ограничение практическое: большинство «скликивателей» на мобильных/ротируемых IP; блокировка 500 IP — слабый щит. Для малого бизнеса важнее: гео, устройства, расписание, площадки (Display/PMax), минус-запросы, плюс Click Quality Form.

### 5.3. Безопасная «автопауза» (рекомендации по дизайну)

Это моё инженерное мнение, не из документации:

1. **Режимы:** `off` → `alert only` (по умолчанию) → `propose + 1-click confirm` → `auto` (только после N успешных подтверждённых срабатываний и только по явному включению владельцем для конкретной кампании).
2. **Что паузить:** только **кампанию/группу/ключ**, не аккаунт, и **никогда не удалять** (REMOVE необратим). Пауза обратима, но Smart Bidding может «пересобираться» (изменение композиции стратегии → статус Learning; [Smart Bidding doc](https://www.seroundtable.com/google-ads-updates-smart-bidding-doc-42345.html) [В/Н]).
3. **Пороги** в абсолютных суммах, не только процентах: например, пауза при трате > X € за 2 часа без единого лида и без микро-конверсий; или CTR > 3× норма + 0 лидов + всплеск из одного гео/часа. Минимальные объёмы — раздел 7.3.
4. **Белый список:** бренд-кампании и кампании с активными кампейн-акциями не паузить автоматически.
5. **Идемпотентность и журнал:** записывать `before/after`, причину, кто/что инициировал, автооткат (авто-enable по таймеру или по кнопке «вернуть»). Сверка с `change_event` (задержка до 3 мин, 30 дней).
6. **Ограничение частоты:** не более 1 авто-действия на сущность в сутки, общий потолок действий в день, kill-switch.
7. **Защита от ложных срабатываний:** задержка отчётности по конверсиям (conversion lag) — не считать «0 лидов» по последним часам/дням; лиды из CRM догружаются позже.
8. **Подтверждение влиятельных операций** (изменение бюджета > ±20%, пауза бренд-кампании) — только вручную.
9. **Dry-run:** API поддерживает `validate_only` на мутациях [П] — использовать для проверки.
10. **Права:** отдельный сервисный пользователь с ролью «Стандартный», для режима `alert only` — «Только чтение».

---

## 6. Конверсии

### 6.1. Офлайн-конверсии и Enhanced Conversions for Leads

Источник: [upload-clicks](https://developers.google.com/google-ads/api/docs/conversions/upload-clicks), [deprecations](https://developers.google.com/google-ads/api/docs/deprecations), [quotas](https://developers.google.com/google-ads/api/docs/best-practices/quotas) [В].

| Тема | Факт |
|---|---|
| Метод | `UploadClickConversions` (тип действия `UPLOAD_CLICKS`); приоритет идентификаторов: `gclid` → `wbraid` → `gbraid` |
| Лимиты | 2 000 конверсий на запрос |
| Enhanced conversions for leads | до 5 хэшированных идентификаторов (email/телефон, нормализация + SHA-256) вместе с кликом; при `wbraid/gbraid` без `gclid` user_identifiers игнорируются |
| Рекомендовано | `order_id` (дедупликация), consent (`ad_user_data`), `partial_failure=true` |
| **Ограничение с 15.06.2026** | токен/проект без заявок на офлайн-загрузку 17.12.2025–15.06.2026 получает `CUSTOMER_NOT_ALLOWLISTED_FOR_THIS_FEATURE`. Новые интеграции → **Data Manager API** |
| IP / session attributes | с 2.02.2026 для новых — только allowlist через Data Manager API |
| **Data Manager API** | единый API приёма first-party данных; scope `https://www.googleapis.com/auth/datamanager`; доступ — аккаунт/email (user или service account) добавляется в Google Ads аккаунт; developer token на странице не упоминается ([set-up-access](https://developers.google.com/data-manager/api/get-started/set-up-access)) |

Что **не удалось проверить:** конкретные endpoint/поля Data Manager для click conversions (страница conversions не открылась), статус релиза (GA/beta), окно загрузки 90 дней (в видимой части upload-clicks не указано).

**Вывод:** для нашей панели офлайн-конверсии реализуем через **Data Manager API** (не через Google Ads API `UploadClickConversions`).

### 6.2. Как связать заявки CRM панели с кликами

Рекомендованная схема (инженерная, из практики; основа — требования upload-clicks):
1. Включить **auto-tagging** (GCLID) в аккаунте.
2. На лендинге/форме на стороне сервера захватывать `gclid`, `gbraid`, `wbraid` из URL (+ время клика/визита, UTM, referrer) и сохранять в лиде в CRM панели (скрытые поля формы, cookie первого касания, но с учётом consent).
3. Для звонков/мессенджеров/WhatsApp (где формы нет) — динамические номера/уникальные ссылки/ручная отметка «источник: Google Ads» + email/телефон для enhanced conversions for leads.
4. Когда лид становится **квалифицированным/проданным** — отправить конверсию (с `conversion_date_time` с таймзоной, `order_id`, значение) через Data Manager API; разные conversion actions: «Заявка» (первичная), «Квалифицирована», «Продажа» (с ценностью). Оптимизироваться Smart Bidding по ним.
5. Хранить хэши (SHA-256 нормализованных email/телефона) только при наличии согласия.
6. Логи: что отправлено, ответ API, ошибки по строкам.

### 6.3. Consent Mode v2 (ЕС/Латвия)

- Латвия входит в ЕЭЗ → для рекламной персонализации/измерения нужен консент: параметры `ad_storage`, `ad_user_data`, `ad_personalization`, `analytics_storage` — [П, из общей практики; официальную страницу Google не открывал].
- Для офлайн-загрузки Google рекомендует передавать consent (`ad_user_data`) — [В, upload-clicks].
- Из неофициального источника: с **15 июня 2026** Consent Mode становится «единым контролем» для данных в Google Ads, `ad_storage` определяет отправку, Google Signals теряет роль для рекламных данных ([Н: UniConsent](https://www.uniconsent.com/blog/google-ads-consent-mode-change-2026), ссылку на оригинал автор не приводит) — **проверить в документации Google**.
- Практически: CMP (Cookiebot/CookieYes/любой сертифицированный), Consent Mode v2 в GTM/gtag, без согласия — режим моделирования конверсий (нужен достаточный объём, для малых сайтов моделирование может не включиться [П]).
- GDPR/ePrivacy: хранение GCLID в cookie требует согласия; при серверном захвате GCLID из URL и дальнейшей загрузке с хэшами — согласие на передачу данных рекламодателю; юрист/DPO для проверки. [Не юридическая консультация]

---

## 7. Практика PPC для локального малого бизнеса

Всё в этом разделе — **экспертная практика**, не цитаты документации (кроме ссылок, где указаны).

### 7.1. Структура аккаунта

| Бизнес | Что запускать | Кампании |
|---|---|---|
| **Polar Recovery Club** (купели/сауна/дыхание, Piņķi) | локальный Search + бренд | 1) Бренд (название, адрес); 2) Поиск по услугам (ледяная купель, сауна, кружок дыхания и т. п.) в 3 языках; 3) опционально PMax/Demand Gen только после накопления конверсий; гео — Рига + радиус вокруг Piņķi, расписание по часам работы/записи; call-ассеты, location-ассет (GBP), цены; **Call-only рекламу не создать** (с 1.01.2026), использовать RSA + call-ассеты ([deprecations](https://developers.google.com/google-ads/api/docs/deprecations) [В]) |
| **HomeStory Riga** (шторы, химчистка) | две услуги — два бюджета | 1) Шторы (пошив, карнизы, римские/рулонные); 2) Химчистка штор/текстиля; 3) Бренд; сезонность; гео — Рига и пригород; формы/звонок как конверсия |

Общее правило: **1 кампания = 1 цель/услуга/язык/бюджет**; группы по тематике (3–10 ключей в группе, SKAG не нужны); RSA с ≥ 8–10 заголовками; сайтлинки, call, location, structured snippets, цены; бюджет не менее ~10–20 × целевой CPA в день на кампанию, иначе Smart Bidding не наберёт данных. Языковая заметка: **с сентября 2026 ручные language-критерии не поддерживаются** в Search/AI Max/PMax-on-Search (добавление в Search-кампанию вызывает ошибку; существующие можно удалять) — язык определяется по поведению пользователя и тексту объявлений/ключам; для трёхъязычной аудитории делать **отдельные кампании под язык через язык креатива/ключей**, не через targeting ([deprecations](https://developers.google.com/google-ads/api/docs/deprecations) [В]).
Smart Campaigns: новые создавать нельзя с 23.09.2026; существующие работают ([deprecations](https://developers.google.com/google-ads/api/docs/deprecations) [В]).

### 7.2. Правила решений

| Сущность | Условие | Действие |
|---|---|---|
| Поисковый запрос | ≥ ~30 кликов (или потрачено ≥ 2–3 × целевой CPA) без конверсий, или явно нерелевантный по смыслу (работа, бесплатно, DIY, конкуренты…) | добавить как минус (точный/фразовый) на уровне группы/кампании или списка |
| Запрос с конверсиями | ≥ 2 конверсии и CPA ≤ цели | добавить как отдельный ключ (exact/phrase) |
| Ключ | потрачено ≥ 2–3 × CPA без конверсий, QS ≤ 3–4 и CTR ниже среднего | пауза/переработка объявления/посадки; не удалять |
| Ключ | IS потерян по ранку (`search_rank_lost_impression_share` высокий) при хорошем CPA | поднять ставку/улучшить QS/объявление |
| Ключ | IS потерян по бюджету (`search_budget_lost_impression_share`) при хорошем CPA | повысить бюджет |
| Кампания | CPA > 2× цели при ≥ 30 кликах и ≥ 7–14 дней без структурных правок | диагностика (запросы, посадка, tracking) → не «сразу пауза» |
| Устройство/час/гео | расход значимый, ноль лидов в ≥ 2 неделях | корректировки ставок/расписания; а не бан |
| Подозрение на скликивание | всплеск кликов с одного гео/часа/запроса, CTR ↑, лидов 0, сессии <2–3 с, повторные IP | алерт → проверка логов → IP/гео-исключения → Click Quality Form; пауза — по подтверждению |

### 7.3. Минимальные объёмы данных (эмпирика)

| Решение | Минимум для статистики |
|---|---|
| Оценка CTR/QS ключа | 100–200 показов, 20–30 кликов |
| Минусование запроса по «нет конверсий» | ≥ 2–3 × CPA или ≥ 30 кликов |
| Оценка кампании по CPA | ≥ 30 кликов и ≥ 1–2 конверсионных цикла (≈7–14 дней); [Google: ждать 1–2 conversion cycles](https://support.google.com/google-ads/answer/10433846) [В] |
| Smart Bidding (tCPA/tROAS) | практическая норма — ≥ 30 конверсий за 30 дней на стратегию (малый бизнес часто не дотягивает → Maximize Conversions без цели или ручной CPC/ECPC); [Н] блоги упоминают «50 conversions calibration benchmark», в официальных страницах не подтверждено |
| A/B текстов объявлений | ≥ 100 кликов на вариант |

### 7.4. Learning period и частота правок

Источник: [обзор обновления Smart Bidding doc](https://www.seroundtable.com/google-ads-updates-smart-bidding-doc-42345.html) [В/Н], [Google Help](https://support.google.com/google-ads/answer/10433846) [В]:
- Статус «Learning» в интерфейсе не длится больше **7 дней**; он отделён от времени стабилизации.
- «Learning» запускают: создание/реактивация стратегии, изменение состава (добавление/удаление кампаний/групп/ключей), существенное изменение конверсионных целей/действий.
- По документу изменения **бюджета, таргета, креативов, таргетинга** историю не стирают и Learning не запускают.
- После смены целевого CPA/ROAS ждать **1–2 конверсионных цикла**; не менять цель несколько раз за один цикл.
- **Практика:** панель должна ограничивать частоту правок — не чаще 1 раза в 3–7 дней на кампанию (бюджет ±20% за раз), не менять конверсионные действия, пока не пройдёт цикл.

### 7.5. Улучшение Quality Score

QS = ожидаемый CTR + релевантность объявления + опыт на целевой странице (три компонента, каждый «ниже/средне/выше среднего») [П]. Что делать: ключ в заголовке и в тексте; жёсткая тематическая группа; посадочная под запрос и язык (LV/RU/EN-версия); скорость/мобильная версия; ассеты; отрицательные ключи для чистого CTR. Не оптимизировать «ради 10/10» — QS диагностический, а не KPI.

### 7.6. Типичные ошибки малых бизнесов

1. Broad match без Smart Bidding и без минус-слов; PMax «на ощупь» без конверсий.
2. Нет конверсий (или считается просмотр страницы «Спасибо» + звонки без оценки) — оптимизация по кликам.
3. Одна кампания на все языки/услуги.
4. Частые правки → нет статистики; запуск и «выключаем через 3 дня».
5. Игнор поисковых запросов и импорта офлайн-лидов.
6. Включённая «Search Partners»/Display расширение по умолчанию (проверять).
7. Не следят за автоприменением рекомендаций (оптимизационный балл ≠ прибыль) — рекомендации не применять вслепую; в панели показывать ИИ-разбор «применить/отклонить» с причиной.
8. Бюджет слишком мал на CPC-нишу (купель/сауна в Риге — конкуренция; проверять CPC в Keyword Planner).

---

## 8. Что отразить в панели (выводы для архитектуры)

| Блок | Источник данных | Комментарий |
|---|---|---|
| Что работает/не работает | GAQL `campaign`, `keyword_view`, `search_term_view`, `campaign_search_term_view`, сегменты device/hour/geo | кэшировать в БД, обновлять 4–6 раз/сутки |
| Ключи + QS | `ad_group_criterion.quality_info` | QS только при достаточном объёме |
| Минус-слова из запросов | `search_term_view` → правила §7.2 → мутации в shared set | режим propose + confirm |
| Конкуренты | SERP-сканер + Keyword Planner top-of-page bid; Auction Insights — ручной CSV | API недоступен |
| Алерты скликивания | свои логи сайта + clicks/cost/CTR по часам из API | автопауза — режим confirm/auto по настройке |
| Конверсии | Data Manager API | требуется GCLID в CRM |
| ИИ-ассистент | отчёты → правила → LLM-объяснение | LLM не пишет в Google Ads напрямую: только через очередь предложений |
| Журнал изменений | `change_event` + собственный audit log | 30 дней в API |

---

## 9. Неясно / проверить на живом аккаунте

1. **Реальный уровень доступа проекта** после автоматической миграции с developer token (если владелец ранее получил токен). Открыть Cloud Console → Google Ads API → Overview.
2. **Explorer: действительно ли 2 880 операций/день хватает** и считаются ли в нём все GAQL-запросы (по [quotas](https://developers.google.com/google-ads/api/docs/best-practices/quotas) — да).
3. **Brand verification** — что именно требуется от владельца (домен, OAuth consent branding?) и срок; формулировка в [блоге](https://developers.google.com/ads/blog/posts/2026/09/new-onboarding-experience-for-google-ads-api) общая.
4. **OAuth verification для scope `adwords`** — нужна ли для «In production» при 1–2 пользователях; можно ли обойтись service account для доступа к аккаунту без MCC (механизм «добавить email SA как пользователя Google Ads»).
5. **Auction Insights в API** — всё ещё закрыт ли на ноябрь 2026 (нашёл подтверждения только по июнь–ноябрь 2025); есть ли таблица в BigQuery DTS.
6. **Invalid clicks:** совместимость `metrics.invalid_clicks` с сегментами сейчас; доступность `click_view` и срок хранения; наличие IP (по памяти нет).
7. **Поля доли показов** (`search_budget_lost_impression_share` и др.) и QS-поля — подтвердить в field reference v26.
8. **ID языков и Латвии/Риги** для Keyword Planner (русский 1031, латышский 1020, английский 1000, Латвия 2428 — по памяти); доступность точных объёмов для аккаунта без трат.
9. **Account-level IP exclusions в API** (ресурс/лимит); поддержка CIDR.
10. **Лимиты shared sets (минус-листы)** и их работа с PMax; negative keywords для PMax (account-level).
11. **Data Manager API для click conversions:** endpoint/поля, GA или beta, окно 90 дней; нужна ли allowlist-заявка владельцу.
12. **Consent Mode с 15.06.2026** — оригинальная документация Google (сейчас только вендорский блог); поведение моделирования для малого трафика.
13. **Даты sunset версий API** (v23–v25) — открыть [sunset dates](https://developers.google.com/google-ads/api/docs/sunset-dates).
14. **Привязка PMax-метрик**: какие сегменты (device/hour) доступны для PMax-кампаний.
15. **Smart Bidding «50 conversions»** — не подтверждено официальной страницей.

---

## 10. Список источников

Официальные (прочитаны полностью/частично):
- [Access levels and permissible use](https://developers.google.com/google-ads/api/docs/api-policy/access-levels)
- [Get API access (dev-token page)](https://developers.google.com/google-ads/api/docs/first-call/dev-token)
- [Блог: new onboarding experience, 10.09.2026](https://developers.google.com/ads/blog/posts/2026/09/new-onboarding-experience-for-google-ads-api)
- [Feature deprecations](https://developers.google.com/google-ads/api/docs/deprecations)
- [Release notes](https://developers.google.com/google-ads/api/docs/release-notes)
- [Quotas and limits](https://developers.google.com/google-ads/api/docs/best-practices/quotas)
- [OAuth overview](https://developers.google.com/google-ads/api/docs/oauth/overview), [OAuth2 expiration](https://developers.google.com/identity/protocols/oauth2#expiration)
- [Keyword planning overview](https://developers.google.com/google-ads/api/docs/keyword-planning/overview), [historical metrics](https://developers.google.com/google-ads/api/docs/keyword-planning/generate-historical-metrics)
- [PMax criterion reporting](https://developers.google.com/google-ads/api/performance-max/campaign-criterion-reporting), [campaign_search_term_view](https://developers.google.com/google-ads/api/fields/v24/campaign_search_term_view)
- [change_event](https://developers.google.com/google-ads/api/docs/change-event)
- [Upload click conversions](https://developers.google.com/google-ads/api/docs/conversions/upload-clicks)
- [Data Manager API](https://developers.google.com/data-manager/api), [set-up-access](https://developers.google.com/data-manager/api/get-started/set-up-access)
- [Google Ads Scripts limits](https://developers.google.com/google-ads/scripts/docs/limits?authuser=0)
- [BigQuery Data Transfer for Google Ads](https://docs.cloud.google.com/bigquery/docs/google-ads-transfer)
- Справка: [Exclude IP addresses](https://support.google.com/google-ads/answer/2456098?hl=en), [Invalid Activity Credit Report](https://support.google.com/google-ads/answer/16826168?hl=en), [Smart Bidding target changes](https://support.google.com/google-ads/answer/10433846)
- Форум Google Ads API (ответы Forum Advisor): [Auction Insights 2025](https://groups.google.com/g/adwords-api/c/xhwhOAA5854), [30s21wGZkOU](https://groups.google.com/g/adwords-api/c/30s21wGZkOU), [invalid_clicks × device](https://groups.google.com/g/adwords-api/c/zUeS51d3HrQ)

Неофициальные (только как ориентир):
- [ppc.land: developer tokens](https://ppc.land/google-drops-developer-tokens-from-ads-api-access-decisions/)
- [Search Engine Land: Looker Studio auction insights](https://searchengineland.com/google-removes-auction-insights-looker-studio-446073)
- [nilsrooijmans.com: auction insights](https://nilsrooijmans.com/daily/are-you-tired-of-downloading-auction-insights-data)
- [seroundtable: Smart Bidding doc](https://www.seroundtable.com/google-ads-updates-smart-bidding-doc-42345.html)
- [UniConsent: consent mode change](https://www.uniconsent.com/blog/google-ads-consent-mode-change-2026)

Страницы, которые не удалось открыть (содержимое по памяти, помечено [П]): GAQL metrics/QS reference, recommendations, shared sets, Scripts report docs, PMax reporting (основная страница), поддержка по IS/QS/learning.
