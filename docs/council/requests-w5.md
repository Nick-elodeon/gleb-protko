# Запросы волны 5 «Контент» (перенос Social Assist)

Контракт для пакетов B, C, D, E, F, V — `docs/council/WAVE5-CONTENT-BRIEF.md`. Здесь: что сделал пакет A, что он поменял в чужих файлах, и куда писать свои запросы (в конец своего раздела: кому, что, зачем).

## От A «Фундамент»

Своя часть: `src/lib/ai/**` (шлюз v2, `gemini-client.ts`, `pricing.ts`, `config.ts`), `src/lib/safe-fetch.ts`, `src/lib/content-core/**`, `src/lib/content/{kinds,entity-defs,rules}.ts`, `src/lib/db/schema/content-foundation.ts` + колонки волны 5 в `content.ts`, `core.ts`, `ai.ts`, `drizzle/0010_content_foundation.sql`, экран «Автопилот → ИИ и бюджет» (секция Gemini). Тесты: `tests/ai-providers.test.ts`, `tests/safe-fetch.test.ts`, `tests/content-foundation.test.ts`, `tests/content-core/*`.

1. **Интегратор (миграция).** Одна миграция `0010_content_foundation` вместо 0010–0013: CREATE TABLE/INDEX и ADD COLUMN, плюс `UPDATE content_ideas SET status='done' WHERE used` (данные не теряются). DROP/RENAME/ALTER COLUMN нет (тест). Проверено: копия `gpdev` (миграции 0000–0006 → 0010) и копия `gp_int4` (0009 → 0010, + 3 поста и 5 использованных идей) — число строк во всех прежних таблицах не изменилось. Миграции пакетов B–V — одной `0011_wave5` при слиянии.
2. **Правки общих файлов (сделаны в A, по строке):**
   - `src/lib/mutate.ts` — `DomainEvents` += `post.version_created`, `post.approved`, `delivery.status_changed`, `content.plan_ready`, `content.lesson_candidate`, `social.connection_changed`, `ads.analysis_finished`, `seo.audit_finished`.
   - `src/lib/approvals/registry.ts` — регистрирует `CONTENT_KINDS`; отпечаток `post.publish` учитывает `current_version` + `composition` у постов с версиями (у старых — прежний). `approvals/types.ts` — `KNOWN_KINDS` += 4 вида.
   - `src/lib/entities.ts` — регистрирует `CONTENT_ENTITY_DEFS` (10 типов). `tests/wave0.test.ts` — список типов и строки `TABLE` для 7 новых действий.
   - `src/lib/engine/index.ts` — `import "../content/rules"`.
   - `src/lib/auth/can.ts` — 7 действий; `src/lib/auth/flags.ts` — 12 флагов (выключены).
   - `src/components/nav-config.ts` — `CONTENT_TABS`, `ADS_TABS`, `visibleTabs`; `src/components/content/tabs.tsx` и `content/layout.tsx` — вкладки по флагам (сейчас видны прежние три).
   - `src/lib/brand-defaults.ts` — поля бренд-кита по умолчанию; `src/lib/env.ts` — `GEMINI_API_KEY` (запасной; основной путь — ввод владельцем).
   - `src/lib/ai/config.ts` — `spentCents` учитывает резерв запущенных вызовов (`reserved_cents`, 15 мин) — закрыт пункт O-2 ревью волны 3.
