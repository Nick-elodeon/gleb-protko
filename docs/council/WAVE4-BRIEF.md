# Бриф разработчика волны 4 «Клиент и публичные страницы» — контракт пакета 4-0

Главное: docs/council/ROADMAP.md (раздел «Волна 4», «Общие правила»), SPEC.md §3.19 (каркас публичных страниц), §4.9 (таблицы), §9.5–9.6 (публичная зона, сессии, step-up), DECISIONS.md D-44 (одна зона, одна таблица ссылок), D-45 (Altegio, /book — заявка), D-46 (анкета), QUESTIONS.md Q1/Q10 (ответы по умолчанию). Порядок работы, базы, порты, браузерная проверка — как в WAVE3-BRIEF.md (свои gp_<пакет>, gp_<пакет>_test, порт 34NN, копия репозитория, не коммитить).

Пакет 4-0 сделан первым. Ниже — что уже есть и как им пользоваться. Код: `src/lib/links/**` (точка входа `@/lib/links`, только сервер), `src/app/(public)/layout.tsx`, `src/app/(public)/_components/shell.tsx`, `src/middleware.ts`, `src/lib/auth/totp.ts`. Пример целиком — демо-страница `src/app/(public)/p/**` (работает при `ALLOW_DEMO=1` или вне production).

## 1. Ссылка клиента (`client_links`)

```ts
import { createLink, revokeLinksFor, linksFor } from "@/lib/links";

const { token, url, expiresAt } = await createLink(tx, {
  purpose: "order",                       // quote | order | measure | feedback | waiver | book
  ref: { type: "order", id: order.id },   // тип из реестра src/lib/entities.ts
  contactId: order.contactId,             // для «Ссылки клиента» в карточке и 4C
  business: "homestory",                  // ОБЯЗАТЕЛЬНО, если объект создан в этой же транзакции
  lang: contact.language,                 // ru сейчас; lv/en — когда будут тексты
  ttlDays: 120,                           // по умолчанию LINK_TTL_DAYS[purpose]: quote 45, order 120, measure 14, feedback/waiver/book 30
  data: { quoteVersion: 3 },              // мелочи для страницы; C3-данных сюда не класть
}, actor);
```

- `token` (32 байта, base64url, 43 символа) возвращается **один раз**: положите `url` в сообщение/черновик и забудьте. В базе только `sha256(token)`. Токен не писать в БД, аудит, `domain_events`, задачи, логи, `console.*`. Показать ссылку повторно нельзя — только выпустить новую (`createLink`) и при необходимости отозвать старую.
- Префиксы URL: quote → `/q/`, order → `/o/`, measure → `/measure/`, feedback → `/f/`, waiver → `/w/`, book → `/book/` (`linkPath`, `linkUrl`, `PURPOSE_PREFIX`).
- Отзыв: `revokeLink(tx, linkId, actor)` или `revokeLinksFor(tx, ref, actor, purpose?)` (например, новая версия КП отзывает ссылку старой). Аудит пишется сам (`client_link`, `link_created` / `status`).
- Список для карточки: `linksFor(ref)` → строки без токенов (`views`, `firstSeenAt`, `lastSeenAt`, `submits`, `expiresAt`, `revokedAt`).

## 2. Публичная страница

Папка своего пакета: `src/app/(public)/<префикс>/[token]/page.tsx` (4A: `q`, `o`, `measure`; 4B: `f`; 4C: `w`, `book`). Layout `(public)` уже даёт: без меню и провайдеров панели, `noindex`, `referrer: no-referrer`, динамический рендер (нужен для nonce).

```tsx
import { openLinkPage, normBusiness, normLang } from "@/lib/links";
import { PublicShell, PublicCard, PublicButton, Honeypot, SentNotice, LinkGoneView } from "../../_components/shell";

export default async function OrderPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ sent?: string }> }) {
  const { token } = await params;
  const r = await openLinkPage(token, "order", { count: !(await searchParams).sent });   // считает просмотр, шлёт link.viewed
  if (!r.ok) return <LinkGoneView />;                     // редкая гонка: middleware уже ответил 410
  const business = normBusiness(r.link.business);
  return <PublicShell business={business} lang={normLang(r.link.lang)}>…</PublicShell>;
}
```

