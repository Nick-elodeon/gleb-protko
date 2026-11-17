# Аудит кода: текущее состояние перед вкладкой «Маркетинг» (пул материалов, рекламный кабинет Meta/Google, ИИ-ассистент, сканер конкурентов, антискликивание)

Дата аудита: 2026-11-17. Репозиторий `/home/claude/gp/app` (не git-репозиторий; версия по `docs/council/review-wave5b.md`: коммит a15f391 + правки). Только чтение: код не менялся, сервер, миграции, тесты не запускались, `.env*` не читались.
Стек: Next 15 App Router, TS, Drizzle/Postgres, pg-boss (`src/worker/index.ts`), интерфейс по-русски. Миграции `drizzle/0000..0015` (контент: 0010, 0011, 0012 видео, 0013 редактор). В `tests/` 95 файлов.

---

## 0. Главное одной страницей

1. Раздел «Маркетинг» уже существует: пункт меню `marketing` (href `/content`, match `/content /campaigns /ads /feedback`) в `src/components/nav-config.ts` + вкладки `SECTIONS[marketing]` (Контент, Рассылки, Реклама, Отзывы). Внутри «Контент» 10 вкладок (`CONTENT_TABS`), внутри «Реклама» 4 (`ADS_TABS`). Новая вкладка встраивается в эти массивы (за флагом), а не создаётся с нуля.
2. Реклама сейчас строго read-only и без API-подключения: ввод только CSV/вручную, синхронизация по ad-уровню не реализована; кампании-уровень (`syncMetaAds`) работает только от токена из env (`META_ADS_ACCESS_TOKEN` или `IG_ACCESS_TOKEN`). Google Ads в коде нет вообще (ни OAuth, ни схемы, ни UI, ни зависимостей).
3. Не существует ни одного «действия над рекламой» (пауза, бюджет, отключение). Нет approval-вида для рекламных действий, нет процесса Автопилота для рекламных защитных действий. Это самое большое «белое пятно» для функции автоотключения.
4. Пул материалов фактически есть как `assets` + `/content/studio`, но без бренда, без владельца-бизнеса, без индекса по тегам, с неочевидной политикой приватности (см. раздел 2.4: найдены реальные расхождения с декларируемой политикой C0–C4).
5. Интеграции Google Drive нет (ноль кода). Telegram-бот есть и принимает фото/видео/голос в студию.
6. Сканера ключевых слов конкурентов нет. Есть: `brand.competitors` (список Instagram-ников для трендов), подсказки поиска (`fetchSuggestions`), SEO-аудит собственного сайта (`src/lib/seo`), `safeFetch`.
7. Безопасностная база сильная и должна переиспользоваться (раздел 5): approvals («Решения»), уровни Автопилота, шлюз ИИ с бюджетом до вызова, `encrypt()`/`tokenKid`, `redact()`, `mutate()` аудит, `safeFetch`, `rate_limits`, step-up.

---

## 1. Что уже есть и работает, по подсистемам

### 1.1 Навигация и права
- `src/components/nav-config.ts`: `NAV_GROUPS` (marketing в группе «Клиенты и деньги»), `SECTIONS` (панель вкладок поверх URL), `CONTENT_TABS`/`ADS_TABS` типа `FlaggedTab {href,label,flag?,match?}` и `visibleTabs(tabs, features)`. Подписи вкладок рисуют `src/components/content/tabs.tsx`, `src/components/ads/tabs.tsx`; обёртки: `src/app/(app)/content/layout.tsx` и `src/app/(app)/ads/layout.tsx` (оба `guardNav("marketing")`, `loadFeatureFlags()`).
- Права: `src/lib/auth/can.ts`, `MATRIX` по ролям owner/manager/staff/viewer; действия `content.write` (owner, manager, SMM), `content.publish`, `content.lesson`, `content.connect` (только owner + step-up), `ads.read`/`ads.analyze` (owner, manager; SMM рекламу не видит), `seo.run` (с SMM), `ai.settings`, `integration.manage` (owner). Тест `tests/wave0.test.ts` падает, если у действия нет строки в матрице. Новое действие = одна строка во всех ролях.
- Флаги: `src/lib/auth/flags.ts` (`FEATURE_DEFAULTS`, кэш 60 с, хранение в `settings.key='features'`). Все контентные флаги включены; `content.remix` и `content.shared_lessons` выключены. Рекламные: единственный `ads.analysis`.
- Бейдж пункта «Маркетинг» = `approvals` (число решений на согласовании).

### 1.2 Контент `/content/**` (`src/app/(app)/content`)
Страницы: `calendar`, `plan`, `studio` (+ `carousel-form.tsx`), `library`, `knowledge`, `trends`, `video` (+ `[id]` монтажный редактор), `queue`, `seo`, `approvals`, `posts`, `posts/[id]` (+ `editor` слоёв, `carousel-panel.tsx`). API: `src/app/api/content/{brand,carousel,catalog,connections,deliveries,editor,estimate,knowledge,library,plan,posts,research,trends,voice}`.
- Студия (`studio/page.tsx` + `studio.tsx`): выбор материалов из пула → формат/язык/бриф → `POST /api/posts` (`createPost` в `src/lib/posts.ts`) → генерация. Режим карусели v2 за флагом `content.carousel` (`generateCarousel` в `src/lib/content/carousel/pipeline.ts`).
- Карусель (`src/lib/content/carousel/*`): `composer.ts` (агент композиции), `pipeline.ts`, `build.ts`, `render.ts`, `versions.ts` (версии `post_versions`), `images.ts` (картинки Gemini), `brand.ts`, `catalog.ts`+`catalog-parse.ts` (обход каталога сайта), `research.ts` (страница товара), `knowledge.ts`, `checks.ts`/`guard.ts` (стоп-проверки), `estimate.ts` (оценка стоимости), `export.ts`. Чистое ядро: `src/lib/content-core/*` (композиция, пресеты, quality gate, линт слайдов, сезоны, тренды, `ads-insights.ts`).
- Редактор слайда (`src/lib/content/editor/*`): слои v2, шрифты (`font-store.ts`), свои фото (`photo-store.ts`, таблица `brand_photos`), сигналы/уроки дизайна (`signals.ts`, `design_lessons`), `guard.ts` (rate-limit на редактор).
- План/библиотека/тренды/знания (`src/lib/content/d/*`): `plan.ts`/`plan-run.ts` (`content_ideas`, `plan_runs`, approval `content.plan`), `library.ts` (теги постов, избранное, bulk), `trends.ts` (Google Trends RSS, Википедия, подсказки поиска, YouTube при ключе, вирусные видео по ссылкам), `knowledge.ts`.
- Публикация (`src/lib/content/publish/*`): `deliveries.ts` (`publication_deliveries`, захват, идемпотентность `request_key`/`request_hash`, статус `unknown` без автоповтора, восстановление зависших), `adapters.ts` (Instagram/Facebook/Threads, `setAdapterOverride` для тестов), `limits.ts` (лимиты сетей по документации Meta), `meta-http.ts` (`metaCall`), `oauth.ts`, `connections.ts`, `maintenance.ts` (раз в минуту из worker), `queue-view.ts`, `package.ts`+`zip.ts` (ручной пакет), `redact.ts`, `rules.ts`. Общий путь `post.publish` через `approvePost` (`src/lib/posts.ts`) и approvals.
- Telegram-превью поста: у `posts` есть `telegram_chat_id`/`telegram_message_id`; кнопки `pub/slot/edit/regen/rej` в `src/lib/bot.ts` (`handleCallback`).

