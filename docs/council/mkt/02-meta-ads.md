# 02. Meta Ads (Facebook/Instagram) и Marketing API: ресерч для рекламного кабинета в панели

Дата ресерча: 2026-11-17/18. Контекст: Polar Recovery Club (купели/сауна/дыхание) и HomeStory Riga (шторы, химчистка), Рига, бюджеты 5-50 EUR/день.

Легенда надёжности:
- [O] официальный источник Meta, страница успешно открыта и прочитана.
- [O?] официальный источник, но страница открылась частично или есть противоречие с другой официальной страницей.
- [3P] сторонний источник (агентства/новости), нужен перепроверкой.
- [PRAC] профессиональная практика таргетолога, НЕ официальный факт; пороги ориентировочные.
- Многие страницы facebook.com/business/help закрыты для автоматического чтения (robots_disallowed); там, где не смог открыть, так и помечено.

---

## 0. Краткий вывод

1. Для своих рекламных кабинетов на старте хватает Standard/Limited access (авто) к `ads_read` и `ads_management`; App Review нужен, если приложение трогает кабинеты, которыми вы не владеете/не управляете.
2. Версия API: актуальна v26.0 (29.07.2026) [O]; по сторонним данным v27.0 вышла 04.11.2026 [3P]. Для нового кода брать v25/v26+ и не привязываться к старым (v20 удаляется 24.09.2026, v21 21.01.2027).
3. Insights API покрывает всё нужное диагностике (уровни, breakdowns, видео-метрики, ranking-поля), но с 2025-2026 урезаны окна атрибуции (нет 7d_view/28d_view с 12.01.2026) и глубина некоторых breakdowns (13 мес/6 мес).
4. Управление через API: пауза/активация, бюджеты, ставки, расписание, копирование, правила автоматизации (Ad Rules `adrules_library`) возможны. Но Advantage+ Shopping/App в API создавать нельзя (v25+), а Sales/Leads/App теперь «automation-first».
5. Для настоящего CPL/ROAS: Lead Ads (webhook `leadgen`, право `leads_retrieval`) + Conversions API (в т.ч. CRM-события по `lead_id`). Offline Conversions API закрыт (14.05.2025), заменён CAPI с `action_source`.
6. Ad Library API: для ЕС по документации возвращаются объявления, достигшие ЕС; на практике детали таргетинга/охвата по коммерческой рекламе, вероятно, ограничены (см. раздел 5, проверить на живом аккаунте).
7. Health-категория: Meta запрещает формулировки, подразумевающие знание о здоровье пользователя («У вас депрессия?»), и до/после-образы для похудения; у Polar Recovery (recovery/cold plunge/дыхание) главный риск именно в формулировках про состояния и лечение.
8. Для бюджетов 5-50 EUR/день статистически значимых выводов по CPA почти нет; принимать решения по ведущим метрикам (CTR/hook rate/CPM/частота) и по бизнес-результату (заявки, брони), а не по ранкингам Meta.
9. Практическое правило: система только рекомендует, правки (пауза/бюджет) делаются только после явного подтверждения владельца, бюджет менять не чаще раза в 2-3 дня и не больше ±20%.

---

## 1. Доступ, permissions, токены

### 1.1 Версии API (фиксируем для кода)

| Версия | Дата выпуска | Доступна до | Источник |
|---|---|---|---|
| v21.0 | 02.10.2024 | 21.01.2027 | [O] https://developers.facebook.com/docs/graph-api/changelog/versions |
| v22.0 | 21.01.2025 | 20.05.2027 | то же |
| v23.0 | 29.05.2025 | 08.10.2027 | то же |
| v24.0 | 08.10.2025 | 18.02.2028 | то же; блог https://developers.facebook.com/blog/post/2025/10/08/introducing-graph-api-v24-and-marketing-api-v24/ |
| v25.0 | 18.02.2026 | 29.07.2028 | https://developers.facebook.com/blog/post/2026/02/18/introducing-graph-api-v25-and-marketing-api-v25 [O] |
| v26.0 | 29.07.2026 | TBD | https://developers.facebook.com/blog/post/2026/07/29/introducing-graph-api-v26-and-marketing-api-v26/ [O] |
| v27.0 | 04.11.2026 | n/a | [3P] https://www.relevantaudience.com/meta/meta-marketing-api-v27-product-showcase-device-expansion-defaults/ ; косвенно: в официальной доке Ad Rules пример URL с `v27.0` |

Замечание: страница changelog/versions при моём чтении показывала v26.0 как последнюю, v27.0 подтверждается только косвенно. Проверить.

### 1.2 Права (permissions) и режимы доступа