3. **Сигнатуры шлюза волны 3 не менялись.** Добавлены только необязательные поля: `GatewayCall.provider/feature/imageAssetIds`, `AgentDef.provider/feature`, `ContextPack.imageAssetIds`, `AiStatus.gemini`, причины `RefusalReason` (`special_category`, `no_ai_contact`, `asset_class`, `image_limit`, `voice_limit`). Все прежние тесты ai-* зелёные.
4. **2C (Автопилот, по желанию).** В `src/lib/autopilot/catalog.ts` нет группы «Контент» в `PROCESS_GROUPS`. Правила D/E/F (контент недели, публикация в слот, тренды, реклама) лягут в неё — предлагаю добавить `"Контент"` и `"Реклама"` в конец списка (A не трогал).
5. **C (фото для ИИ).** Gemini и Claude-агенты с `imageAssetIds` пускают только `assets.visibility='public'` и `data_class` C0/C1; загрузки по умолчанию C2. Нужен переключатель «Можно показывать ИИ» (владелец; ставит `data_class='C1'`, пишет аудит) в «Фото бренда». Фото людей — только по Q4 (по умолчанию нет). Решение D-54 (описание фото `describeImage`) не менялось.
6. **E (токены).** `social_connections.token_cipher` — только `encrypt()` из `src/lib/crypto.ts` + `token_kid` как у `ai_config`; сущность `social_connection` не показывает токен (тест). Отзыв и замена — step-up как у ключей ИИ. Opus-ревью токенов — после E.
7. **F (SEO/краулер, исследование товара в B).** Все запросы — `safeFetch` (тесты SSRF в `tests/safe-fetch.test.ts`, образцы fake `resolver`/`transport`). robots.txt и лимит страниц — на стороне краулера. Opus-ревью SSRF — после F.
8. **Осталось / отложено в A.**
   - Живой вызов Gemini не проверялся (ключа нет): формат запроса — `v1beta/models/{model}:generateContent`, `x-goog-api-key`, `responseJsonSchema`, `responseModalities: ["TEXT","IMAGE"]`. Перед включением ключа — одна живая проверка картинки/JSON/аудио и сверка цен (`pricing.ts`).
   - На «ИИ и бюджет» у агентов Gemini пока показывается выбор «быстрая/основная модель» (для Gemini не влияет; модель — в «Модели и лимиты»).
   - `api_tokens`, `remix_*` — только таблицы (флаги выключены).

## От B «Генерация каруселей и бренд-кит»

- **Маршрут `/content/knowledge` принадлежит B** (бренд-кит, знания, каталог). D добавляет свои разделы отдельными маршрутами или согласует вкладки с B.
- **Общие файлы, затронутые B (минимально).** `src/lib/queue.ts` (в конец `Q`: `generateCarousel`, `crawlCatalog`), `src/worker/index.ts` (два обработчика перед `renderPost`), `src/lib/approvals/describe.ts` (`describePost`: для постов с `currentVersion > 0` отпечаток `entityVersion` теперь совпадает с `postVersion` из registry и к `checks` добавлены проверки качества карусели), `src/app/(app)/content/studio/{page,studio}.tsx` и `posts/[id]/page.tsx` (панель карусели при флаге `content.carousel` и `posts.preset`). `gateway.ts`, `config.ts`, `entity-defs.ts`, `can.ts`, `safe-fetch.ts` не менялись.
- **Новых таблиц и колонок нет.** Используются таблицы A. Миграции не генерировались.
- **`catalog_items.status`:** B пишет `candidate | active | hidden | gone`. Колонка по умолчанию `active`, поэтому позиции, созданные другим кодом без статуса, сразу считаются подтверждёнными. Карусель берёт только `active`.
- **`post_versions.layers`:** массив `{slide, layout (SlideLayout v2), backgroundAssetId, origin: product|ai|user|null, strategy, signature, note?, overflow?}`. C (редактор слоёв) читает и пишет тот же формат; неизменный `signature` означает «картинку не пересоздавать».
- **Одобрение:** `approvePost` не проверяет `posts.quality`. Стоп-проверки блокирует `submitCarousel` (кнопка «На согласование»). Если интегратор разрешит одобрение из других путей, там нужна та же проверка `quality.pass`.
- **Параллельность ИИ.** Картинки слайдов B генерирует последовательно, один запрос за раз; тексты шлюзу уходят одним вызовом на карусель. Байты картинок шлюз не хранит, B сразу сохраняет их в `assets` (JPEG, C1, public, `source=ai`).
- **MARKETING_TYPES:** новых типов карточек B не добавляет.
- **Голос:** `/api/content/voice` использует `src/lib/stt.ts` (микрофон в форме только при подключённом STT); распознанный текст попадает в запрос человека, не в контекст ИИ как факт. `transcribeAudio` шлюза не используется.
- **Отложено.** Проверка на живом Gemini и живом Claude (тесты на фикстурах); автоперегенерация слайда при падении проверки (строка 14) и пересоздание одной картинки без правки текста (строка 20) — сейчас слайд откатывается на типографику с объяснением, а картинку можно заменить своим фото или запросом на правку.
- **Флаги.** `content.carousel`, `content.knowledge` выключены по умолчанию; включены только в демо-базе для проверки.

## От C «Редактор, шрифты, фото, обучение»

## От D «План, библиотека, тренды, знания»

Всё ниже — только добавления в конец списков или одна строка в общих файлах.