### 1.3 Реклама `/ads/**` и `src/lib/ads/**`
- Страницы: `/ads` (обзор), `/ads/ads` (объявления), `/ads/analysis`, `/ads/history`. API: `src/app/api/ads/{import,analysis,activity,assign,lessons}` с общей `adsSession()` (`ads.read`/`ads.analyze` + флаг `ads.analysis`, иначе 404).
- Код: `core.ts` (чистые формулы: `buildReport`, `toInsight`, `verdictOf`, `analyzeByRules`, `halves`, `backtest`, `windowsAround`; формулы и пороги из `content-core/ads-insights.ts`: расход ≥ 30, ≥ 3 результатов, частота ≥ 4), `data.ts` (`loadAdReport`, `adScope`, `assignCampaign`, `freshness`, `adsDaySummary`), `import.ts` (`parseAdsCsv`, `normalizeRow`, `importAdRows`), `analysis.ts` (агент `ads_analyst`, `startAnalysis`/`executeAnalysis`/`cancelAnalysis`, гипотезы → approval `ads.hypothesis` → Лаборатория), `history.ts` (`addActivity`, `runBacktest`, `proposeLesson`).
- Подробности модели данных и заглушек: раздел 3.

### 1.4 SEO `src/lib/seo/**`, `/content/seo`
Краулер собственного сайта бренда: `crawl.ts` (до 50 страниц, 45 с, один origin, robots.txt, только `safeFetch`), `html.ts`, `robots.ts`, `runs.ts` (`startSeoAudit`, `executeSeoAudit`, `seoView` с диффом с прошлым запуском, `seoCsv`), таблица `seo_audit_runs`. Отчёт строит `content-core/seo-audit-report.ts`. Правило Автопилота `seo.weekly_audit` (выключено). Это не сканер ключевых слов конкурентов.

### 1.5 Лаборатория `src/lib/lab/**`
Идеи/гипотезы/эксперименты (`entity-def.ts`, `experiments.ts`, `verdict.ts`, `measure.ts`, `metrics.ts`, `reports.ts`, `board.ts`), метрики из каталога `src/lib/metrics/registry.ts` (в т.ч. `polar.ads_spend`, `hs.ads_spend`, `*.ads_leads`, `*.ads_cpl`), контент-A/B (`content-ab.ts`, `content-ab-core.ts`). Реклама подключена: `runAdsHypothesis` создаёт `lab_items` (идея + эксперимент с метрикой CPL).

### 1.6 ИИ `src/lib/ai/**`
Шлюз (`gateway.ts`, 679 строк), агентный фреймворк (`define-agent.ts`, `run-agent.ts`, `manual.ts` — ручной двойник каждого шага), конфиг (`config.ts`: ключи Anthropic и Gemini зашифрованы, пауза, бюджет, лимиты картинок/голоса), `classes.ts` (C0–C4), `mask.ts` (маскирование PII), `untrusted.ts` (недоверенный текст), `pricing.ts`, `gemini-client.ts`, `client.ts`, `dashboard.ts`, `legacy.ts` (describeImage, generatePost, summarizeWeek), `agents/` (daily_brief, montage_planner, receipt_reader). Агенты вне папки: `ads_analyst` (`src/lib/ads/analysis.ts`), композитор карусели, `inbound_triage`, `quote_drafter`, `thread_summary`, `profile_extractor`, `measure_parser` (`src/lib/messaging/*`), Джарвис `assistant` (`src/lib/assistant.ts`; инструменты `get_stats`, `list_upcoming`, `create_content`, `add_hypothesis`, `weekly_report`; нет ни одного исполняющего инструмента). Экран «Автопилот → ИИ и бюджет»: `src/app/(app)/autopilot/ai`.

### 1.7 Telegram-бот
`src/app/api/telegram/webhook/route.ts` (секрет в заголовке, дедуп `claimTelegramUpdate`), `src/lib/bot.ts` (`handleUpdate`, `handleCallback`), `src/lib/telegram.ts`, `src/lib/tgpult/*` (пульт: `files.ts` «К чему?», `alerts.ts` алерты о сбоях владельцу с кнопками, `approvals.ts`, `digest.ts`, `intent.ts`, `quick.ts`, `vacation.ts`), `src/lib/notify/{index,telegram,fanout,link}.ts` (личные уведомления, тихие часы, привязка чата по коду). Расписания: `botTick` каждые 10 минут (дайджесты 08:00/19:00, понедельник).

### 1.8 Подключения
`src/app/(app)/settings/integrations/page.tsx` → `components/content/connections-panel.tsx`; API `src/app/api/integrations/meta/{start,callback,deauthorize,data-deletion}`, `src/app/api/content/connections/[id]`. Подробности: раздел 4.

### 1.9 Автопилот
`src/lib/autopilot/{catalog,levels,registry,pause,preview,journal}.ts`, страница `/autopilot`, API `src/app/api/autopilot/{level,enabled,pause,preview,retry,text}`. Движок правил: `src/lib/engine/*` (`defineRule`, `runSweeps` раз в минуту, `drainEngine` каждые 2 секунды по `domain_events`). Подробности: раздел 5.

### 1.10 Решения (approvals)
`src/lib/approvals/{service,registry,policy,types,build,describe,views,posts}.ts`, UI `/decisions`, `/content/approvals`, API `src/app/api/approvals/*`. Подробности: раздел 5.

---

## 2. Как материал попадает в студию и чего не хватает для «пула материалов»

### 2.1 Пути входа
| Путь | Код | Что происходит |
|---|---|---|
| Бот → студия | `src/lib/bot.ts` `handleUpdate`, ветка `media` | Только для `studio` (владелец, SMM, `TELEGRAM_ALLOWED_CHAT_IDS`). `tgm.downloadFile` → `ingestBuffer({source:"telegram", userId})` → `enqueue(Q.ingestAsset)`. id складываются в `telegram_sessions.pending_asset_ids` (jsonb), подпись → `pending_brief`. Бот отвечает клавиатурой форматов (`formatKeyboard`: сторис/пост/карусель × lv/ru). Выбор формата → `createPost({assetIds: pendingAssetIds, brief})`, после чего `pending_asset_ids` очищается. Лимит файла 20 МБ (Telegram), больше — на сайт. |
| Бот → «К чему?» | `src/lib/tgpult/files.ts` | Для остальных сотрудников и для не-медиа: прикрепить файл к заказу/сделке/задаче (вложения, приватные `att/`). К студии отношения не имеет. |
| Панель | `studio.tsx` `upload()` → `POST /api/assets` (`src/app/api/assets/route.ts`, `requireSession("editor")`) | `ingestBuffer({source:"web"})` до 500 МБ + `enqueue(Q.ingestAsset)`. |
| Библиотека фото бренда | `src/lib/content/editor/photo-store.ts` `uploadBrandPhoto` (UI `content/knowledge/brand-assets-panel.tsx`, API `src/app/api/content/editor/photos`) | Отдельный поток: приватный `att/`-ассет класса C2 + строка `brand_photos`; 120 фото на бренд, до 15 МБ, EXIF и GPS срезаются перекодированием. |
| Рендеры/ИИ-картинки | `build.ts`, `images.ts` `storePicture` | Появляются в `assets` с `source` = `render`/`ai`/`system`. |

### 2.2 Что делает `ingestAsset` (worker, `src/worker/index.ts`, очередь `Q.ingestAsset`, concurrency 2)
Если `aiReady()`: для изображения `describeImage(buf)` → `assets.description` (1–2 фразы по-русски) и `assets.tags` (до 12); для видео: `transcribe(audioForStt)` → `assets.transcript` + описание кадра `frameFromBuffer`; для аудио только транскрипция. Видео пробуется `probeBuffer` (длительность, размеры) в `ingestBuffer`. Картинки приводятся к JPEG ≤ 4096 px с исправлением ориентации (`sharp`); EXIF при этом отбрасывается как побочный эффект перекодирования, но целенаправленной зачистки GPS нет (она есть только в `photo-store`).

