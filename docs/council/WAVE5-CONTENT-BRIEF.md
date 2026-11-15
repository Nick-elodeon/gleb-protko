# Бриф волны 5 «Контент» (перенос Social Assist) — контракт пакета A

Главное: `docs/council/SOCIAL-ASSIST-PORT.md` (разделы 3 — решения по функциям, 4 — архитектура, 5 — твой пакет, 9 — чек-лист приёмки). Порядок работы, базы, порты, браузерная проверка — как в `WAVE3-BRIEF.md` (свои `gp_<пакет>` и `gp_<пакет>_test`, порт 35NN, копия репозитория, не коммитить). Запросы на правку чужих файлов — `docs/council/requests-w5.md`.

Пакет A сделан. Ниже — что есть и как этим пользоваться. Ответы на вопросы раздела 8 приняты по умолчанию: интерфейс только RU; язык контента LV/RU/EN; публикация — Instagram + ручная выгрузка для остальных каналов; общие уроки между брендами выключены (`content.shared_lessons`); публичного вида для клиентов нет; фото людей в Gemini не уходят (класс ассета C2+). Ключа Gemini в среде нет: всё тестируется на фикстурном клиенте.

## 1. ИИ: только через шлюз

Нельзя: импортировать `@anthropic-ai/sdk`, `src/lib/ai/client.ts`, `src/lib/ai/gemini-client.ts`, `src/lib/ai/gateway.ts` вне `src/lib/ai/**`; писать `fetch` к `api.anthropic.com` / `generativelanguage.googleapis.com`; ставить Google/OpenAI SDK. Это проверяют тесты `tests/ai-gateway.test.ts` и `tests/ai-providers.test.ts`. Всё берётся из `@/lib/ai`.

### 1.1 Текстовый агент (Claude или Gemini)

```ts
import { z } from "zod";
import { defineAgent, runAgent } from "@/lib/ai";

export const composer = defineAgent({
  key: "carousel_composer",               // a-z0-9_; виден на «ИИ и бюджет»
  title: "Композиция карусели",
  purpose: "Собирает слайды и подпись по брифу, бренду и фактам товара.",
  model: "main",                           // fast | main (Claude); владелец может поменять
  provider: "anthropic",                   // НОВОЕ: "gemini" — тот же контракт через Gemini (модель текста из настроек)
  feature: "carousel",                     // НОВОЕ: расход по фичам (ai_runs.feature)
  input: z.object({ postId: z.string().uuid(), brief: z.string() }),
  output: carouselComposition,             // zod из @/lib/content-core
  context: async (entity, input) => ({
    facts: { brand: …, preset: …, lessons: … },          // только C0/C1
    untrusted: [research.untrusted()],                    // страницы, тренды, транскрипты — всегда сюда
    imageAssetIds: [assetId],                             // НОВОЕ: картинки ссылками; шлюз пускает только public + C0/C1
    business: "homestory",
  }),
  approval: null,                          // черновик; публикация — отдельным post.publish
  budgetHint: { maxOutputTokens: 16000, timeoutMs: 120_000 },
  humanForm: { title: "Собрать слайды вручную" },
  validate: (out, ctx) => [...],           // числа и цены — только из фактов
  apply: async (out, ctx) => { /* записать post_versions, emit post.version_created */ },
});

const r = await runAgent("carousel_composer", { type: "post", id }, input, actor, { business: "homestory", idempotencyKey });
// r.mode === "ai" → r.output; "manual" → r.aiStepTaskId (задача ai_step с формой из output), r.reason
```

Причины ручного шага (`r.reason`): `no_key`, `paused`, `disabled`, `budget`, `agent_budget`, `depth`, `special_category` (здоровье/анкета/секреты), `no_ai_contact`, `asset_class` (фото C2/C3/private), `image_limit`, `voice_limit`, `ai_failed`, `forced`. Текст для UI — `REFUSAL_TEXT[reason]`.

Правила: числа и деньги считает код; контекст — C0/C1; тексты клиентов, фото людей, здоровье — никогда; недоверенный текст — только в `untrusted` (агент с ним получает лишь инструмент вывода).

### 1.2 Картинка (Gemini)