1. `src/lib/settings-defaults.ts`: ключи `content.pillars` (рубрики бизнеса, `[]` = по умолчанию) и `content.trend_sources` (статусы источников трендов).
2. `src/lib/content/kinds.ts`: у `content.plan` добавлен `run` (ленивый импорт `./d/plan-run`, из-за цикла).
3. `src/lib/content/rules.ts`: одна строка в конце `import "./d/rules";` (правила `content.week_plan`, `content.trends_refresh` и потребитель отказа от плана).
4. `src/lib/autopilot/catalog.ts`: группа «Контент» в `ProcessGroup` и `PROCESS_GROUPS`, две строки каталога с `wave: 5`. `src/lib/autopilot/registry.ts`: фильтр `wave <= 4` стал `wave <= 5`, иначе правила 5-й волны не видны на экране. Если F тоже добавляет строки wave 5, фильтр уже подходит.
5. `kitAssets.telegramChannels` (бренд-кит): D читает и пишет это поле как список открытых каналов для наблюдения за роликами (`jsonb`, ключ только добавляется, остальной кит не трогается).
6. Ключ YouTube Data API: только переменная окружения `YOUTUBE_API_KEY` (в БД не хранится). Нет ключа: источник честно «выключен», вручную остаётся список ссылок.
7. Страница `/content/knowledge` общая с B: D делает вкладки «Документы / Правила / Уроки / Уроки дизайна». B может добавить свои вкладки (кит, каталог) в `knowledge-view.tsx` в конец массива `TABS`.
8. Студия (B): кнопка «Создать в этом стиле» ведёт на `/content/studio?new=1&preset=<id>`; студии нужно читать `preset`. Идея из плана открывается как `?idea=<id>` (уже есть).
9. Календарь `/content/calendar`: добавлены только слои идей плана и сезонных дат (под флагом `content.plan`), посты и слоты не менялись. Виджет «Результаты» пересекается с E: D его не делал.
10. Демо: `scripts/seed-demo-content.ts` включает флаги `content.plan/library/trends/knowledge` и кладёт идеи, теги, знания, ручной тренд. Запуск `ALLOW_DEMO=1 npx tsx --tsconfig tsconfig.worker.json scripts/seed-demo-content.ts`. Вызывать после `seed:demo`.
11. События: `content.plan_ready` D не отправляет (карточка «Решения» и есть уведомление). Новой очереди pg-boss нет: сборка плана идёт в процессе запроса, статус в `plan_runs`.
12. Права: свои типы карточек в `MARKETING_TYPES` (can.ts) не добавлялись: D проверяет `content.write` и `entity.write` через `assertContent`, а не `entity.read` по типу.
13. Скоуп: идеи с `business = null` видит только человек с двумя бизнесами; план на оба бизнеса скрыт от человека с одним (тесты в `tests/d-content.test.ts`).
14. Шлюз ИИ: из фактов плана убираются предложения со словами про здоровье (иначе шлюз отправляет шаг человеку; в бренд-ките Polar по умолчанию есть фраза про «противопоказания»). Совет A: либо оставить так, либо дать шлюзу способ помечать «запретные» слова как правила бренда.
15. `approvals/service.ts`: отпечаток `content.plan` (kinds.ts `planVersion`) считается по `status` и `result` плана; D ничего не пишет в `result` после запроса карточки (шаг человеку лежит в `params.humanSteps`). Правки того же `result` после карточки сделают её «устаревшей» — так и задумано.

## От E «Публикации и подключения»

1. **Схема (просьба).** Нужен столбец `meta jsonb` у `social_connections`: сейчас id пользователя Meta лежит псевдо-разрешением `@uid:<id>` в `scopes` (скрыто `visibleScopes`), чтобы не делать миграцию. Манипуляция каналом: ручные публикации — `channel = 'manual:<сеть>'` в `publication_deliveries`.
2. **Общие файлы, что правил E.**
   - `src/middleware.ts` — PUBLIC += `/api/integrations/meta/(data-deletion|deauthorize)` (подписанные запросы Meta; проверяется HMAC `signed_request`).
   - `src/lib/posts.ts` — `approvePost(…, opts)`, `publishPost` идёт через доставки; `rejectPost` отменяет очередь.
   - `src/lib/approvals/registry.ts` — экспорт `postFingerprint` (единый для карточки и доставки); `post.publish` редактируемое: `when`, `channels`, `format`. `describe.ts` использует тот же отпечаток (иначе посты с версиями были «Устарел» сразу), строки «Куда» и проверки лимитов. `views.ts` — в «Сбоях» добавлены итоговые «неизвестно» и ошибки доставок.
   - `src/lib/content/kinds.ts` — `content.connect`: привязка к бренду при решении. `src/lib/content/rules.ts` — `import "./publish/rules"`. `src/worker/index.ts` — раз в минуту `publishMaintenance`.
   - UI: `/content/queue`, `/settings/integrations` (+ пункт в `SETTINGS_ITEMS`), статусы по сетям на карточке поста и в календаре, выбор сетей в карточке решения.