### 2.3 Какие метаданные хранятся
Таблица `assets` (`src/lib/db/schema/activity.ts`): `id, kind(image|video|audio), storage_key, mime, bytes, width, height, duration_sec, source(web|telegram|render|system|ai), original_name, transcript, description, tags jsonb string[], created_by, created_at, visibility(public|private), sha256, data_class(C0..C4, default C2), thumb_key, deleted_at`.
Отдельно: `brand_photos` (`src/lib/db/schema/editor.ts`: `asset_id PK, business, title, has_people, ai_allowed, ai_allowed_by/at, deleted_at`); `post_tags`/`library_tags` — теги ПОСТОВ, не ассетов; `posts.source_asset_ids`; `telegram_sessions.pending_asset_ids`.

Что из запрошенного есть, чего нет:
| Метаданные для пула | Есть? | Где / замечание |
|---|---|---|
| Теги | частично | `assets.tags` (авто от ИИ, без UI редактирования/поиска; `library_tags` относятся к постам) |
| Описание ИИ | да | `assets.description` (только при `aiReady()`; см. 2.4 — отправка в модель без проверки класса) |
| Бизнес/бренд (Polar/HomeStory) | НЕТ в `assets` | только у `brand_photos.business`. Студия показывает ВСЕ публичные ассеты всем, у кого есть доступ к студии (`studio/page.tsx` без фильтра по бизнесу) |
| Класс данных | да, но не рабочий | `data_class` default `C2`; для загрузок через `ingestBuffer` никогда не меняется, при этом `visibility` default `public` (см. 2.4) |
| «Можно показывать ИИ» | только `brand_photos.ai_allowed` | у «пула» студии такого флага нет; шлюз пропускает к модели только `public` + C0/C1 (`AI_ASSET_CLASSES`) |
| Люди на фото | только `brand_photos.has_people` (вручную) | авто-детекции нет; `describeImage` просит упомянуть людей/лица в тексте, но не сохраняет признак |
| Источник | да | `assets.source`; для бота нет chat_id/автора из Telegram (только `created_by`) |
| Дубликаты | нет | `assets.sha256` заполняется только в ИИ-картинках, вложениях и шрифтах, в `ingestBuffer` нет; индекса нет |
| Превью/миниатюра | нет для пула | `thumb_key` заполняют только вложения (`src/lib/activity/files.ts`); студия грузит оригинал |
| Статус обработки/«готов к использованию» | нет | нет понятия «новый / описан / отклонён / использован / устарел» |
| Использование | косвенно | `posts.source_asset_ids`; обратной связи «где использован» нет |
| Права авторства/согласие людей на фото | нет | есть двойное подтверждение только в `setPhotoAiAllowed` |
| Видео-превью/кадры | нет сохранённых | кадр извлекается на лету |
| Google Drive: источник, внешний id, ревизия | нет | кода нет |

### 2.4 Найденные расхождения с политикой данных (важно для пула материалов)
1. **Публичность загрузок студии.** `ingestBuffer` кладёт файлы под ключами `img|vid|aud/<yyyy>/<mm>/<uuid>.<ext>` и `visibility='public'` (по умолчанию). `/api/files/[...key]` (`src/app/api/files/[...key]/route.ts`) отдаёт такие ключи БЕЗ сессии (middleware исключает `/api/files/` из проверки). Защита только непредсказуемым UUID. Всё, что бот принял от сотрудника (в т.ч. фото людей, клиентов, документы-картинки), доступно по прямой ссылке любому, у кого она есть. Для Instagram это сделано намеренно (Meta скачивает по публичной ссылке), но для «пула сырья» это избыточно: сырьё не должно быть публичным до момента публикации.
2. **Автоописание уходит во внешнюю модель без проверки класса.** `describeImage` (`src/lib/ai/legacy.ts`) вызывает `callModel` с `dataClasses:["C0"]` и инлайн base64-картинкой (`imageForClaude`). Проверка класса ассета (`loadAiImages`, только `public` + C0/C1) применяется лишь к `imageAssetIds`; для инлайн-картинок Anthropic шлюз класс не проверяет (для Gemini такие картинки запрещены). `ingestAsset` в worker вызывает `describeImage` для КАЖДОЙ загрузки (в т.ч. с `data_class='C2'` по умолчанию, в т.ч. фото людей, кадры видео) при наличии ключа. Это противоречит `src/lib/ai/classes.ts` (C3: «photos of people — never», C2 только маскированно) и тексту `photo-store.ts` («C2 никогда не уходит»). Для нового пула материалов с людьми это блокер или обязательная правка: решение «можно ли слать ИИ» должно приниматься до первого вызова, а не после.
3. **Нет бизнес-скоупа на ассетах.** Студия и `/api/assets` показывают общий пул независимо от `session.businesses`. Для пользователя только одного бренда это утечка материалов другого бренда.
4. **Состояние Telegram-пула нестойкое.** `telegram_sessions.pending_asset_ids` — одна «текущая подборка» на чат; кнопка «Сбросить материалы» и выбор формата очищают её. Ассеты остаются в `assets`, но «пул» как сущность с жизненным циклом отсутствует. Нет: подписи/тега на файл (подпись общая на группу и склеивается в `pending_brief`), выбора бренда, подтверждения «это можно ИИ/публично», отмены загрузки.
5. **Ограничения бота:** файл > 20 МБ отклоняется (`MAX_BOT_DOWNLOAD`); HEIC «как документ» не читается (`ingestBuffer` просит «фото», а не «файл»); `m.document` принимается только `image/*`, `video/*`.
6. **Дублирование потоков.** Три «хранилища фото»: `assets` (студия), `brand_photos` (редактор слайда), вложения `att/` (CRM). Слайду нельзя поставить фон из `att/` (`setSlideBackground`: только `public` + C0–C2), то есть библиотека бренда и пул студии — разные миры.

### 2.5 Чего не хватает для «пула материалов» на первом шаге (минимальный набор)
- Таблица/колонки пула: бизнес, источник (telegram/drive/web), внешний id (Drive file id, Telegram file_unique_id), автор, статус (`new|described|approved|rejected|used|archived`), `ai_allowed`, `has_people`/`people_consent`, класс данных, sha256 (дедуп), миниатюра, теги (редактируемые), заметка/контекст от человека, время съёмки (EXIF до зачистки), геометка (удалять).
- Политика по умолчанию: приватное хранение сырья (`att/`-подобные ключи, выдача через `/api/attachments`-подобный защищённый маршрут), публичная копия создаётся только при публикации. Автоописание только после явного «можно ИИ» (или только для безлюдных, определённых человеком).
- Работа бота: выбор бренда в диалоге, тег/подпись на каждый файл, кнопка «Только внутри / можно ИИ / есть люди», ответ «принято N, дубликат M».
- Скоуп по `session.businesses` во всех выборках пула.
- Источник Google Drive: OAuth (readonly), выбор папки, инкрементальная синхронизация (`changes`), импорт через тот же `ingest`-конвейер (см. раздел 4).
- Индексы и пагинация: в студии `limit` на выборку и отсутствие поиска по тегам/описанию (`assets.tags` без GIN-индекса).

---

## 3. Реклама: данные, импорт, анализ, история, заглушки