```ts
import { generateImage, imageAllowance, AiUnavailable, REFUSAL_TEXT } from "@/lib/ai";

const left = await imageAllowance({ type: "post", id: postId });       // { perPostLeft, todayLeft } — показать до кнопки
try {
  const r = await generateImage({
    agentKey: "slide_image", feature: "image",
    prompt: "Фон слайда: тёплый вечерний свет, гирлянда на окне, без людей, без текста",
    referenceAssetIds: [productPhotoId],   // только assets.visibility=public и data_class C0/C1, иначе asset_class
    untrusted: [{ source: "web:shop.lv", text: productTitle }],
    aspect: "4:5", count: 1,
    entity: { type: "post", id: postId }, business: "homestory", createdBy: userId,
  });
  // r.images[0].data (Buffer), .mime, .sha256 → сохранить как asset: source 'ai', data_class 'C1', visibility 'public'
} catch (e) {
  if (e instanceof AiUnavailable) { /* ручной путь: своё фото / каталог / типографика; текст REFUSAL_TEXT[e.reason] */ }
  else throw e;                          // ошибка модели: строка ai_runs уже failed
}
```

Шлюз сам: проверяет паузу, ключ Gemini, бюджет (резерв ≥ 4 ц. на картинку ДО вызова), лимиты на пост и в день, слова о здоровье, маскирует ПДн, пишет `ai_runs` (provider `gemini`, modality `image`, `units.images`, хэш промпта и id ассетов — без байтов).

Как сделать фото «можно показывать ИИ»: `assets.data_class = 'C1'` и `visibility = 'public'` (пакет C — переключатель в библиотеке фото с отметкой владельца; по умолчанию загрузки C2).

### 1.3 Голос (Gemini)

```ts
import { transcribeAudio } from "@/lib/ai";
const { text } = await transcribeAudio({ agentKey: "voice_transcriber", audio, mime: "audio/webm", seconds, language: "lv", createdBy });
// text — недоверенный ввод человека: дальше в бриф как untrusted, не как факт
```
Запись не хранится шлюзом. Лимит в час — настройка. Основной STT остаётся `src/lib/stt.ts` (Telegram).

### 1.4 Настройки

«Автопилот → ИИ и бюджет» → «Ключ Gemini»: ввод ключа (только владелец, step-up при 2FA, шифрование как у ключа Claude, клиенту — только `…last4`), «Модели и лимиты»: модель картинок (по умолчанию `gemini-3.1-flash-lite-image`), текста и голоса (`gemini-3.8-flash`), картинок на пост (4), в день (20), голосовых в час (20). Статус для UI: `(await aiStatus()).gemini`. Агенты `slide_image` и `voice_transcriber` видны в списке агентов (вкл/выкл, свой лимит).

Цены (`src/lib/ai/pricing.ts`): Gemini из прайса SA от 2026-11-15, неизвестная модель — по самой дорогой; перепроверить в день включения ключа.

## 2. Безопасный fetch

```ts
import { safeFetch, SafeFetchError } from "@/lib/safe-fetch";
try {
  const page = await safeFetch(url, { accept: /^text\/html|^application\/xhtml/, maxBytes: 2_000_000, timeoutMs: 10_000 });
  if (!page.ok) …                        // 4xx/5xx возвращаются, не бросаются
  const html = page.text();              // разбор — у себя (B: товар, F: SEO, D: RSS)
  ctx.untrusted.push(page.untrusted());  // в модель — только так
} catch (e) {
  if (e instanceof SafeFetchError) showError(e.userText);   // код e.code: blocked_address, timeout, too_large, …
}
```
Любой URL от человека или со страницы — только через `safeFetch` (запрещено: `fetch(userUrl)`). Он резолвит DNS сам, запрещает loopback/private/link-local/CGNAT/metadata/IPv6-трюки, соединяется с проверенным адресом (rebinding), перепроверяет каждый редирект, ограничивает время и размер (после распаковки), не пускает к хостам моделей. Для тестов: опции `resolver` и `transport` (см. `tests/safe-fetch.test.ts`). Робот: `SAFE_FETCH_USER_AGENT`; robots.txt проверяет вызывающий (F, B-краулер).

## 3. Схема (миграция `drizzle/0010_content_foundation.sql`, только CREATE/ADD)