3. **Env.** `THREADS_APP_ID`, `THREADS_APP_SECRET` (читаются из `process.env`; в `env.ts` не добавлял). `META_APP_ID/SECRET` уже есть.
4. **Решения по правам.** «Опубликовано вручную» и повтор — `content.write`; сверка «неизвестно» — `content.publish` (владелец); подключения — `content.connect` (владелец, step-up). Подключения соцсетей для SMM закрыты. Новых типов карточек для SMM в `MARKETING_TYPES` E не добавлял (`can.ts` не правил).
5. **B (истории).** Для сторис нужны кадры 9:16: `storyAssetIds` у поста; без них сторис уходит вручную с предупреждением о пропорции.
6. **Не проверено вживую (нет ключей).** Передача токена в запросах Graph (query/Authorization), набор разрешений Threads, формы запросов FB (`attached_media`, `photo_stories`) и Threads (контейнер → `threads_publish`). Всё за интерфейсом `PublishAdapter`, в тестах фикстуры. Перед включением `content.queue` — одна живая проверка.
7. **Opus-ревью токенов (как в A п.6):** прошу смотреть `connections.ts` (encrypt/kid, `TokenUnreadable`), `redact.ts`, `oauth.ts` (state, nonce, callbacks).
8. **Повторы ИИ/параллель (ревью A):** E ИИ не вызывает.

## От F «Реклама, SEO, Лаборатория, Автопилот»

- Таблицы и колонки: новых миграций нет (используются `ads_ad_daily`, `ads_activity`, `ads_analysis_runs`, `ads_backtests`, `seo_audit_runs`, `design_lessons`; `ads_lessons` не используется: уроки рекламы идут в `design_lessons` с областью `ads`).
- Очереди: `Q.adsAnalysis`, `Q.seoAudit` (queue.ts, обработчики в src/worker/index.ts). Без воркера запуск считается в процессе (inline-фолбэк).
- Правки общих файлов (только дописывание): `lab/types.ts` (поле `content_ab` в ExperimentData), `lab/measure.ts` (ветки content_ab в evaluate/syncAuto), `lab/flow.ts` (вызов `lessonAfterClose` перед закрытием), `metrics/registry.ts` + `resolve.ts` (ig.reach/save_rate/share_rate/engagement_rate, content.*, polar/hs.ads_*), `content/kinds.ts` (`run` для `content.lesson` и `ads.hypothesis`, `editable: ["hypotheses"]`), `content/rules.ts` (строка `import "./f/rules"`), `autopilot/catalog.ts` (группы «Контент», «Реклама», 4 процесса wave 5) и `autopilot/registry.ts` (фильтр `wave <= 5`), `ads/page.tsx` и `ads/layout.tsx` (вкладки `ADS_TABS`, проверка `ads.read` на странице), `lab/page.tsx` (ссылка на /lab/content-ab), `worker/index.ts`, `scripts/seed-demo.ts` (флаги и демо-данные F).
- Для C: `content.lesson` approved → `run` включает уроки областей `ads` и `caption`; урок области `design` (cover/preset/length/format в A/B) остаётся за C: `activateNonDesignLesson` возвращает false.
- Флаги `ads.analysis` и `content.seo` включены в демо-сиде; на проде включает владелец. Анализ рекламы для SMM закрыт (`ads.analyze`/`ads.read` только owner, manager); SEO (`seo.run`) доступен SMM. Новых типов карточек для SMM (MARKETING_TYPES) пакет F не добавляет.
- ИИ: один вызов агента `ads_analyst` на запуск, параллельных вызовов нет.
- Краулер SEO ходит только через `safeFetch`; внутренние адреса и редиректы в них закрыты (тесты tests/f-pure.test.ts).

## От C «Редактор слайда, шрифты, свои фото, обучение на правках»

