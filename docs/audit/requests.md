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