Новые таблицы — `src/lib/db/schema/content-foundation.ts` (список `CONTENT_FOUNDATION_TABLES`): `post_versions`, `post_slide_signals`, `design_lessons`, `brand_fonts`, `plan_runs`, `knowledge_entries`, `catalog_sources`, `catalog_items`, `product_research`, `trend_cards`, `manual_trends`, `viral_videos`, `library_tags` (уникально по бизнесу, без регистра; лимит `LIBRARY_TAG_LIMIT=100`), `post_tags`, `post_favorites`, `social_connections` (токен только `encrypt()` в `token_cipher`), `publication_deliveries` (`request_key` уникален, статусы `DELIVERY_STATUSES`, `unknown` — финальный до решения человека), `ads_ad_daily`, `ads_activity`, `ads_analysis_runs`, `ads_lessons`, `ads_backtests`, `seo_audit_runs`, `remix_projects`, `remix_variants`, `api_tokens` (только хэш).

Новые колонки:
- `posts`: `composition` (схема v2), `preset`, `origin`, `current_version` (0 = версий нет, старые посты), `idea_id`, `quality`, `lesson_snapshot`. `frames` остаётся для старых постов.
- `content_ideas`: `business` (null у старых), `status` (new/planned/in_work/done/dropped; старые `used=true` → `done`), `planned_at`, `details`, `source`, `post_id`, `plan_run_id`, `updated_at`.
- `brand`: `website_url`, `locale`, `typography`, `kit_assets`, `kit_rules`, `about`, `niche_keywords`, `trend_geo`, `competitors`, `share_design`.
- `ai_runs`: `provider`, `modality`, `feature`, `units`, `reserved_cents`. `ai_config`: ключ Gemini (`gemini_key_*`), модели, лимиты.

Отпечаток `post.publish` («Устарел»): для постов с `current_version > 0` включает версию и композицию; у старых — прежний (ожидающие решения не устаревают от миграции). Новая версия поста → `current_version++` → старое согласование «Устарел».

## 4. Общая библиотека `@/lib/content-core` (чистые функции, тесты `tests/content-core/*`)

`carouselComposition` (zod-схема v2, роли, стратегии визуала, provenance), `validateCarouselCompositionForBrief`, `applyExactSlideCopyRevision` + `slideCopyRevisionInstruction` (правка текста без модели), `assessCarouselQuality` (SA) + `assessGpCarousel`/`gpContentIssues` (медобещания, цены не из брифа, LV без диакритики, запреты бренда) + `ISSUE_LABEL` (русские подписи для `checks`), `lintSlideLayouts` + `carousel-layout` (SlideLayout v2, `layoutToSvg`) + `carousel-theme` (контраст), `STYLE_PRESETS`/`presetSlideRange`, `upcomingOccasions`/`easter` (сезоны LV/ЕС), `trends` (парсеры RSS/Википедии, чёрный список тем), `rankViral`/`velocityOf`/`viral-parsers`, `ads-insights` (`judge`, `qualifies`, `rankAds`, `buildActions`, пороги SA), `seo-audit-report` (`buildReport`, `diffReports`, `shareSummary`) + `seo-types`. Нельзя добавлять туда I/O (`fetch`, `process.env`, БД) — проверяется тестом.

## 5. Как регистрировать своё