**Миграция.** `drizzle/0012_editor.sql` (создана `drizzle-kit generate --name editor`): таблица `brand_photos` и индекс `brand_photos_biz_idx`. Номер при слиянии фиксирует интегратор. Схема: `src/lib/db/schema/editor.ts`, экспорт добавлен в `schema/index.ts`.

**Просьбы интегратору.**
- Добавить `brand_photos` в список таблиц для очистки в `tests/setup-db.ts` (мои тесты чистят её сами, но общий сброс должен знать о ней).
- Флаг `content.editor` включён по умолчанию (`src/lib/auth/flags.ts`); тест `content-foundation` обновлён: выключенными остаются только `content.video`, `content.remix`, `content.shared_lessons`.
- Dockerfile уже копирует `assets`, поэтому `assets/fonts/free` (10 семейств OFL/Apache, 20 TTF, около 4 МБ, лицензии рядом) попадёт в образ.

**Изменения в файлах B/A** (минимальные): `carousel/render.ts` (`SlideLayer.custom`, детерминированный кадр фона `backgroundCanvas`, шрифты бренда через `fontFilesFor`), `carousel/build.ts` (`layouts` на входе, `applyTitleScale`), `carousel/versions.ts` (экспорт `editable`), `carousel/pipeline.ts` (запись правок в обучение, автоповтор картинки под флагом), `content/kinds.ts` (`content.lesson` активирует урок дизайна), `posts.ts` (одобрение пишет сигнал).

**Ограничения и допущения.**
- WOFF2 не принимается (как в SA): нужен декодер glyf-преобразования. Принимаются TTF, OTF, WOFF. Также отклоняются TTC, вариативные шрифты и битые файлы с понятным текстом.
- HEIC принимается только если собранный sharp умеет его читать, иначе человеку показывается ясное сообщение.
- Вызовы ИИ в редакторе последовательные (лимит параллелизма шлюза соблюдён).
- Автоповтор: если картинка слайда потеряна и слайд упал на типографику, делается одна попытка на версию, в пределах лимита и только при включённом `content.editor`. Тексты от картинки не зависят.
- «Можно показывать ИИ»: по умолчанию выключено, включает только владелец с подтверждением; для людей на фото нужно ещё согласие. Включённое фото получает класс C1 и публичную видимость (единственное состояние, которое принимает шлюз), выключенное возвращается в C2.
- Уроки дизайна из разных брендов не смешиваются (общие только по флагу `content.shared_lessons`). Кандидат с отклонённым согласованием архивируется при очередной проверке; до неё `designLessonsOf` (D) его ещё показывает. Уроки других областей тоже попадают в промпт композитора (B).
- Режимы «основа/стиль» и сторис-кадр 9:16 не делались (B/E). Замеры эффекта правок (строка 42) относятся к пакету F.

## От V «Видео»

1. **Миграция.** Две новые таблицы `video_projects` и `video_versions` — в `docs/council/wave5-v.sql` (только добавление, `IF NOT EXISTS`); свернуть в `0011_wave5`. Схема Drizzle: `src/lib/db/schema/video.ts` (экспорт добавлен в `schema/index.ts`), список `VIDEO_TABLES`. В `tests/setup-db.ts` (`resetDb`, список `truncate`) добавить `video_versions, video_projects`; после этого `tests/video-db.ts` можно удалить, а в `tests/video-editor.test.ts` заменить `resetVideoDb` на `resetDb`.
2. **Зависимость.** `package.json`: `"mediabunny": "^1.66.0"` (экспорт MP4 в браузере через WebCodecs, грузится только по кнопке «Экспорт»). Нужен `npm install` и обновление lock-файла (в моём клоне пакет скопирован в `node_modules` вручную).
3. **Правки общих файлов (по строке).**
   - `src/middleware.ts`: в исключения matcher добавлено `api/video/projects/[^/]+/export` (файл MP4 до 200 МБ; лимит тела 10 МБ не годится). Маршрут сам требует сессию и флаг.
   - `src/lib/ai/agents/index.ts`: одна строка экспорта `montage-planner` (агент `montage_planner`, feature `montage`).
   - `scripts/seed-demo.ts`: включает флаг `content.video` и создаёт демо-проект «Видео».