- **Проверку токена для GET делает middleware**: неизвестный, чужой (другое назначение), просроченный, отозванный токен или удалённый объект → 410 ещё до страницы. На странице не надо и нельзя делать свой «ссылка недействительна».
- `r.entity` — строка объекта из реестра (`loadEntity`). Отдавайте на страницу только нужные поля; C2 — минимум (имя без фамилии, номер заказа), C3 — никогда, кроме самой анкеты 4C.
- Бренд: цвет бизнеса только в логотипе (`PublicShell`) и главной кнопке (`PublicButton business`). Шрифт Onest приходит из корневого layout.
- Язык: `lang` ссылки → `<PublicShell lang>` ставит `lang` на обёртку. Строки страницы держите словарём `{ ru: …, lv?: …, en?: … }` с запасным `ru` (как `t()` в `src/lib/links/i18n.ts`). Сейчас всё по-русски.
- Внешних ресурсов нет: CSP разрешает скрипты только с nonce, картинки/шрифты/запросы — только свой origin и `data:`/`blob:`. Фото клиента — через свой route handler под префиксом (`/o/<token>/photo/<id>`), он тоже проходит проверку токена в middleware.
- Свой `<Script>` (если вдруг нужен): `nonce={r.nonce ?? undefined}`. Inline-обработчики (`onclick="…"`) и `javascript:` не работают — это намеренно.

## 3. Публичный POST

Один хелпер для всех форм: `src/app/(public)/<префикс>/[token]/<действие>/route.ts`.

```ts
import { z } from "zod";
import { publicPost, formBool, formOptional } from "@/lib/links";
import { emit, mutate } from "@/lib/mutate";

export const POST = publicPost({
  purpose: "quote",
  action: "accept",                       // ключ лимита, поле события, ?sent=accept
  schema: z.object({ agree: formBool, note: formOptional(z.string().max(2000)) }),
  // rate: { max: 10, windowMs: 600_000 } (по умолчанию на ip+маршрут), linkRate: { max: 30, windowMs: 3_600_000 } (на ссылку)
  handle: async (tx, { link, entity, data, ipHash, actor }) => {
    await mutate(tx, { entityType: "quote", entityId: link!.refId, actor, changes: { status: ["sent", "accepted"] },
      event: { name: "quote.accepted", data: { quoteId: link!.refId }, business: link!.business } });
    // return { redirect: "…" } — необязательно; по умолчанию 303 на страницу с ?sent=accept
  },
});
```

Хелпер по порядку: same-origin (`Sec-Fetch-Site`, иначе `Origin`; `Origin: null` от форм с no-referrer пропускается) → лимит по ip-хешу и маршруту (до поиска токена, перебор не помогает) → ссылка (тот же 410) → лимит на ссылку → размер (64 КБ JSON/форма, 10 МБ multipart) → honeypot `website` (заполнен — «успех» без записи) → zod (400 «Проверьте данные…») → **одна транзакция**: ваш `handle` + событие `link.submitted` + счётчик `submits`. Ошибка в `handle` откатывает всё.

- Форма без JS: `<form method="post" action={\`/q/${token}/accept\`}>` + `<Honeypot />` → 303 обратно на страницу с `?sent=accept`. Это основной путь (быстро на телефоне, JS не нужен).
- `fetch` с `content-type: application/json` → ответы JSON (`{ ok: true }` или `{ error }`, `json` из `handle`).
- Файлы: multipart, файлы в `ctx.form` (`FormData`) — проверяйте `validateUpload()` из `src/lib/files`.
- Нужно ответить 410 изнутри (КП уже принято, ссылка «потрачена»): `throw new LinkGone()`. Любая ошибка с `httpStatus` 4xx отдаётся её текстом.
- `ipHash` — псевдонимный ip (для подписи анкеты 4C, `audit_log.ip_hash`). Сырой ip нигде не хранить.
- Форма без ссылки (`/book`, 4C): `purpose: null`; объект для события верните `{ entity: { type, id } }`. Лимит по ip обязателен (по умолчанию есть).

## 4. 410 и 429

- Один текст для всех случаев: `GONE_TITLE`/`GONE_TEXT` (`src/lib/links/gone.ts`), без бренда и без подсказки, чем был токен. `goneResponse(asJson)` — для своих route handlers (фото, файлы). Свои тексты «ссылка устарела / отозвана» не писать: перебором их можно различить.
- 429: `tooManyText(sec)` — «Слишком много попыток. Подождите N мин. и попробуйте снова.»; `tooManyResponse()`; для API — `throw new RateLimited(sec)` (`route()` отдаст JSON 429).
- Свои лимиты: `hitRate(key, {max, windowMs})` / `enforceRate()` / `peekRate()` + `clearRate()` (паттерн «считать только неудачи» — как вход).

## 5. События (`domain_events`)

Уже есть (тип в `src/lib/mutate.ts`, сущность — объект ссылки, актор `client_link`):
- `link.viewed` `{ linkId, purpose, views, first }` — открытие (повтор в течение 10 мин не считается; превью Telegram/WhatsApp не считаются). 4A: «КП открыто 3 раза» = правило по `views`.
- `link.submitted` `{ linkId, purpose, action }` — любой принятый публичный POST.

