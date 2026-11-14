# Запросы к владельцам зон

## Пакет 0 (UI/навигация) -> пакет 0a (схема)
- `tasks.draft` (text null) отсутствует в `src/lib/db/schema.ts`. Счётчик «К отправке» сейчас заглушка `src/lib/outbox-count.ts` (возвращает 0, TODO внутри). Когда колонка появится: заменить тело `outboxCount` на `count(*) where done=false and draft is not null` с фильтром по бизнесам (запрос в комментарии файла). Бейдж уже подключён в `src/lib/nav-counts.ts`, сайдбаре и `/more`.
- `src/lib/time.ts`: когда появится `parseRigaLocal`, `DateTimeField` (`src/components/ui/datetime.ts`, функция `rigaLocalToIso`) можно перевести на неё. Сейчас там своя Intl-реализация с тестируемым поведением (Рига, переход на летнее время).

## Пакет 0 (UI/навигация) -> пакет A (поиск)
- `src/app/api/search/route.ts` + `search()` в `src/lib/crm/service.ts`: добавить в ответ `hits` с `kind: "Задача"` (`href: /tasks?task=<id>` или `/tasks`, `title`, `sub` = срок) и `kind: "Запись"` (`href: /bookings?...`, `title`, `sub` = время по Риге, `biz: "polar"`). Палитра ⌘K уже показывает любые hits из ответа без правок.

## Пакет 0 -> пакет A (задачи)
- `/tasks?tab=outbox` (вкладка «К отправке») и `/tasks?new=1` (открыть форму) — ссылки из навигации/«Создать» ведут на них; сейчас страница `/tasks` их игнорирует.
- `/crm/deals?new=1` и `/crm/contacts?new=1` — то же: открыть форму создания.

## Пакет 0 -> все пакеты (использование общих компонентов)
- Импорт: `@/components/ui/dialog` (`Dialog`, `Sheet`), `@/components/ui/toast` (`useToast`), `@/components/ui/not-connected`, `@/components/ui/date-time-field`, `@/components/ui/datetime` (`fmtDateTime`, `rigaLocalToIso`), `@/components/ui/contact-link` (`ContactLink`, `waHref`, `telHref`), `@/lib/api-client` (`api`, `errorMessage`). Импорт `@/components/ui` без подпути по-прежнему даёт старый `ui.tsx` (Icon, PageHeader, Pill…).

## От пакета 0 (foundation) -> пакет A
- `src/app/(app)/campaigns/page.tsx` (стр. ~42): в карту статусов рассылки добавьте `prepared: ["Подготовлена вручную", "info"]` — enum `campaign_status` получил значение `prepared` (миграция 0002), без этого `tsc` падает с TS7053.

## Пакет C -> пакет A (карточка контакта, автозадачи)
- `src/app/(app)/crm/contacts/[id]/page.tsx` (только Polar): подключить блок абонементов: `import { ContactPasses } from "@/components/passes"` и `<ContactPasses contactId={c.id} contactName={c.name} />` (серверный компонент, продажа/продление/отмена внутри). Кнопка «Записать» на карточке: ссылка `/bookings/new?contact=<id>`.
- Обработчик `on("booking_created")` (автозадача «Отправить подтверждение»): текст и ключ дедупликации брать из `bookingConfirmation(bookingId)` (`@/lib/crm/bookings`): `{ text, refKey, contactId, startsAt }`; `refKey = booking:<id>:<startsAt ISO>`, задача `draft = text`. Событие шлётся при создании ручной записи и при переносе (новая `startsAt` даёт новый refKey, повтор с тем же временем дубля не создаёт).
- Обработчик `on("booking_no_show")`: учитывать `getSetting("polar.noShowPolicy").createTask`; текст — `rules.no_show`.

## Пакет C -> пакет 0 (настройки)
- В `src/lib/settings-defaults.ts` добавить ключ `"polar.confirmText": string` (дефолт — константа `DEFAULT_CONFIRM_TEXT` из `src/lib/crm/bookings.ts`). Пока ключа нет, `getConfirmText()/setConfirmText()` читают/пишут его без типов (`as never`), всё работает; после добавления ключа касты можно убрать.

