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

## От C «Редактор, шрифты, фото, обучение»

## От D «План, библиотека, тренды, знания»

## От E «Публикации и подключения»

## От F «Реклама, SEO, Лаборатория, Автопилот»

## От V «Видео»