4. **Флаг `content.video`**: в демо включён сидом; без флага раздел и все `/api/video/*` отвечают 404. Вкладку «Видео» в `CONTENT_TABS` (nav-config) показывать по этому флагу, если вкладки ещё не подключены интегратором.
5. **Сущность для карточек/аудита (по желанию).** Тип `video_project` пишет аудит через `mutate`; в `entities.ts` не зарегистрирован. Если нужны ссылки/комментарии к ролику — добавить определение (business берётся из `video_projects.business`).
6. **Видео и публикация.** Готовый MP4 прикрепляется к посту Reels как единственный исходник и уходит в существующий `processReel` через `Q.renderPost` (1080x1920, громкость, обложка, согласование `post.publish`). Тихое/ручное оформление поста не меняется. Ручной пакет (файл + подпись + хэштеги + шаги) собирается без ключей.
7. **Расшифровка.** Звук (WAV 16 кГц моно, до 60 с) уходит в Gemini через `transcribeAudio` только после явного согласия человека; без ключа Gemini или при отказе шлюза — ручная вставка текста (в том числе SRT/VTT). Локальный Whisper в браузере не сделан: см. DEFERRED.md.
8. **Размер.** `/content/video` 118 kB First Load JS, `/content/video/[id]` 108 kB (общий 102 kB); редактор и mediabunny подгружаются отдельными чанками только на странице ролика.
9. **Проверка вживую.** Экспорт проверен в Chromium из Playwright (H.264+Opus, 720x1280); на устройствах без H.264/AAC-кодировщика WebCodecs экспорт идёт в VP9/Opus внутри MP4, а сервер нормализует при прикреплении к посту. Перед запуском - один ручной экспорт в Safari и в Chrome на телефоне.
10. **Не про V.** `tests/notify.test.ts` «held back in quiet hours…» зависит от текущего времени (`Date.now()+2h`): в ночные часы (проверено около 03:00 по Риге) падает без связи с пакетом V; весь остальной набор зелёный.

### Выполнено интегратором (V)
Миграция `0012_video` (из `wave5-v.sql`, файл удалён; `tests/video-db.ts` удалён, таблицы в truncate `tests/setup-db.ts`); `mediabunny` в `package-lock.json`; matcher middleware, экспорт `montage-planner`, сид (флаг и демо-проект) на месте; сущность `video_project` в `content/entity-defs.ts`; флаг `content.video` включён по умолчанию (всё в браузере; расшифровка только с согласием или вставкой текста).

## От интегратора (B + D + E + F)

Применено поверх пакета A и правок ревью A: B → D → E → F. Конфликты: `/content/knowledge` (B: бренд-кит, каталог; D: документы, правила, уроки, уроки дизайна; вкладки склеены в одну полосу), `posts/[id]/page.tsx`, `calendar/page.tsx`, `approvals/describe.ts`, `content/{kinds,rules}.ts`, `autopilot/catalog.ts`, `queue.ts`, `DEFERRED.md`.

- Миграция `0011_content_wave5`: `posts.story_asset_ids jsonb`, `social_connections.meta jsonb` (id пользователя Meta вместо псевдо-скоупа `@uid:`, старые значения переносятся), без DROP/RENAME. Таблицы пакетов берутся из миграций; `drizzle-kit push` в setup-файлах пакетов не было.
- Один отпечаток поста: `postFingerprint` (registry): карточка, «Устарел» и доставка используют его; тест `tests/w5-integration.test.ts`.
- `approvePost` не одобряет карусель с непройденными стоп-проверками (любой путь: карточка, Telegram, страница поста).
- `createTaskOnce` (`crm/tasks.ts`): одна задача на `refKey` (блокировка + проверка); используют правила D, F, лаборатория, SEO.
- Сторис из карусели: B строит кадры 9:16 (`posts.story_asset_ids`), E берёт их для формата «сторис» (`mediaIdsFor`), если число кадров совпадает со слайдами.
- Студия читает `?preset=<id>` (карусель с выбранной целью). Флаги: включены `content.carousel/plan/library/trends/knowledge/queue/seo`, `ads.analysis`; выключены `content.editor/video/remix/shared_lessons` (пакеты C, V не входят в сборку, Q5).
- Вкладки «Контент»: Календарь, План, Студия, Библиотека, Знания, Тренды, (Видео), Очередь, SEO, Согласования; «Реклама»: Обзор, Объявления, Анализ, История.
- Не сделано: пакет C (редактор, шрифты, «Можно показывать ИИ» у фото, урок дизайна из правок слайдов), V (видео), живые проверки Gemini/Meta/Threads (нет ключей), Opus-ревью токенов (E) и SSRF (F).