### 3.1 Модель данных (`src/lib/db/schema/content-foundation.ts`, строки 326–420; уровень кампании в `metrics.ts`)
| Таблица | Назначение | Ключевые поля / индексы |
|---|---|---|
| `ads_ad_daily` | суточные метрики уровня объявления | `business?`, `date`, `account_id` (всегда `'manual'` при ручном импорте), `campaign_id/name`, `adset_id`, `ad_id/name`, `creative_name` (= название группы), `spend_cents`, `currency`, `impressions`, `reach`, `clicks`, `purchases`, `purchase_value_cents`, `leads`, `frequency`, `synced_at`; уникальный `(ad_id, date)`, индекс по `date` |
| `ads_activity` | журнал изменений в кабинете | `category` (budget/creative/audience/placement/bid/schedule/status/other), `event_type`, `object_type/id/name`, `data jsonb`, `occurred_at`; уникальный `(account_id, external_id)` где `external_id` не пуст (готово под синхронизацию) |
| `ads_analysis_runs` | запуск анализа | `period_from/to`, `status` (queued/running/done/failed/cancelled/manual), `progress`, `result jsonb`, `ai_run_id`, `lab_item_id`, `dedupe_key` (уникальный частичный) |
| `ads_backtests` | до/после по записи журнала | окна before/after, `metrics jsonb`, `verdict` (better/worse/unclear/too_little_data) |
| `ads_lessons` | уроки по рекламе | СОЗДАНА, НО НИКЕМ НЕ ИСПОЛЬЗУЕТСЯ: `history.ts` пишет уроки рекламы в `design_lessons` с `area='ads'` (см. 6, долг) |
| `ad_insights_daily` (`metrics.ts`) | СТАРЫЙ отчёт уровня кампании от `syncMetaAds` | `id = "<day>:<campaignId>"`, `spend numeric`, `impressions`, `reach`, `clicks`, `leads`, `messages`, `raw jsonb`, `business` default `polar` |
Мультибренд: `business` nullable в `ads_*`; «нераспределённые» кампании видят только пользователи с обоими брендами (`adScope`, `assignCampaign`: назначение бренда вручную, владелец/управляющий с двумя брендами).

### 3.2 Ввод данных
- **CSV из Ads Manager**: `parseAdsCsv` (`src/lib/ads/import.ts`): синонимы столбцов EN/RU/LV, парсинг чисел «1 234,56»/«1,234.56», даты ISO и дд.мм.гггг, до 5 МБ и 20 000 строк, кодировки через `lib/csv`, строка «Итого» пропускается, проверки (дата не в будущем и не старше ~2 лет, расход ≤ 10 млн), стабильные id для строк без id (`hashId`, sha1 от названий). Запись `importAdRows` партиями по 500, идемпотентно по `(ad_id, date)`; бренд, назначенный человеком, не затирается; чужой бренд не перезаписывается (review-5b: `setWhere`, счётчик `conflicts`).
- **Ручная строка**: `POST /api/ads/import` JSON `{business,row}` → `normalizeRow`. UI: `src/components/ads/import-form.tsx` (есть предпросмотр `preview=1`).
- **Ручной журнал изменений**: `addActivity` + `src/components/ads/activity-form.tsx`.
- **Кампании от токена**: `syncMetaAds` (`src/lib/sync.ts`) через Graph insights `level=campaign` → `ad_insights_daily`; расписание `Q.syncAds` в 06:30. Токен берётся из env: `META_ADS_ACCESS_TOKEN` или `IG_ACCESS_TOKEN`; кабинеты `META_ADS_ACCOUNT_ID` (Polar) и `META_ADS_ACCOUNT_ID_HOMESTORY`. `integrationStatus().metaAds` включает UI таблицы кампаний на `/ads`. Токен НЕ в БД и НЕ шифруется приложением (лежит в переменных окружения).

### 3.3 Анализ ИИ, гипотезы, история
- Анализ: `startAnalysis` (advisory lock, дедуп по `ads:<business>:<days>:<date>`, повторный клик возвращает существующий) → pg-boss `Q.adsAnalysis` → `executeAnalysis`: сначала `analyzeByRules` (без модели; при расходе < 30 или периоде < 7 дней модель не вызывается совсем, «мало данных»), затем `runAgent("ads_analyst")` (tier main, `feature:"ads"`, контекст: агрегаты C1 + недоверенный текст названий кампаний). Валидатор отсекает числа, которых нет в фактах (`validate`: `numberSet`), и гипотезы без окон «до/после». Без ключа/бюджета/при паузе → `status='manual'`, задача «Разобрать рекламу вручную» (форма из zod-схемы выхода), результат человека проходит те же проверки.
- Гипотезы: до 3, каждая с окнами сравнения; `requestHypotheses` → approval `ads.hypothesis` (`CONTENT_KINDS`) → «В Лабораторию» (`runAdsHypothesis`): `createIdea` + `createExperiment` с метрикой `polar.ads_cpl`/`hs.ads_cpl`. Рекламный кабинет не меняется (в `checks` approval это зафиксировано).
- История: `listActivity`, `runBacktest` (окна ±7 дней, вердикт better/worse/unclear/too_little_data), `proposeLesson` (только better/worse → approval `content.lesson`, владелец включает; уроки идут в `design_lessons` area `ads`).
- Автопилот: `ads.weekly_analysis` (понедельник после 08:00, уровень ≤ 2, выключено), `ads.stale_data` (нет строк 4 дня → задача «Загрузить отчёт Meta», ≤ 1) в `src/lib/content/f/rules.ts`.
- Метрики дня: `adsDaySummary` (`data.ts`) отдаёт метрикам Лаборатории расход/заявки: объявления в приоритете, иначе кампании (чтобы не считать дважды). Лиды Meta lead-forms → CRM-сделки: `src/lib/crm/webhooks.ts` (`meta_lead`).

### 3.4 Что заглушено из-за отсутствия токена Meta
- F1 (DEFERRED): автозагрузка рекламы уровня объявления (`ads_read`): нет кода; `ads_ad_daily.account_id` всегда `'manual'`; ночной синк на уровне ad в Q-очереди не заведён (F3).
- Журнал изменений от Meta (`ads_activity.external_id`): колонка и индекс есть, источника нет.
- `TokenDeferred` на `/ads` (`components/ads/report.tsx`) показывает «токен отложен».
- Старый путь `syncMetaAds` работает от токена env; без него вкладка «Кампании» на `/ads` скрыта (`NotConnected`).
- Meta OAuth (FB/IG/Threads) построен для ПУБЛИКАЦИИ (scopes: `pages_show_list, pages_read_engagement, pages_manage_posts, instagram_basic, instagram_content_publish`), `ads_read`/`ads_management`/`business_management` в запрос не включены; живой проверки не было ни разу (DEFERRED №13: нет Meta-приложения, App Review).
- Нет синхронизации креативов (миниатюры), бюджетов, статусов объектов, аудиторий, плейсментов, ставок, расписаний; нет сопоставления «объявление ↔ материал пула ↔ пост».

### 3.5 Google Ads
В коде отсутствует полностью: нет упоминаний Google Ads, `googleapis`, OAuth Google, схем, UI; в `package.json` нет Google-библиотек; `safe-fetch.ts` блокирует `generativelanguage.googleapis.com`/`aiplatform.googleapis.com` как хосты моделей (остальное `*.googleapis.com` не заблокировано; YouTube Data API вызывается в `content/d/trends.ts` по ключу). `settings-defaults.ts`/feedback содержат только ссылки на Google-отзывы.

---

## 4. Подключения и OAuth: что переиспользуемо