| Что | Факт | Надёжность / источник |
|---|---|---|
| `ads_read` | чтение рекламных данных/Insights | [O?] https://developers.facebook.com/docs/marketing-api/get-started/authorization |
| `ads_management` | создание/изменение кампаний, пауза, бюджеты | то же |
| Для СВОЕГО кабинета | «standard access to ads_read and ads_management is sufficient»; для чужих кабинетов нужен advanced access | [O?] страница authorization |
| `business_management` | доступ к Business Manager (системные пользователи, активы); в прочитанных страницах Marketing API не описан | [не подтверждено], проверить в App Dashboard |
| `read_insights` | относится к Page Insights (страница/посты), не к Ads Insights | из общих знаний, не подтверждено на прочитанных страницах |
| `leads_retrieval` | обязательно для чтения лидов (Lead Ads) | [O] https://developers.facebook.com/docs/marketing-api/guides/lead-ads/retrieving |
| `pages_manage_ads`, `pages_read_engagement`, `pages_show_list` | в прочитанном контенте не подтверждены как обязательные | [не подтверждено]; обычно нужны для лидов/Page-токена, проверить |
| Use cases в App Dashboard | 3 кейса: «Capture & manage ad leads», «Create & manage ads», «Measure ad performance data»; во всех обязателен фичер Ads Management Standard Access | [O] https://developers.facebook.com/documentation/development/create-an-app/marketing-api-use-cases |
| App Review | нужен, если приложение читает данные, которыми вы не владеете/не управляете; также для повышения лимитов/неограниченных кабинетов | [O] тот же URL |
| Business Verification | реклама не запускается без верифицированного business portfolio (по странице use cases); Tech Provider тоже требует верификации | [O?] тот же URL; противоречие с «для своего кабинета не нужно», проверить на аккаунте |
| Webhooks | App Review не нужен, но приложение должно быть опубликовано (Live) | [O] тот же URL |

### 1.3 Уровни доступа: переименование 2026

С 04.05.2026 фича «Ads Management Standard Access» переименована в «Marketing API Access Tier»; «Standard Access» стал «Limited Access», «Advanced Access» стал «Full Access» (идентификатор permission не менялся). Порог: минимум 500 вызовов Marketing API за 15 дней и error rate < 15% по скользящему окну последних 500 вызовов; запись экрана для подачи больше не обязательна. Существующий Advanced автоматически стал Full. [O] https://developers.meta.com/blog/updates-to-ads-management-standard-access-feature/