## Пакет C -> пакет A (settings/page.tsx, бренд-кит HomeStory)
- `POST /api/settings` для `section: "brand"` теперь принимает `business: "polar" | "homestory"` (по умолчанию polar). Форме бренд-кита в `settings/page.tsx`/`forms.tsx` нужно: переключатель бизнеса (или два блока), `getBrand(business)` для загрузки значений и передача `business` в теле запроса. Без этого HomeStory-кит по-прежнему не редактируется в UI (сам API уже готов).

## Пакет B -> пакет 0 (схема/события)
- `quotes`: нужна колонка `vat jsonb` (снапшот режима PVN на момент отправки). Сейчас `computeTotals` в `src/lib/quote.ts` берёт НДС из текущих настроек, поэтому смена режима PVN меняет итоги уже отправленных КП (в форме реквизитов есть предупреждение). После добавления колонки достаточно читать её в `computeTotals` и писать в `sendQuote`.
- `events.ts`: нет события `debt_reminder`. Кнопка «Напомнить» на `/finance` сейчас открывает готовый текст (WhatsApp/копирование) и задач не создаёт. Если нужна авто-задача, добавьте `debt_reminder: { orderId; contactId; amountCents }` в `CrmEvents`, и B начнёт вызывать `emit`.

## Пакет B -> пакет A (service.ts)
- `moveOrder` не проверяет этап по виду заказа: проверка сделана в `PATCH /api/orders/[id]` (`assertStageForKind` в `src/lib/orders.ts`). Если другие вызовы `moveOrder` появятся, можно вызвать её и там.

## Пакет A -> пакет 0 (навигация, nav-counts, instrumentation)
- `SETTINGS_ITEMS` (`components/nav-config.ts`): нет пункта для правил автозадач. Они живут в `/settings#rules` (секция «Автоматические задачи» на странице настроек); при желании добавить пункт «Автозадачи» с этим href.
- Бейдж инбокса в `nav-counts`: считать диалоги с `slaDueAt is not null` («Ждут ответа»), а не `unread > 0`: ручные диалоги не имеют непрочитанных, но могут ждать ответа.
- Новый файл `src/instrumentation.ts` (создан пакетом A): регистрирует правила автозадач (`registerRules()`) при старте Node-сервера; воркер регистрирует их в `ensureDefaultAutomations()`. Для `next dev` не задавайте `NODE_ENV=production` (из `dev-env.sh`), иначе edge-сборка падает с EvalError.
- Новые API вне списка A: `/api/team`, `/api/team/[id]`, `/api/automations/rules`, `/api/import/contacts`, `/api/export/[kind]`.
- `/tasks?task=<id>` теперь подсвечивает задачу (для поиска ⌘K).

## Пакет A -> пакет B (orders, service.moveOrder)
- `orderMessage(o, contact, stage, reviewUrl = "")` остаётся синхронной; ссылку на отзыв больше не зашита: передавайте `await getSetting("homestory.reviewUrl")` в `orders/[id]/route.ts`.
- `moveOrder` теперь: проверяет этап по виду заказа (UserError 422), при ненастроенном канале не создаёт «призрачный» диалог, а заводит задачу «К отправке» (refKey `order:<id>:<stage>:msg`) и возвращает `sent: { ok:false, manual:true, text, taskId, error }`: в диалоге этапа предложите «Копировать» и «К отправке». В конце вызывает `emit("order_stage", { orderId, contactId, from, to })`; повторный перенос на тот же этап не дублирует задачи (refKey).

## Пакет A -> пакет C (поиск, записи)
- `/api/search` отдаёт записи Polar с `href = /bookings?d=<YYYY-MM-DD>`: страница `/bookings` должна принимать параметр `d`.
- Обработчик `booking_created` подключён: создаёт задачу-черновик подтверждения по `bookingConfirmation()` и закрывает задачу «новая заявка» клиента. `booking_no_show` учитывает `polar.noShowPolicy.createTask`.
- QA P1-11 (бренд HomeStory в `api/settings`, переключатель бизнеса в форме бренд-кита) остаётся за C: форма в `settings/page.tsx` не менялась пакетом A, кроме секции «Автоматические задачи».