### 4.1 Устройство
- Таблица `social_connections` (`content-foundation.ts`): `business, channel(instagram|facebook|threads), external_id, username, token_cipher, token_kid, token_expires_at, scopes jsonb, meta jsonb ({metaUid}), health(ok|expiring|broken|unknown), health_checked_at, status(active|revoked|pending), connected_by, approval_id, revoked_at`; уникальный `(channel, external_id)`. Старый `ig_account` (одна запись, `access_token_enc`) остаётся запасным путём.
- Шифрование: `src/lib/crypto.ts` AES-256-GCM (`encrypt`/`decrypt`, формат base64(iv|tag|ct)); ключ = sha256(`ENCRYPTION_KEY ?? AUTH_SECRET`); отпечаток ключа `currentKid()` в `ai/config.ts` (`k1:<8 hex>`). `tokenOf()` бросает `TokenUnreadable` при несовпадении kid. Токен расшифровывается только в памяти на один вызов, в браузер уходит `ConnectionView` (`toView`) без секретов.
- OAuth Meta (`publish/oauth.ts`): `signState` (HMAC от AUTH_SECRET, TTL 15 мин, nonce в cookie `gp_oauth_n`, `timingSafeEqual`), `authUrl`, `completeOAuth` → `completeMeta` (код → short → long-lived → `debug_token` scopes → `me/accounts` page-токены + привязанный IG) → `saveConnection(status:'pending')`. Привязка к бренду только явным `bindCandidate` или approval `content.connect`. `revokeConnection` удаляет токен немедленно и отменяет queued-доставки. Deauthorize/data-deletion колбэки с проверкой `signed_request` (HMAC), `revokeByMetaUser`.
- Маршруты: `start` требует `stepUpSatisfied` (`src/lib/auth/totp.ts`) и `content.connect`; `callback`, `deauthorize`, `data-deletion` открыты без сессии (в `PUBLIC` middleware).
- Здоровье/обновление: `checkHealth`, `refreshConnection`, `maintainConnections` (раз в минуту из `publishMaintenance`: обновление за 14 дней до срока, проверка раз в сутки, пометка expired). Статусы для UI: `connectionState` (connected/expiring/expired/broken/revoked/pending).
- Meta HTTP: `meta-http.ts` `metaCall` (токен в query/body, таймаут 60 с, `redact` ошибок, `setMetaFetch` для тестов, `waitFor` для контейнеров). Версия Graph из `META_GRAPH_VERSION` (по умолчанию `v25.0`).
- Сеть и секреты в env: `META_APP_ID`, `META_APP_SECRET`, `THREADS_APP_ID/SECRET`, `META_WEBHOOK_VERIFY_TOKEN`, `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `YOUTUBE_API_KEY`; ключи Anthropic/Gemini владелец вводит в UI и они хранятся `encrypt()` в `ai_config` (+ `*_hint` последние 4 символа).

### 4.2 Что переиспользовать для Meta Marketing API (`ads_read`, потом `ads_management`)
- Таблица и сервисы `social_connections` расширяются вместо новой: добавить `channel='meta_ads'` (в `SocialChannel` и `NETWORKS`/`PUBLISH_SCOPES`-аналог `ADS_SCOPES`), либо отдельная `ad_connections` с тем же шаблоном (cipher+kid+health+status+approval_id). `completeMeta` уже получает user-токен long-lived и `debug_token`; для рекламы нужен тот же поток с другими scopes (`ads_read`, `business_management`, затем `ads_management` отдельным согласованием) и вызов `me/adaccounts` (id, name, currency, timezone, account_status).
- Важное: токен страницы (`me/accounts`) для Marketing API не годится (отмечено в SOCIAL-ASSIST-PORT §5F); нужен токен пользователя/системного пользователя Business Manager. В `completeMeta` user-токен получается, но не сохраняется (хранятся только page-токены): это надо изменить для рекламы (хранить user long-lived, срок ~60 дней, обновление `fb_exchange_token`).
- `metaCall`, `redact`, `signState/verifyState`, `bindCandidate`/`revokeConnection`/`maintainConnections` (расписание и health) и `content.connect` + step-up работают без изменений; нужен `AdAdapter` по образцу `PublishAdapter` (`types.ts`) с `setAdapterOverride`-подобной подменой для тестов.
- Rate limit Meta Marketing API (BUC, заголовок `x-business-use-case-usage`) в `metaCall` не разбирается: нужно добавить (сейчас только `is_transient`).
- Сменить способ получения токена для синка: убрать `META_ADS_ACCESS_TOKEN` из env в пользу зашифрованного соединения (`syncMetaAds` читает env).

### 4.3 Что переиспользовать для Google (Drive и Google Ads)
Прямого кода нет. Переиспользуется шаблон:
- `signState/verifyState`, cookie-nonce, роут `start` со step-up, `callback` в `PUBLIC`-списке middleware (добавить `/api/integrations/google/callback` в `PUBLIC` в `src/middleware.ts`), хранение `encrypt()` + `kid`, `connectionState`/`maintainConnections` (refresh-токены Google не истекают по сроку, но отзываются; нужен health через `tokeninfo`/простой запрос), UI `connections-panel.tsx`.
- Отличия, которые надо учесть: у Google Drive/Ads хранится refresh-токен (долгоживущий, самый чувствительный секрет: C4), access-токены короткие (кэш в памяти, не в БД); scope Drive `drive.readonly` (или `drive.file` через Picker) и Google Ads `https://www.googleapis.com/auth/adwords` вместе с developer token (отдельная заявка в Google, базовый/стандартный уровень доступа; без него API не отвечает) и `login-customer-id` для менеджерских аккаунтов; Google Ads API работает через REST/gRPC (`googleAds:searchStream`), все хосты фиксированные, поэтому `safeFetch` не нужен, но нужен общий HTTP-слой по образцу `meta-http.ts` с `redact` для `refresh_token`/`client_secret` (расширить `PATTERNS` в `publish/redact.ts`: сейчас нет `refresh_token` в JSON-виде и Google-токенов `ya29.`/`1//`).
- Совет: добавить в `safe-fetch.ts` защитный список (`MODEL_HOSTS`) не нужно; но если Drive-ссылки приходят от человека (папка по URL), парсить только id папки, не выполнять запросы по произвольным URL.

---

## 5. Механизмы безопасности, которые новая система обязана переиспользовать