Расхождение: старые страницы (https://developers.facebook.com/docs/marketing-api/access/ и authorization) называют пороги 1,500 вызовов (за 15 или 30 дней) и ошибки < 15% или < 10%. Актуальным считать блог от 2026 (500/15%), но проверить в разделе «Allowed usage» App Dashboard.

Лимиты системных пользователей: Dev/Limited: 1 system user + 1 admin system user; Standard/Full: 10 + 1. [O?] https://developers.facebook.com/docs/marketing-api/access/

### 1.4 Токены

| Тип | Срок | Источник |
|---|---|---|
| Short-lived user token | ~1-2 часа | [O?] https://developers.facebook.com/docs/marketing-api/access/ |
| Long-lived user token | ~60 дней (или не истекает, зависит от выдачи) | то же |
| Page token из long-lived user token | не истекает | то же |
| System User token | в прочитанных страницах срок не указан. Из общих знаний: можно выбрать 60 дней или «никогда не истекает» при генерации в Business Settings | [не подтверждено], проверить |
| Любой токен | может стать невалидным при смене пароля пользователя/отзыве прав | [O?] access/ |

Вывод для панели: серверная интеграция должна использовать System User token бизнес-портфеля (не привязан к личному аккаунту), хранить в секретах, обрабатывать код 190 (invalid token) и показывать «переподключить».

### 1.5 Самый короткий законный путь подключить свой кабинет к своему приложению

1. Создать приложение типа Business в developers.facebook.com под своим business portfolio (владелец указан Admin).
2. Выбрать use cases «Create & manage ads» и/или «Measure ad performance data» (+ «Capture & manage ad leads» для заявок).
3. Приложение в Dev-режиме: пользователи с ролями Admin/Developer/Tester приложения могут использовать permissions на своих активах без App Review (стандартный/Limited доступ даётся автоматически) [O?] authorization.
4. В Business Settings: создать System User, назначить ему рекламные кабинеты (и Page для лидов), сгенерировать токен со scope `ads_read` (+ `ads_management` для управления).
5. Если оба бизнеса (Polar и HomeStory) находятся в разных business portfolio, которыми владелец панели не владеет, а лишь имеет партнёрский/клиентский доступ, то по тексту доки это «данные, которыми вы не владеете» и потребуется App Review + Advanced/Full Access (и, вероятно, Business Verification). Проверить: кому принадлежат кабинеты (Business Settings → Ad accounts → Owner).
6. Лимиты Dev-tier: ads_management 300 + 40 x число активных объявлений в час; ads_insights 600 + 400 x число активных объявлений в час; score-лимит максимум 60, decay 300 с [O] https://developers.facebook.com/documentation/ads-commerce/marketing-api/overview/rate-limiting. Для двух малых кабинетов при кэшировании на сервере хватает.
7. Для режима «ИИ-ассистент в панели» дополнительно: у Meta появился «Ads MCP server» (страница https://developers.facebook.com/documentation/ads-commerce/ads-ai-connectors/ads-mcp-server/ads-mcp-server-tools ). Содержимое списка инструментов не открылось: статус, права и доступность неизвестны. Проверить.

---

## 2. Insights API

Источники: https://developers.facebook.com/docs/marketing-api/insights , https://developers.facebook.com/documentation/ads-commerce/marketing-api/insights/best-practices [O], https://developers.facebook.com/docs/marketing-api/reference/ad-account/insights/ [O?].

### 2.1 Уровни и метрики

- Уровни: `level=account|campaign|adset|ad` (агрегация автоматически дедуплицирует).
- Метрики, которые точно нужны: `spend, impressions, reach, frequency, clicks, ctr, cpc, cpm, actions, cost_per_action_type, conversions, results`, видео: `video_p25_watched_actions` и аналоги p50/p75/p95/p100, `video_play_actions`, `cost_per_thruplay` (часть помечена в доке как «in development»).
- Ranking-поля `quality_ranking`, `engagement_rate_ranking`, `conversion_rate_ranking` на странице reference не обнаружены в прочитанном куске; существование поля известно из общих знаний, проверить. Смысл: оценка относительно конкурирующих за ту же аудиторию объявлений, нужно порядка 500 показов [3P] https://www.relevantaudience.com/facebook-ads/meta-ads-relevance-diagnostics-quality-engagement-conversion-ranking/ . Не использовать как единственный критерий отключения.
- Breakdowns: `age, gender, country, region, dma, publisher_platform, platform_position, device_platform, impression_device, frequency_value, product_id, hsid` и др.; `action_breakdowns`: `action_type, action_device, action_destination`. Не все комбинируются; `impression_device` нельзя отдельно [O?] reference.
- `date_preset=maximum` возвращает до 37 месяцев (заменил lifetime с v10) [O?].
- Новое: метрика `instagram_profile_visits` (29.10.2025) [O] https://developers.facebook.com/documentation/ads-commerce/marketing-api/out-of-cycle-changes/occ-2025

### 2.2 Атрибуция: что изменилось

| Дата | Изменение | Источник |
|---|---|---|
| 10.06.2025 | `use_unified_attribution_setting` и `action_report_time` игнорируются, ответ совпадает с Ads Manager (значения по настройке атрибуции ad set; `action_report_time=mixed`) | [O] occ-2025; best-practices |
| 10.06.2025 | Для запросов с breakdowns и стартом старше 13 мес не возвращаются `reach`, `frequency`, `cpp` | [O] best-practices |
| 12.01.2026 | `7d_view` и `28d_view` больше не возвращаются в `action_attribution_windows` | [O] https://developers.facebook.com/blog/post/2025/10/16/ads-insights-api-metric-availability-updates/ |
| 12.01.2026 | Остаются: `1d_click, 7d_click, 28d_click, 1d_ev (engaged view), 1d_view` + дефолт по настройке рекламодателя | то же |
| 12.01.2026 | unique-поля и часовые breakdowns: 13 мес; `frequency_value`: 6 мес; `mmm` только async; обычные totals: до 37 мес | то же |

Если не указывать `action_attribution_windows`, по странице insights используется 7d_click; но после 10.06.2025 приоритет у настроек Ads Manager (в доке есть противоречие, проверить на аккаунте).

### 2.3 Async, лимиты, синхронизация

- Async: POST `<AD_OBJECT>/insights` даёт `report_run_id`; опрос до `async_status = Job Completed`, затем `<RUN_ID>/insights`; job может идти до часа; `report_run_id` живёт 30 дней; reach-breakdowns: максимум 10 async-запросов на кабинет в сутки. С v25.0 при ошибке async-отчёта возвращаются поля `error_code, error_message, error_subcode, ...` [O] best-practices; https://developers.facebook.com/blog/post/2026/02/18/introducing-graph-api-v25-and-marketing-api-v25
- Лимит объёма на вызов: ошибка 100 / subcode 1487534; решение: сузить даты, меньше метрик/объектов, не мешать high-cardinality breakdowns с широким периодом.
- Данные обновляются примерно каждые 15 минут; Insights меняются до 28 дней после показа [O] best-practices. Отчёты в часовом поясе кабинета.
- Rate limit (BUC) [O] https://developers.facebook.com/documentation/ads-commerce/marketing-api/overview/rate-limiting : заголовки `X-Business-Use-Case` (в доке именно так), `X-Ad-Account-Usage`, `X-FB-Ads-Insights-Throttle`; при приближении к 100% замедляться; код 1504022 = глобальный throttle. Score: read 1, write 3.

Рекомендация по синхронизации для панели:
- Сводка «сегодня/вчера» по уровням campaign и ad: раз в 1-3 часа в рабочее время (чаще 15 минут бессмысленно).
- Полный пересчёт последних 28 дней (уровень ad, по дням): раз в сутки ночью, т.к. данные дозреваются до 28 дней.
- Breakdowns (возраст/пол/плейсмент/устройство): раз в сутки или по запросу; хранить локально, не опираться на 13-месячное окно API.
- Хранить срезы в своей БД (иначе потеряете unique-данные старше 13 мес).

---

## 3. Управление через API

### 3.1 Что можно

| Действие | Статус | Комментарий / источник |
|---|---|---|
| Pause/Activate кампании/ad set/ad | да (`status`) | базовая функция `ads_management`; [не открыл reference-страницу, общеизвестно] |
| Бюджеты (daily/lifetime) на кампании (CBO) или ad set (ABO) | да | [не подтверждено на странице: reference campaign не открылся] |
| Ставки/bid strategy | да; для Advantage+ допустимы LOWEST_COST_WITHOUT_CAP, COST_CAP, LOWEST_COST_WITH_BID_CAP, LOWEST_COST_WITH_MIN_ROAS | [3P] https://ppc.land/meta-launches-unified-api-structure-for-advantage-campaigns/ |
| Расписание | да (schedule в ad set; Ad Rules с schedule_spec) | |
| Дублирование | POST `/{campaign-id}/copies`, `/{adset-id}/copies` | [O] блоги v25/v26 упоминают эти endpoints |
| Создание кампаний | да, но с ограничениями Advantage+ (ниже) | |
| Шаринг бюджета между ad set | `is_adset_budget_sharing` до 20% (v21+, с 18.08.2025) | [O] occ-2025 |

### 3.2 Advantage+ и ограничения 2025-2026

- v25.0 (18.02.2026): Advantage+ Shopping (ASC) и App (AAC) кампании нельзя создавать/обновлять через API; с 19.05.2026 для всех версий; на v26 оставшиеся ASC/AAC ставятся на паузу (ECBC-исключение) [O] https://developers.facebook.com/blog/post/2026/02/13/asc-and-aac-deprecation-mapi-v25/ . (В одной строке этого поста год записан как 2025, вероятная опечатка.)
- Новая модель: кампания становится Advantage+ при включении трёх автоматизаций (бюджет на кампании, Advantage+ audience, Advantage+ placements); read-only поле `advantage_state_info` показывает ADVANTAGE_PLUS_SALES/APP/LEADS/DISABLED [3P] ppc.land (ссылка выше); сверить с https://developers.facebook.com/docs/marketing-api/advantage-campaigns/ (не открывал).
- v26.0: для ad set в категориях Housing/Employment/Financial нужно явно задавать `advantage_audience`; удалён Instagram Explore Feed placement; Messenger Stories убирается из `messenger_positions`; poll-креативы запрещены; удалены поля Delivery Estimate (`daily_outcomes_curve, budget_guardrail, estimate_dau`) [O] v26 blog (URL выше).
- v27.0 [3P]: Product showcase может включаться по умолчанию; device expansion по умолчанию для Sales ad sets (отключается `device=0`); `country`/`location_spec` в `lookalike_spec` отклоняются.
- Следствие для панели: запись в API делать минимальную (status, budget), а создание полноценных кампаний оставить в Ads Manager (иначе придётся отслеживать дефолты Advantage+ при каждой версии).

### 3.3 Automated Rules (Ad Rules Engine): существует

[O] https://developers.facebook.com/docs/marketing-api/ad-rules/overview и .../ad-rules/overview/execution-spec

- Создание: POST `act_<ID>/adrules_library` с `name`, `evaluation_spec`, `execution_spec`; `status` ENABLED/DISABLED; типы: schedule-based и trigger-based.
- Действия (`execution_type`): `NOTIFICATION, PAUSE, UNPAUSE, CHANGE_BUDGET` (только ad set), `CHANGE_CAMPAIGN_BUDGET` (только кампании), `CHANGE_BID`, `ROTATE`, `REBALANCE_BUDGET`, `PING_ENDPOINT` (trigger, шлёт вебхук приложению).
- Опции: `user_ids`, `change_spec` (amount/limit/unit/target_field), `execution_count_limit`, `action_frequency` (мин. минут между повторами), `rebalance_spec`; для schedule-правил с `user_ids` ежедневный email-итог в 00:30 по часовому поясу кабинета.
- Ограничения/лимиты числа правил, требуемых ролей в прочитанных страницах нет: проверить.
- Идея для панели: использовать Ad Rules только как «страховку» (например NOTIFICATION при spend без результата; PING_ENDPOINT в панель), а решения «пауза/бюджет» принимать в панели с подтверждением владельца. Автопауза без согласования противоречит вашей модели согласования.

### 3.4 Learning phase и «не трогать чаще, чем...»

Официальные страницы Meta Business Help по learning phase и significant edit (https://www.facebook.com/business/help/942374239243867, https://en-gb.facebook.com/business/help/269269737396981) не открылись (robots). Ниже общеизвестные положения Meta, подтверждённые поиском по заголовкам, но не прочитанные мной построчно [не подтверждено]:
- Ad set выходит из обучения примерно после ~50 оптимизационных событий за 7 дней; иначе статус «Learning limited».
- «Significant edit» (сброс обучения): существенное изменение таргетинга, оптимизационного события, ставки/стратегии, добавление нового объявления/креатива, пауза более ~7 дней; изменение бюджета на большую величину тоже может перезапускать обучение (часто называют порог около 20% за раз) [PRAC].

Практические правила для панели [PRAC]:
- Бюджет: не чаще 1 раза в 2-3 дня, шаг не более ±20%; вниз можно резче, если кампания явно убыточна.
- Креативы: не менять работающий ad set каждый день; новые объявления добавлять пачкой раз в 5-7 дней.
- Таргетинг/оптимизация: не менять в обученном ad set; делать новый ad set.
- В первые 3-5 дней или до ~50 событий кампанию не оценивать и не «оптимизировать» (только очевидные ошибки: не идут показы, отклонено, ошибка пикселя).
- Ассистент должен предупреждать: «это изменение может сбросить обучение».

---

## 4. Конверсии и связка с CRM/заявками панели

### 4.1 Что использовать

| Компонент | Назначение | Источник |
|---|---|---|
| Meta Pixel (браузер) + Conversions API (сервер) | сайт: события Lead/Purchase/Contact; дедупликация по `event_id` (детали на открытой странице не приведены, проверить Payload Helper) | [O?] https://developers.facebook.com/docs/marketing-api/conversions-api |
| CAPI для офлайн-событий | Offline Conversions API закрыт 14.05.2025; теперь события шлются в dataset через CAPI с `action_source` (для офлайн `physical_store`) | [3P] https://newsletter.aimerce.ai/p/meta-offline-conversions-api-is-going-away-but-not-just-yet ; [O] https://developers.facebook.com/docs/marketing-api/conversions-api/offline-events |
| Lead Ads (Instant Forms) | заявки внутри Meta; получение: webhook `leadgen` (нужен долгоживущий Page-токен, приложение на Page) → GET по `leadgen_id`; либо bulk `/leads`; либо CSV export | [O] https://developers.facebook.com/docs/marketing-api/guides/lead-ads/retrieving |
| CAPI for CRM / Conversion Leads | возврат стадий CRM (квалифицирован, записался, купил) для оптимизации под качественных лидов | [O] https://developers.facebook.com/documentation/ads-commerce/conversions-api/conversion-leads-integration |

### 4.2 Ключевые ограничения

- Офлайн-события: `event_time` до 7 дней назад (если любое событие старше, весь запрос отвергается); для `physical_store` в доке также «62 дня» (противоречие внутри одной страницы, проверить); `action_source=physical_store`; хэшировать email/телефон, `lead_id` и `madid` не хэшируются; endpoint POST `/{API_VERSION}/{DATASET_ID}/events`. [O] offline-events
- Conversion Leads: только Lead Ads; нужно ≥200 лидов в месяц; загрузка минимум раз в сутки; целевая стадия в пределах 28 дней и с конверсией 1-40%; хранить 15-17-значный Meta Lead ID [O] conversion-leads-integration. Для бюджетов 5-50 EUR/день ≥200 лидов/мес, скорее всего, недостижимо, то есть оптимизацию по CRM-стадиям использовать не получится, но можно использовать данные для собственной отчётности.
- Лимит чтения лидов: 200 x 24 x число лидов за 90 дней в сутки [O] lead-ads/retrieving.

### 4.3 Как посчитать настоящие CPL/CPA/ROAS в панели

1. В каждой заявке панели хранить: `lead_id` (Meta), `campaign_id/adset_id/ad_id` (из webhook лида: ad_id, form_id; для сайта передавать UTM + `fbclid` и сохранять).
2. Стадии заявки: новая, квалифицирована, записан, пришёл, оплатил (сумма). Это внутренняя правда.
3. Отчёт: spend (Insights по ad_id) / число заявок по ad_id (CPL); / число оплат (CPA); сумма оплат / spend (ROAS). Не полагаться на `actions` из Meta как на истину: они включают «модельные» атрибуции.
4. Опционально отправлять в Meta события `Lead`/`Purchase` через CAPI (дедупликация `event_id`, GDPR-согласие, см. раздел 6).
5. Для Latvia: оффлайн/телефонные брони (Polar) и звонки (HomeStory) нужно вносить вручную в панель, иначе CPA будет завышен. Для звонков и WhatsApp «клик → разговор» (Click-to-WhatsApp) отдельный учёт [не исследовал].

---

## 5. Креативы, превью, Ad Library, Creative insights

### 5.1 Превью и данные креатива

- Превью по API: `/act_<ID>/generatepreviews` (обязательны `creative` и `ad_format`; пример `DESKTOP_FEED_STANDARD`); ответ iFrame, действителен 24 часа; для каждого placement отдельный вызов [O] https://developers.facebook.com/docs/marketing-api/creative . Также существует `/{ad-id}/previews` (в прочитанной странице не указан, из общих знаний).
- Поля креатива (`thumbnail_url`, `object_story_spec`, `effective_object_story_id`, `image_url`, `video_id`) на прочитанной странице не описаны [не подтверждено]; запросить в Ad Creative Reference.
- Видео-метрики для hook/hold rate: `video_play_actions`, `video_p25_watched_actions`, `video_thruplay_watched_actions` (последнее в reference не нашёл, проверить). Hook rate и hold rate считаются самостоятельно (раздел 7).
- Ссылки на Advantage+ creative enhancements в API: не покрыто, проверить: автоматические улучшения могут менять креатив без вашего ведома.

### 5.2 Ad Library API: реклама конкурентов по Латвии

- Endpoint `ads_archive`; `ad_reached_countries` обязателен (`ALL` или ISO-коды, напр. `LV`); `ad_active_status` по умолчанию ACTIVE; `search_terms` до 100 символов; `ad_type` по умолчанию ALL [O] https://developers.facebook.com/docs/graph-api/reference/ads_archive/
- В той же доке: «Ads that did not reach any location in the EU will only return if they are about social issues, elections or politics», из чего следует, что реклама, достигшая ЕС (в т.ч. коммерческая), возвращается [O, но толкование моё].
- EU-поля (по стороннему источнику): `eu_total_reach`, `target_ages`, `target_gender`, `target_locations`, `beneficiary_payers`, `age_country_gender_reach_breakdown`; детальные интересы/lookalike/custom audiences не раскрываются; реклама хранится ~1 год после последнего показа [3P] https://adlibrary.com/posts/eu-dsa-ad-repositories-developers ; нужен verified identity (ID) и токен [3P] (то есть доступ к API через transparency.meta.com требует отдельной регистрации).
- Политическая/социальная реклама в ЕС прекращена с 06.10.2025 [O] occ-2025 ; https://about.fb.com/news/2025/07/ending-political-electoral-and-social-issue-advertising-in-the-eu/
- Вывод: смотреть креативы конкурентов в Латвии через Ad Library (UI) можно; через API можно автоматизировать поиск по названию страницы/ключевым словам с `ad_reached_countries=["LV"]`, но достоверность охвата/таргета по коммерческой рекламе проверить на живом запросе. Конкурентный мониторинг не автоматизировать скрейпингом (нарушает условия).

### 5.3 Creative insights

Сторонний анализ: по уровню `ad` + breakdown `publisher_platform/platform_position` + видео-метрики. Отдельного официального «Creative Insights API» в прочитанных источниках не обнаружено; не исключено, что есть Ads Manager «Creative reporting» без API. Неясно.

---

## 6. ЕС / GDPR / DSA, особые категории, health

### 6.1 ЕС: таргетинг и персонализация

- DMA: 08.12.2025 Meta обязалась предложить пользователям ЕС вариант «меньше персональных данных, менее персонализированная реклама»; показ с января 2026 [O] https://digital-markets-act.ec.europa.eu/meta-commits-give-eu-users-choice-personalised-ads-under-digital-markets-act-2025-12-08_en . Влияние на рекламодателей официально не описано: ожидать части аудитории с ограниченной персонализацией, более высокий CPM/CPA и меньше сигналов; проверить по метрикам.
- Таргетинг по чувствительным темам (здоровье, религия, политика и т.д.) убран из detailed targeting (решение с 2022) [3P/O] https://developers.facebook.com/blog/post/2021/12/08/updating-metas-detailed-targeting-options/ (не открывал полностью).
- Несовершеннолетние в ЕС: ограничения на таргетинг по возрасту и локации [из общих знаний, не подтверждено].
- Политическая реклама в ЕС запрещена с 06.10.2025 (регуляция TTPA) [O]; к вашим бизнесам не относится, но объявления про общественные темы нельзя.
- GDPR при использовании Pixel/CAPI в Латвии: согласие (cookie consent) нужно перед отправкой событий с идентификаторами; лиды и CRM-данные: договор обработки, минимизация [общие знания, не юридическая консультация]. Для панели: хранить лиды в ЕС-регионе, не передавать в Meta лишние поля (диагнозы/состояние здоровья).

### 6.2 Особые категории рекламы (special_ad_categories)

Список изменений 2025: `FINANCIAL_PRODUCTS_SERVICES` заменил `CREDIT` (14.01.2025); `BRAZIL_REGULATION` (08.12.2025) [O] occ-2025. Здоровье в `special_ad_categories` не входит; кабинет Polar/HomeStory этим не затрагивается (housing/employment/credit нет). Но при выборе неправильной категории объявление отклоняется.

### 6.3 Health / wellness: риски для Polar Recovery Club

Официальные политики Meta:
- Personal attributes: нельзя утверждать или подразумевать личные атрибуты зрителя, в т.ч. здоровье, медицинские состояния, возраст, финансовую уязвимость; примеры запрещённого: «Depression getting you down? Get help now.», «Do you have diabetes?», «Bulimia counseling available» [O] https://transparency.meta.com/policies/ad-standards/objectionable-content/personal-attributes
- Personal health and appearance: нельзя создавать негативное самовосприятие для продвижения здоровья/диет; запрещены before/after для похудения, образ взвешивания на весах, приближенные части тела (пресс), акцент на морщинах; допустимы фитнес-образы и здоровые привычки [O] https://transparency.meta.com/policies/ad-standards/objectionable-content/personal-health-and-appearance
- Страница Health & Wellness (restricted goods) не открылась (отдавала только метаданные): https://transparency.meta.com/policies/ad-standards/restricted-goods-services/health-wellness . Проверить вручную.

Практические формулировки [PRAC, на основе вышеуказанных политик]:
- Не писать: «У вас стресс/бессонница/боли в спине?», «Лечит/излечивает», «избавьтесь от тревожности/депрессии», «сжигает жир», обещания медицинского эффекта, обращение «вы» к состоянию.
- Писать про опыт и услугу: «Контрастные процедуры: купель и сауна в Пиньки. Забронируйте сессию», «Дыхательная практика в группе», «Место для восстановления после тренировок». Описывать продукт, а не проблему зрителя.
- Без «до/после», без демонстрации тела как проблемы, без медицинских обещаний, без ссылок на исследования без источника.
- HomeStory (шторы, химчистка): категория обычная; риск в «до/после» химчистки допустим (это не личное тело), но избегать нереалистичных обещаний и сравнений с конкурентами.
- Ассистент панели должен иметь чек-лист политик и предупреждать перед тем, как владелец публикует/правит текст.
- Meta может ограничить: отклонение объявления, ограничение аккаунта при повторах. Хранить историю отклонений (`ad_review_feedback`, `effective_status`) [поле известно по общим знаниям, проверить].

---

## 7. Практика таргетолога: диагностика и пороги для 5-50 EUR/день

Всё ниже [PRAC]: ориентиры, не официальные правила. Нужны на старте, затем калибровать по истории аккаунтов.

### 7.1 Метрики-диагностика

| Метрика | Формула | Что значит |
|---|---|---|
| Частота (frequency) | impressions / reach | для холодной аудитории в Риге (малая) быстро растёт; >2.5-3 за 7 дней = риск выгорания; >4 = обычно плохо |
| CTR (link) | link clicks / impressions | норма для leadgen/услуг: 0.8-1.5% и выше; <0.6% при росте частоты = креатив устал |
| CPM | spend / impressions x 1000 | в Латвии ориентир ~5-15 EUR; резкий рост на 30%+ при тех же настройках = конкуренция/выгорание/сезон |
| Hook rate | 3-секундные просмотры / показы (`video_play_actions` или аналог) | <25-30% слабый хук; >35-40% хороший |
| Hold rate | ThruPlay (или p25-p50) / 3-сек просмотры | <15-20% слабое удержание |
| CPC (link) | spend / link clicks | вторично, зависит от CPM и CTR |
| CPL / CPA | spend / заявки | главная, но только при достаточном объёме |
| Landing conversion | заявки / клики | ниже 5-8% (лидформа) / 2-4% (сайт) = проблема не в рекламе, а в оффере/странице |

Hook rate/hold rate Meta не отдаёт как готовые поля: считать из видео-метрик Insights (раздел 5.1); точные названия полей проверить.

### 7.2 Минимальные объёмы данных для выводов

- Креатив (CTR/hook): минимум ~1 000-2 000 показов на объявление для предварительного вывода; 5 000+ для уверенного.
- CPL: минимум 20-30 заявок на объявление/ad set для статистического решения; при бюджете 10 EUR/день и CPL 10 EUR это 20-30 дней, так что решения принимать по «стоимость до выбывания», не по заявкам.
- Правило «не отключать при <2-3x целевого CPL потрачено без заявки»: если потрачено ≥2-3x цели без единой заявки (и ≥1 000 показов), кандидат на выключение; ≥3x и CTR ниже нормы = выключать.
- Ranking-метрики (quality/engagement/conversion) только как подсказка; смотреть при ≥500 показов; не отключать только из-за «below average».
- Фаза обучения: до ~3-7 дней / ~50 событий не оценивать.

### 7.3 Решения «масштабировать / улучшить / выключить»

| Решение | Условия [PRAC] | Действие |
|---|---|---|
| Масштабировать | CPL ≤ целевого в течение 5-7 дней, заявок ≥10, частота <2.5, CTR стабилен | +20% бюджета раз в 2-3 дня; дублировать лучший ad set с новым креативом, а не менять обученный |
| Улучшить | CTR высокий, но CPL выше цели (проблема страницы/оффера); либо CTR низкий при нормальном CPM (проблема креатива) | Креатив: новый хук (первые 3 с), заголовок, формат (Reels/Stories); Страница: форма, скорость, цена, обещание |
| Выключить | ≥2-3x целевого CPL без заявок; либо частота >3-4 и CTR упал >30% от пика; либо ≥7 дней CPL >1.5-2x цели при достаточном объёме | Пауза (после согласования); заменить новым креативом |
| Ждать | <3 дней или <1 000 показов или идёт обучение | Не трогать |
| Проверить технику | показы есть, кликов много, заявок 0 | сломан пиксель/форма/вебхук, расхождение с CRM |

### 7.4 Типичные ошибки малых бюджетов

- Слишком много ad set/объявлений на 10 EUR/день: дробление, нет данных; держать 1 кампанию, 1-2 ad set, 3-4 креатива.
- Менять бюджет/креативы каждый день (сброс обучения).
- Оптимизировать на клики/трафик вместо заявок; в Лат/Рус аудитории проверять язык креатива (LV/RU/EN) и язык формы.
- Радиус слишком маленький/большой для Риги и Пиньки; не исключены уже клиенты.
- Не вести учёт реальных броней/продаж, оценивать по «результатам» Meta.
- Игнорировать сезонность (Polar: зима/пик; HomeStory: перед сезоном штор), праздники.
- Оценивать по дневной динамике при шуме малой выборки: использовать окна 3-7 дней.
- Использовать запрещённые формулировки здоровья (раздел 6.3) и получать отклонения.

---

## 8. Неясно / проверить на живом аккаунте

1. Кому принадлежат рекламные кабинеты Polar и HomeStory (какой business portfolio) и нужен ли App Review/Full Access для приложения владельца панели; нужна ли Business Verification для чтения Insights (разные страницы Meta говорят по-разному).
2. Фактический срок жизни System User token (60 дней или бессрочный) при генерации в текущем Business Settings.
3. Список прав: нужны ли `business_management`, `pages_show_list`, `pages_read_engagement`, `pages_manage_ads` для связки лидов и чтения рекламы.
4. Реально ли в вашем App Dashboard стоит Limited Access и какие в «Allowed usage» требуются пороги (500/15% или 1500/10%).
5. Существование и название полей: `quality_ranking`, `engagement_rate_ranking`, `conversion_rate_ranking`, `video_thruplay_watched_actions`, `cost_per_thruplay`; точные поля для hook/hold rate.
6. Выпущена ли v27.0 официально (в доке пример v27.0; подтверждение только 3P).
7. Ads MCP server от Meta: статус, права, возможность использовать вместо/вместе с собственной интеграцией.
8. Learning phase: официальные пороги (50 событий / 7 дней) и список «significant edit» (официальные страницы Business Help не читаются автоматически); также правило про процент изменения бюджета.
9. Ad Library API: что реально возвращает по коммерческой рекламе в LV (охват, таргет), условия доступа/верификации, лимиты.
10. Влияние DMA-опции «менее персонализированная реклама» (с января 2026) на Insights и стоимость лида в Латвии.
11. Политика Health & Wellness (restricted goods) не открылась; нужно прочитать целиком и пройтись по реальным креативам Polar Recovery (холодная купель/дыхание: вероятен риск «медицинских» заявлений).
12. Advantage+ campaigns в API: точные поля/структура (`advantage_state_info`, automation flags) по официальной доке https://developers.facebook.com/docs/marketing-api/advantage-campaigns/ не прочитана.
13. Автоматические «Advantage+ creative enhancements» и их управление по API.
14. GDPR: юридическая проверка согласия (consent) для Pixel/CAPI и хранения лидов; здесь нет юридической оценки.
15. Click-to-WhatsApp/Messenger рекламу и учёт звонков для HomeStory не исследовал.

---

## 9. Что это значит для архитектуры кабинета (кратко)

- Слой данных: серверный синк Insights (ad level, по дням, 28 дней назад) в свою БД; breakdowns отдельной таблицей; хранение истории самостоятельно.
- Слой заявок: `lead_id`/UTM/`fbclid` в каждой заявке; join по ad_id для CPL/CPA/ROAS.
- Слой управления: действия `pause/resume/budget` как «предложения» (proposal) с подтверждением владельца, журнал изменений, предупреждение о сбросе обучения, ограничение частоты правок; запись только status и budget.
- ИИ-ассистент: получает агрегаты и пороги (раздел 7), выдаёт диагноз «что работает/не работает/почему/что сделать», проверяет формулировки по политикам (раздел 6.3), не принимает решения при малой выборке («мало данных»).
- Версия API: зафиксировать (напр. v25.0 или v26.0), раз в квартал проверять changelog: https://developers.facebook.com/documentation/ads-commerce/marketing-api/marketing-api-changelog