Свои события пакеты добавляют в `DomainEvents` (запрос владельцу `mutate.ts` в requests-w4.md, до этого — приведение типа как в волне 3) и эмитят **в той же транзакции** через `mutate({event})`/`emit(tx, …)`. Предлагаемые имена: 4A `quote.viewed` (не нужно — есть `link.viewed`), `quote.accepted`, `quote.question_asked`, `measure.request_submitted`; 4B `feedback.received` `{feedbackId, rating, channel}`; 4C `waiver.signed` `{waiverId, result}`, `consent.given`/`consent.withdrawn`, `booking.requested`. Событие существует, только если у него есть потребитель (D-03) — правило движка или уведомление.

## 6. Бюджет JS (<150 КБ на публичной странице)

- Сейчас: `/p`, `/p/[token]` — **103 КБ** First Load JS (это общий рантайм Next 102 КБ; своего клиентского JS 0). Запас ~45 КБ на всё.
- Страница — серверный компонент; формы — обычный `method="post"`. Клиентские острова (`"use client"`) только если без них нельзя (подпись пальцем в 4C, пересчёт суммы в 4A), маленькие и без импорта UI-кита панели (`@/components/ui/**` тянет Sheet/Dialog/иконки) и без `date-fns`/`zod` на клиенте.
- Проверка: `npm run build` в копии → строка маршрута в таблице «First Load JS» ≤ 150 kB; число записать в отчёт пакета.

## 7. Middleware, CSP, логи

- `src/middleware.ts` (владелец 4-0) работает в Node runtime и делит пути на зоны. Публичные префиксы: `q o measure f w book p` (`PUBLIC_PREFIX` в `src/lib/links/token.ts`). Новый префикс — только запросом.
- На каждый публичный ответ: `Content-Security-Policy: default-src 'self'; script-src 'nonce-…' 'strict-dynamic'; … form-action 'self'; frame-ancestors 'none'`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex`, `Cache-Control: no-store`, `X-Frame-Options: DENY`. Панель и `/login` — без изменений.
- Токен в логах: middleware и `publicPost` пути не логируют; в своём коде для любых логов — `maskPath(pathname)` (`/o/***`) и никогда `console.error(err)` с объектом ошибки Postgres (в нём параметры запроса).
- **Старая ссылка КП** `/q/<22 символа>` (`quotes.token`) middleware пропускает как есть, её route handler `src/app/q/[token]/route.ts` ставит свои заголовки (кнопка печати inline). 4A: Next не даст держать `src/app/q/[token]/route.ts` и `src/app/(public)/q/[token]/page.tsx` одновременно — перенесите старый обработчик в `src/app/(public)/q-legacy/[token]/route.ts` и попросите в requests-w4.md переписать в middleware строку `legacyQuote` на `NextResponse.rewrite('/q-legacy/<token>')`. Старые ссылки должны продолжать открываться (тест есть в `tests/public-zone.test.ts`).

## 8. 2FA и step-up (для 4C и всех, у кого «опасные» действия)

- Включение — «Настройки → Профиль → Двухфакторный вход» (только владелец): QR/ключ, первый код, 10 резервных кодов (scrypt, одноразовые). Вход: пароль → код (или резервный), «запомнить устройство» 30 дней. Без 2FA всё как раньше.
- Серверный хелпер: `await requireStepUp(session, { code? })` из `@/lib/auth/totp` — без 2FA пропускает; иначе требует код за последние 5 минут, бросает `StepUpRequired` (403 `{ error, stepUp: true }`). Уже стоит на смене пароля, сохранении/удалении ключа ИИ, выгрузке CSV (`stepUpSatisfied` + страница `/settings/step-up?next=…` для GET-скачиваний), выключении 2FA и новых резервных кодах.
- Клиент: `const { guard, dialog } = useStepUp()` из `@/components/security/step-up`; `await guard(() => call(), (r) => r.stepUp === true)`, `{dialog}` в разметке — диалог спросит код и повторит действие.
- 4C: «Показать ответы анкеты» (`health.details.read`) — `requireStepUp` + запись `read_c3` в аудит.

## 9. Тесты

- Свои тесты в `tests/<пакет>*.test.ts`; образец — `tests/public-zone.test.ts` (ссылки, 410, POST, CSP через `NextRequest`) и `tests/totp.test.ts` (мок `next/headers` с банкой cookies).
- Обязательные для каждой публичной страницы пакета: одинаковый 410 (чужой/просроченный/отозванный/выдуманный токен) на GET и POST; honeypot; 429; событие в `domain_events` после POST; в базе нет токена.
- Новые таблицы — в truncate `tests/setup-db.ts` (через запрос интегратору).

## 10. Запросы

Правка чужого файла, новый префикс, новое событие, колонка — запись в `docs/council/requests-w4.md`: кому, что, зачем; у себя — обходной путь. Миграцию не генерировать: `0008_wave4_0.sql` от 4-0 уже лежит, интегратор объединит в `0008_wave4` при слиянии.