| Механизм | Где | Как использовать в «Маркетинге» |
|---|---|---|
| **Approvals («Решения»)** | `src/lib/approvals/service.ts` (`requestApproval`, `decideApproval`, пакетное «Утвердить зелёные», `sweepApprovals`), `registry.ts` (`registerKind`, `KindSpec{label,primary,group,editable,telegramButtons,version,run}`), `policy.ts` (`canDecide`, пороги `approvals` в settings, делегат на отпуск), `types.ts` (`KNOWN_KINDS`) | Любое действие наружу (публикация поста, изменение бюджета, пауза/запуск кампании, смена аудитории) = новый вид `ads.*`/`marketing.*` с `run`, `version` (отпечаток объекта; «Устарел» блокирует исполнение), `dedupeKey`, `risk`, `amountCents`, `reversible`. Автор не утверждает свой запрос; менеджер ограничен `approveLimitCents`. Решение выполняется вне транзакции решения, после окна отмены пакета. Нужно: вид с `telegramButtons` для срочных алертов, но без пакетного одобрения денежных действий |
| **Уровни Автопилота У0–У4** | `src/lib/autopilot/{levels,catalog,registry}.ts`, `src/lib/engine/*` (`defineRule({key,defaultLevel,maxLevel,sweep,runHit})`) | Каждое автоматическое действие = процесс каталога с `maxLevel` (потолок) и `ceilingWhy`; правила стартуют выключенными (DEFERRED №11). Для «автоотключения при скликивании» нужен процесс с `maxLevel: 4` ТОЛЬКО для защитного действия «поставить на паузу» (обратимо), а «увеличить бюджет/запустить» потолок 3 («спросить меня»). Сейчас в каталоге группа «Реклама» (`PROCESS_GROUPS`) уже есть; нет ни одного процесса, меняющего кабинет |
| **Пауза всех исходящих** | `src/lib/autopilot/pause.ts` (`isOutboundPaused`), право `automation.pause` | Это пауза СООБЩЕНИЙ клиентам. Для рекламы нужна отдельная «аварийная кнопка» (глобальная блокировка мутаций кабинета) по тому же шаблону (ключ в `settings`, аудит, проверка в одном месте) |
| **Бюджет ИИ и политика шлюза** | `src/lib/ai/gateway.ts` (`checkPolicy`, `reserve` под advisory-lock: резерв `reserved_cents` до вызова, `ai_runs` до запроса), `config.ts` (`monthlyCents` по умолчанию 2000 ц = 20 €, `alertPercent`, пауза ИИ, `agent_settings.monthly_cents` на агента) | Все новые ИИ-вызовы (ассистент кабинета, генерация постов, анализ конкурентов) только через `defineAgent`+`runAgent`/`callModel` (тест `tests/ai-providers.test.ts` требует, чтобы SDK импортировался только из `src/lib/ai`). Поле `feature` в `ai_runs` (расходы по фичам) заведено: добавить значения (`marketing`, `ads_assistant`, `competitors`). Бюджет по умолчанию 20 €/мес — для ассистента с длинным контекстом кабинета мал, это настройка владельца. Ручной двойник: каждый агент обязан иметь `humanForm` или `manualStep:false` с детерминированным фолбэком |
| **Классы данных C0–C4, маскирование, недоверенный текст** | `src/lib/ai/classes.ts` (`scanForForbidden`, `AI_FIELD_CLASS`), `mask.ts` (`Masker`: email, телефон, IBAN, карта, адрес, @ник, имена), `untrusted.ts`/`UNTRUSTED_RULE` (читатель ≠ исполнитель: агент, читающий недоверенный текст, получает только инструмент вывода) | Названия кампаний, объявлений, тексты конкурентов, подписи пользователей — недоверенный текст. Ассистент, который «управляет» кабинетом, НЕ должен читать недоверенный текст и одновременно иметь исполняющие инструменты (правило шлюза это принудительно запрещает). Любые исполняющие действия только через approval |
| **Шифрование секретов** | `src/lib/crypto.ts`, `currentKid()`, `social_connections.token_cipher/token_kid`, `ai_config.*_cipher` | Все новые токены (Google refresh, Meta user, Telegram-бот при необходимости) только так; расшифровка в памяти на один вызов; в браузер — только hint «…последние 4» |
| **Redaction** | `src/lib/content/publish/redact.ts` (`redact`, `safeMessage`), используется в `meta-http.ts`, `oauth.ts`, `connections.ts` | Расширить `PATTERNS` (Google `ya29.`, `1//`, `refresh_token` в JSON, Google `AIza`-ключи); оборачивать любую ошибку внешнего API перед записью в `error`/лог/уведомление. Сейчас `syncMetaAds` (`src/lib/sync.ts`) кладёт токен в URL и формирует `Error("Meta Ads: "+message)` без `redact` |
| **Аудит** | `src/lib/mutate.ts` (`mutate(tx,…)` пишет `audit_log` + опционально `domain_events` в той же транзакции; `withTx`; `SYSTEM`/`userActor`), `entities.ts`/`*/entity-defs.ts` (карточка, история, комментарии) | Каждое изменение в кабинете и в пуле материалов: `mutate` + событие в `DomainEvents` (ТОЛЬКО если у события есть потребитель, правило D-03). Рекомендуется регистрация сущностей `ads_campaign`, `ads_alert`, `material` через `CONTENT_ENTITY_DEFS`-аналог |
| **Права** | `can()`, `assertCan`, `scopeQuery`, `adScope` | Новые действия (`ads.manage`, `ads.pause`, `marketing.pool.write`…) добавить в `ACTIONS` и `MATRIX` (по строке на роль); деньги видят только owner/manager; SMM — материалы и контент, но не расходы |
| **Step-up** | `stepUpSatisfied` (`src/lib/auth/totp.ts`), `/api/auth/step-up`, `can.ts` `stepUp()` | Подключение кабинета, выдача `ads_management`, изменение лимитов автоотключения, снятие паузы с алерта — только со step-up |
| **Rate limits** | `src/lib/links/rate-limit.ts` (`hitRate`, `peekRate`, `RateLimited`; таблица `rate_limits`, скользящее окно, межпроцессно), редактор `content/editor/guard.ts`, публикации `publish/limits.ts` + `deliveries.ts` (суточные окна по сетям) | Для публичных и дорогих POST-ручек (webhook Google/Meta, ИИ-ассистент, сканер конкурентов, ручная проверка кликов) — `hitRate`. Лимиты на ИИ уже есть: `maxImagesPerPost/Day`, `maxVoicePerHour` |
| **safeFetch (SSRF)** | `src/lib/safe-fetch.ts` (только http/https, порты 80/443, все адреса публичные, пиннинг DNS, ручные редиректы ≤ 5, лимит тела 2 МБ, блок хостов моделей) | ВСЕ запросы к URL, пришедшим от человека или страницы (сайты конкурентов, посадочные, ссылки Drive/Telegram-файлов не по API) — только через `safeFetch`; ответы отдавать агентам только через `result.untrusted()`. Робот соблюдает robots.txt и `ai-input=no` (`seo/robots.ts`) |
| **Идемпотентность и «неизвестно»** | `publication_deliveries.request_key/request_hash`, статус `unknown` без автоповтора, `recoverStuckDeliveries` (по `started_at`) | Для необратимых внешних запросов (пауза кампании, смена бюджета) — тот же шаблон: ключ идемпотентности, статус `unknown` до решения человека, проверка отпечатка перед исполнением |
| **Уведомления** | `src/lib/notify/*` (`notify(tx,…)`, `deliverMany`, тихие часы), `tgpult/alerts.ts` (`alertFailure` с `dedupeKey`, кнопки «Сделать вручную/Открыть») | Алерты скликивания: личное уведомление владельцу + Telegram-кнопки «Подтвердить паузу / Игнорировать», с `dedupeKey`, чтобы не спамить; обход тихих часов для критичных нужно проектировать отдельно (сейчас `flushDeferred` откладывает) |
| **Webhook Telegram** | `api/telegram/webhook/route.ts`: секрет в заголовке, `claimTelegramUpdate` (дедуп по `update_id`), ответ 200 всегда | Новые команды бота (подтверждение/отмена) идти тем же входом, чтобы сохранялись дедуп и проверка секрета |
| **Данные клиента/ретеншн** | `src/lib/data/*` (`erasure.ts` удаляет ассеты клиента, `tick.ts` ежедневный dry-run), согласия `src/lib/consent/*` | Пул материалов с людьми должен попасть под стирание/отзыв согласия: связь материал → человек (контакт/согласие). Сейчас `erasure.ts` ищет ассеты через вложения, а не через пул студии |

---

## 6. Технический долг и риски, мешающие новой вкладке

Критичные (блокеры или требуют решения до разработки):
1. **Публичность и отправка сырья во внешний ИИ** (2.4 п.1–2): пул материалов нельзя строить на текущем `ingestBuffer`/`ingestAsset`. Нужны приватные ключи для сырья и проверка «можно ИИ» до `describeImage`; тест на утечку отсутствует (в SOCIAL-ASSIST-PORT риск 1 заявлен как «тест: фото клиента не уходят», но для пути `describeImage` инлайн-картинок он не охватывает Anthropic).
2. **Нет ни одного исполняющего пути над рекламой.** Автоотключение требует: хранилища токена с `ads_management`, адаптера Marketing API (пауза `status=PAUSED` по ad/adset/campaign), идемпотентности, статуса `unknown`, approval-вида, процесса Автопилота, аварийной блокировки, аудита и проверки «не снимать, если нет подтверждения свежих данных». Ничего из этого нет.
3. **Данные Meta по объявлениям приходят только вручную.** Для детекции скликивания нужны почасовые/внутридневные данные (клики, CTR, CPC, источники, IP/плейсменты); `ads_ad_daily` суточная и без плейсментов/устройств/регионов, импорт CSV для оперативного алерта непригоден. Скликивание — это в основном Google Ads (поисковые/партнёрские сети; Meta даёт «подозрительные клики» редко). Данных по недействительным кликам (invalid clicks) нет ни в схеме, ни в импорте; в Google Ads API их можно получить частично (`metrics.invalid_clicks`, `invalid_click_rate`), но реальные IP-данные Google не отдаёт — потребуется собственный счётчик на сайте/лендинге (пиксель) или сторонний сервис.
4. **Токен Meta Ads вне БД.** `META_ADS_ACCESS_TOKEN`/`IG_ACCESS_TOKEN` в env, без шифрования приложением, без health/срока; `syncMetaAds` не использует `redact`, не использует `social_connections`, `business` определяется по номеру кабинета из env (два кабинета жёстко).
5. **Один ключ шифрования = AUTH_SECRET по умолчанию.** `ENCRYPTION_KEY ?? AUTH_SECRET`; смена любого из них делает все токены нечитаемыми (`TokenUnreadable`) без ротации/перешифрования (в `kid` нет версионирования ключей, формат `k1:`). Для множества новых токенов (Google refresh, Meta user) нужен механизм ротации (двойное чтение kid → перешифровка) и отдельный `ENCRYPTION_KEY` в проде.
6. **Живой проверки Meta не было ни разу** (DEFERRED №13, W5-5: Graph-вызовы FB/Threads/IG не прогонялись против живого Meta, формы запросов по документации, покрыты fake-fetch). Ставка на «рабочий OAuth» требует Meta-приложения, App Review и публичного HTTPS-callback; для Marketing API отдельно: App Review `ads_read`/`ads_management` (Advanced Access) и верификация бизнеса (Business Verification), сроки недели.
7. **Нет Google-приложения вообще** (проект Cloud, OAuth consent screen, верификация для чувствительных scopes Drive/Ads, developer token Google Ads): внешний долгий путь, не код.