| Что | Где | Правило |
|---|---|---|
| Сущность (карточка) | `src/lib/content/entity-defs.ts` — уже есть: `content_idea`, `post_version`, `design_lesson`, `trend_card`, `plan_run`, `publication_delivery`, `social_connection`, `ads_analysis_run`, `seo_audit_run`, `knowledge_entry` | новые типы — в конец `CONTENT_ENTITY_DEFS`; поля истории дописывать в `fields`; не импортировать `@/lib/entities` из defs |
| Вид согласования | `src/lib/content/kinds.ts` (`CONTENT_KINDS`): `content.plan` (D), `content.lesson` (C/F), `content.connect` (E), `ads.hypothesis` (F) | свой `run` добавляет пакет-владелец вида; новые виды — в конец + в `KNOWN_KINDS` (`approvals/types.ts`) через запрос |
| Правило движка / консьюмер | свой файл `src/lib/content/<пакет>/rules.ts`; одна строка `import "./<пакет>/rules";` в конец `src/lib/content/rules.ts` | `enabled: false` и уровень У0–У1 по умолчанию |
| Событие | `DomainEvents` в `src/lib/mutate.ts` (уже: `post.version_created`, `post.approved`, `delivery.status_changed`, `content.plan_ready`, `content.lesson_candidate`, `social.connection_changed`, `ads.analysis_finished`, `seo.audit_finished`) | emit в той же транзакции; без токенов, C3 и байтов; эмитить только при наличии потребителя |
| Каталог Автопилота (CATALOG) | `src/lib/autopilot/catalog.ts` | новые строки — в конец, ключ = ключ правила |
| Право | `can.ts`: `content.write` (владелец, менеджер, SMM), `content.publish`, `content.lesson`, `content.connect` (владелец), `ads.read`, `ads.analyze` (владелец, менеджер), `seo.run` (владелец, менеджер, SMM) | новое действие — строка для всех ролей + строка в `tests/wave0.test.ts` TABLE |
| Фиче-флаг | `src/lib/auth/flags.ts` (`CONTENT_FLAGS`, все выключены): `content.carousel`, `content.editor`, `content.plan`, `content.library`, `content.trends`, `content.knowledge`, `content.queue`, `content.video`, `content.remix`, `content.seo`, `ads.analysis`, `content.shared_lessons` | страница проверяет флаг на сервере (`loadFeatureFlags`) и отдаёт 404/пустое состояние, если выключен |
| Вкладка | `src/components/nav-config.ts`: `CONTENT_TABS`, `ADS_TABS` с `flag` | свою вкладку уже вписал A; менять порядок/добавлять — запросом; `ContentTabs` показывает только включённые |

## 6. Владение общими файлами

Ведёт A: `src/lib/db/schema/content-foundation.ts` и колонки волны 5 в `content.ts`/`core.ts`/`ai.ts`, `drizzle/0010_*`, `src/lib/ai/**`, `src/lib/safe-fetch.ts`, `src/lib/content-core/**`, `src/lib/content/{kinds,entity-defs,rules}.ts`, `nav-config.ts` (списки волны 5), `approvals/registry.ts`/`types.ts`, `entities.ts`, `auth/can.ts`, `auth/flags.ts`, `mutate.ts` (DomainEvents), `tests/setup-db.ts`.
Остальные пакеты **только дописывают в конец списков** (сущности, виды, импорты правил, события, флаги, действия) и пишут строку в `requests-w5.md`. Колонки и таблицы — **не генерировать миграции**: описать в `requests-w5.md`, у себя — `drizzle-kit push` на свою базу; интегратор сделает `0011_wave5`. Новые таблицы — в truncate `tests/setup-db.ts` (через запрос).

## 7. Бюджеты и тесты

- JS: страница панели ≤ 180 КБ First Load (сейчас `/autopilot/ai` 120 КБ, `/content/studio` 116 КБ, общий рантайм 102 КБ). Тяжёлое (редактор слоёв C, видео V: Whisper/WebGPU, opentype) — только `dynamic(() => import(...), { ssr: false })` по действию пользователя; `content-core/carousel-layout` на клиенте можно, `zod`-схемы — да, `sharp/satori` — никогда.
- Сборка: `npm run build` в своей копии с `NODE_OPTIONS=--max-old-space-size=3072`, число First Load для своих страниц — в отчёт.
- Тестовые базы: `gp_b5_test`, `gp_c5_test`, `gp_d5_test`, `gp_e5_test`, `gp_f5_test`, `gp_v5_test` (пустые; миграции накатит `resetDb`). Dev-базы: копия `gp_a5_mig4` (gpdev волны 4 + 0010) → `gp_<пакет>5`. Порты: B 3502, C 3503, D 3504, E 3505, F 3506, V 3507.
- Тесты ИИ — только фикстуры: `setFixtureClient` (Claude, `tests/ai-setup.ts` → `fixture()`), `setGeminiFixture` (Gemini, образец `gfix()` в `tests/ai-providers.test.ts`). Сети в тестах нет. Тесты fetch — `resolver`/`transport` у `safeFetch`.
- Было 754 теста, после A — 946. Все должны оставаться зелёными.