Серьёзные:
8. **`ads_lessons` не используется**: уроки рекламы лежат в `design_lessons(area='ads')`; таблица `ads_lessons` мёртвая (пустая). Решить: удалить в новой миграции или перевести.
9. **Два источника рекламных данных**: `ad_insights_daily` (кампании, API-синк, numeric-рубли, `business` NOT NULL default `polar`) и `ads_ad_daily` (объявления, центы, `business` nullable). Старая страница `/ads` смешивает их на одном экране (`src/app/(app)/ads/page.tsx`: два блока, обращения к БД и `redirect` ПОСЛЕ запросов, права проверяются после дорогих выборок). `adsDaySummary` склеивает с приоритетом, но `src/lib/metrics.ts`, `src/lib/overview.ts` читают только `ad_insights_daily` напрямую (расхождение между «Обзор»/метриками и отчётом объявлений при ручном CSV без API-синка).
10. **Идентификаторы ручных строк без бренда** (review-5b P2): `hashId("m","a",campaign,adset,ad)` без бренда; второй бренд с теми же названиями уходит в `conflicts`. Исправление требует миграции существующих id.
11. **Зависшие запуски** (review-5b P2): `ads_analysis_runs` и `seo_audit_runs` в `running` после падения воркера блокируют повтор до ручной отмены (нет проверки по времени).
12. **Нет общего слоя «внешний провайдер»**: Meta-код живёт в `content/publish/*`, а Google/Meta-реклама будут вторым и третьим потребителями; `metaCall`, `redact`, `oauth` лежат в «публикациях». Для переиспользования нужен вынос в `src/lib/integrations/*` или хотя бы публичные экспорты.
13. **`describeImage` и legacy-путь мимо агентного фреймворка**: «legacy-агенты» (`LEGACY_AGENTS`) вызывают `callModel` напрямую, без `runAgent` (нет маскирования/ручного двойника/проверок контекста). Новое должно идти через `runAgent`.
14. **Бюджет ИИ**: общий лимит 20 €/мес по умолчанию; в `agent_settings` лимит на агента, в `ai_runs.feature` нет значений для маркетинга.
15. **Студия не масштабируется**: все публичные ассеты в одном списке (проверить `limit` в `studio/page.tsx`), без пагинации/поиска/фильтров, оригиналы вместо миниатюр.
16. **Нет бизнес-скоупа в `assets`** и обратной связи «где использован».
17. **Telegram-пул** (2.4 п.4): нет сессионной модели «подборка» с TTL; `telegram_sessions` одна строка на чат.
18. **Видео**: 500 МБ в браузер, `ffmpeg` нужен на сервере для транскрипции/кадра (`src/lib/video.ts`); ремикс (флаг выключен), Whisper в браузере отложены (DEFERRED 14–15).
19. **Мелочи из review-5b (P3)**: `revoke` Facebook вызывает не тот эндпоинт (токен всё равно удаляется локально), `data-deletion` отвечает «выполнено» для любого 16-hex кода, `?staged=` vs `?ok=` в колбэке, Facebook-сторис при rate-limit после первого кадра, viewer видит вкладку «Знания».
20. **Права на рекламу**: `ads.read`/`ads.analyze` только owner/manager; SMM не видит рекламу вообще, а «пост + реклама» требует сквозной связки (креатив ↔ объявление). Нужна политика: что видит SMM (метрики креатива без денег?).
21. **Зависимость от одной БД-очереди**: pg-boss; для почасового мониторинга скликивания правило через `runSweeps` (раз в минуту, одиночный поток) или отдельная pg-boss-расписание; нужен учёт нагрузки и дедуп.
22. **Нет `.env`-документации по новым переменным**: список в DEFERRED.md (W5-1…W5-5); Google-переменные потребуется добавить (`GOOGLE_CLIENT_ID/SECRET`, `GOOGLE_ADS_DEVELOPER_TOKEN`, `GOOGLE_ADS_LOGIN_CUSTOMER_ID`) в `src/lib/env.ts` (zod) и `integrationStatus()`.

---

## 7. Точки расширения и что лучше переписать

### 7.1 Куда встраивать (конкретные места)
| Что строится | Куда |
|---|---|
| Новая вкладка «Маркетинг» верхнего уровня | Уже есть `marketing`; расширить `SECTIONS[marketing].tabs` и `show` в `src/components/nav-config.ts`; новые страницы под `src/app/(app)/marketing/**` или как подвкладки `CONTENT_TABS`/`ADS_TABS` с флагом (`flag:"marketing.pool"`), новые флаги в `FEATURE_DEFAULTS` (по умолчанию `false`), список `*_FLAGS` для переключателей |
| Пул материалов | Новая таблица `material_pool` (или расширение `assets`: `business`, `status`, `ai_allowed`, `people`, `source_ref`) в новой миграции `0016_*` (только ADD/CREATE, тест на отсутствие DROP/RENAME есть для 0010); сервис `src/lib/marketing/pool.ts`; вход: `bot.ts` ветка `media` (`ingestBuffer` → новая `ingestToPool`), `POST /api/assets`; хранение сырья — `attachmentKey()`/`/api/attachments` или новая выдача |
| Бот: диалог бренда/тега/«можно ИИ» | `src/lib/tgpult/*` (`files.ts` как образец кнопок `tf:*`, состояние в `tgpult/state.ts`), prefix в `PULT_PREFIXES`; регистрация callback в `handleCallback` (`bot.ts`) |
| Google Drive | `src/lib/integrations/google/{oauth,drive}.ts` по образцу `content/publish/oauth.ts`+`connections.ts`; роуты `src/app/api/integrations/google/{start,callback}`; callback в `PUBLIC` (`src/middleware.ts`); импорт воркером: очередь в `Q` (`src/lib/queue.ts`) + `b.work` в `src/worker/index.ts`; расписание `b.schedule` |
| Подключения UI | `src/components/content/connections-panel.tsx` (обобщить на каналы `google_drive`, `google_ads`, `meta_ads`), `settings/integrations/page.tsx` |
| Рекламный кабинет Meta/Google | Данные: добавить `account_id`-реальные значения в `ads_ad_daily` (синк пишет `accountId` аккаунта, ручные остаются `'manual'`); новые таблицы только для того, чего нет: `ads_objects` (campaign/adset/ad: статус, бюджет, цель, креатив, `external_status`, `updated_at`), `ads_hourly` (если потребуется), `ads_alerts`, `ads_actions` (журнал исполненных действий с `request_key`/`status`/`approval_id`); провайдер-абстракция `AdProvider {meta, google}` по образцу `PublishAdapter` (`content/publish/types.ts`) с `setAdProviderOverride` для тестов; UI: подвкладки в `ADS_TABS` (`/ads/campaigns`, `/ads/accounts`, `/ads/alerts`), чтение через `loadAdReport` (расширить `DailyRow`/`buildReport` под сегменты) |
| ИИ-ассистент кабинета | Новый `defineAgent` в `src/lib/ads/assistant.ts` (экспорт через `src/lib/ads/index.ts`, как `ads_analyst`), `feature:"ads_assistant"`, без исполняющих инструментов; действия только как «предложения» → approval; UI чат/панель в `/ads`; Джарвис (`src/lib/assistant.ts`, `toolDefs`) можно расширить read-only инструментом `get_ads` |
| Сканер ключевых слов конкурентов | Источники: `safeFetch` + SEO-парсер (`src/lib/seo/html.ts`, `crawl.ts`) для страниц конкурентов; `fetchSuggestions` (`content/d/trends.ts`) как образец подсказок; `brand.competitors` (сейчас список IG-ников, `normalize` в `trend-views.ts` режет всё, что не ник: `/^[a-z0-9._.../` — нужен отдельный список доменов/URL, новое поле `competitor_sites jsonb` или таблица `competitors`); результаты — `trend_cards` (`kind:"competitor_keyword"`, обязательны `sourceUrl`+`observedAt`) или новая `competitor_keywords`; расписание — правило движка `defineRule` (по образцу `content.trends_refresh` в `d/rules.ts`) |
| Алерты скликивания | Детектор: чистые функции в `src/lib/ads/fraud.ts` (пороги CTR/CPC/доля подозрительных кликов, окна, минимальная выборка, как `MIN_SPEND`), правило `defineRule` с `sweep` (раз в минуту) или pg-boss-расписание; уведомление `notify`+`alertFailure` (Telegram, кнопки); исполнение паузы только approval-видом `ads.pause` (`registerKind`, `version`: статус объекта, `run`: вызов провайдера с `request_key`), процесс в `CATALOG` (`group:"Реклама"`, `maxLevel` по политике) |
| Метрики и Лаборатория | Каталог `src/lib/metrics/registry.ts` (новые `*.ads_ctr`, `*.ads_invalid_click_rate`), `adsDaySummary` |
| Посты из пула | `createPost({assetIds,…})` в `src/lib/posts.ts` и `generateCarousel`; контекст ИИ строится в `carousel/composer.ts` `contextOf` (фильтр `public + C0/C1` уже правильный: пул должен приводить ассет в это состояние только по явному `ai_allowed`) |

### 7.2 Что лучше переписать, а не наращивать
1. **`ingestBuffer`/`ingestAsset` для пула**: разделить «сырьё» (приватно, без внешнего ИИ по умолчанию) и «публичные копии для публикации». Автоописание — по явному флагу.
2. **Страница `/ads` (`page.tsx`)**: разделить на обзор/кампании/объявления/алерты; убрать смешение `ad_insights_daily` и `ads_ad_daily` и «запросы до проверки прав»; один репозиторий чтения (`src/lib/ads/data.ts`) вместо SQL в странице.
3. **Синхронизацию Meta (`syncMetaAds`)** в провайдер с зашифрованным соединением, уровнями campaign/adset/ad, инкрементом, BUC-лимитами и журналом изменений (`activity`), вместо env-токена и жёстких двух кабинетов.
4. **Шифрование секретов**: добавить ротацию (мульти-kid), отдельный `ENCRYPTION_KEY`; вынести `tokenOf`/`saveConnection` в общий модуль (сейчас специфичен для соцсетей).
5. **Telegram «подборка»** (`telegram_sessions.pending_asset_ids`) заменить состоянием в пуле (статус «новые от бота»), с TTL и уведомлением.
6. **`ads_lessons`** — удалить или использовать, не оставлять двойной учёт.
7. **Библиотека (`/content/library`)** — это библиотека ПОСТОВ; не называть «библиотекой материалов», чтобы не путать интерфейс с пулом (в меню и в тексте).
8. **Каталог Автопилота**: добавить группу и процессы рекламы (сейчас только аналитика); правила пакета F уровнем ≤ 2, а защитные действия потребуют `maxLevel` 4 для обратимых и 3 для денежных.

---

## 8. Сжатое резюме (15 строк)

1. Раздел «Маркетинг» уже есть (меню `marketing`, 4 вкладки, `CONTENT_TABS` 10, `ADS_TABS` 4): новую функциональность вставлять флагами в `nav-config.ts`, не плодить второй раздел.
2. Реклама: данные только вручную (CSV/ручная строка → `ads_ad_daily`), анализ ИИ (`ads_analyst`, правила-фолбэк, гипотезы → Лаборатория), история и backtest; всё read-only.
3. Авто-загрузка рекламы уровня объявления, журнал изменений, креативы, бюджеты, статусы: не реализованы (токен `ads_read` не выдан, DEFERRED F1); кампании-уровень идёт от env-токена без шифрования.
4. Google Ads и Google Drive в коде отсутствуют полностью (ни OAuth, ни схем, ни зависимостей); внешние долгие блокеры: Google Cloud/OAuth verification, developer token Ads, Meta App Review и Business Verification.
5. Пул материалов фактически = `assets` + `/content/studio` + `telegram_sessions.pending_asset_ids`; у ассетов нет бизнеса, статуса, «можно ИИ», людей, дедупликации, миниатюр и поиска; `assets.tags`/`description` пишет ИИ.
6. Найдено: загрузки студии хранятся публично (`img/…`, `/api/files` без сессии) и отправляются во внешний ИИ (`describeImage`) без проверки класса; это нарушает декларируемую политику C2/C3. Нужна правка до пула.
7. Нет ни одного исполняющего действия над кабинетом: пауза/бюджет/запуск, approval-вида, процесса Автопилота, идемпотентности и аварийной блокировки. Автоотключение строится с нуля поверх существующих механизмов.
8. Переиспользовать обязательно: approvals (`registerKind`, `version`, автор≠утверждающий), Автопилот (`defineRule`, потолки уровней, пауза), шлюз ИИ (резерв бюджета, ручной двойник, `untrusted`), `encrypt()`+`kid`, `redact`, `mutate()` аудит, `safeFetch`, `rate_limits`, step-up, Telegram-пульт с `dedupeKey`.
9. Подключения: `social_connections` + `oauth.ts` (HMAC-state, nonce, step-up, health, refresh, revoke, deauthorize) — готовый шаблон; для Meta Ads нужны user-токен и scopes `ads_read`/`ads_management`/`business_management` (сейчас хранятся только page-токены), для Google — refresh-токены и новый callback в `PUBLIC` middleware.
10. Сканера ключевых слов конкурентов нет: есть `brand.competitors` (только IG-ники), `fetchSuggestions`, SEO-краулер своего сайта и `safeFetch`; сканер строится на них, результаты в `trend_cards`/новой таблице.
11. Данные для детекции скликивания не пригодны: суточная гранулярность, нет invalid clicks/плейсментов/устройств/IP; скликивание в основном проблема Google Ads, потребуется почасовой синк и/или собственный пиксель.
12. Долг: два источника рекламных данных (`ad_insights_daily` и `ads_ad_daily`), мёртвая `ads_lessons`, `syncMetaAds` без `redact`, один ключ `ENCRYPTION_KEY??AUTH_SECRET` без ротации, зависшие запуски анализа блокируют повтор, `/ads` проверяет права после запросов.
13. Живой проверки Meta не было ни разу (FB/Threads/IG-публикация по документации и fake-fetch); любые планы на живой OAuth зависят от Meta App и App Review.
14. Бюджет ИИ по умолчанию 20 €/мес: для ассистента кабинета и описаний пула его нужно поднять и ввести `feature` для маркетинга; все вызовы строго через `defineAgent`/`runAgent`.
15. Рекомендуемый порядок: (1) исправить политику ассетов и спроектировать пул, (2) вынести общий слой провайдеров и шифрования, (3) Meta read-only синк через зашифрованное соединение, (4) алерты без действий, (5) пауза через approval/Автопилот, (6) Google (Drive, затем Ads), (7) сканер конкурентов.
