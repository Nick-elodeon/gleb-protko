
## Пакет 0B (UI-кит и навигация) — контракты и запросы

**Контракт 0A ↔ 0B (подтверждён, уже в коде 0A).** Меню читает `session.job`, `session.role`, `session.businesses`, `session.flags`, `session.features` и `can(session, "nav.<id>")`. Единственная точка входа — `src/lib/nav-role.ts` (`visibleNav(session)`, `barKey(session)`); `(app)/layout.tsx` отдаёт клиенту готовые `allowed` и `bar`. Сессия без должности даёт «owner». Если 0A меняет `NAV_ITEMS` или ключ флага, правка только в `nav-role.ts` и `nav-config.ts`.

**Флаги.** `nav.decisions` и `nav.autopilot` по умолчанию выключены (`src/lib/auth/flags.ts`): страницы-заглушки `/decisions` (волна 1C) и `/autopilot` (волна 2) существуют, но в меню не видны. Для демо включить: `insert into settings(key,value) values('features','{"nav.decisions":true,"nav.autopilot":true}')`. Владелец 1C включает `nav.decisions` вместе с реальной страницей и удаляет заглушку `src/app/(app)/decisions/page.tsx`.

**1C (Решения, бейдж).** Бейдж «Решения» пока считается как `outbox + approvals` в `countFor()` (`nav-config.ts`). Когда появится `decisionsCount(session)`, заменить в `countFor` ключ `decisions`. Редирект `/tasks?tab=outbox` → `/decisions?kind=outbox` остаётся за 1C; до него пункт «Решения» подсвечивается и на `/tasks?tab=outbox`.

**1B (Камера мастера).** Слот «Камера» в нижней панели мастера ведёт на `/tasks?camera=1`. 1B должен перехватить параметр: открыть камеру → лист «К чему?» → тег → вложение.

**1A / 1D (Sheet).** Новая панель — `Sheet` из `@/components/ui/sheet` (720/560 px, немодальная, J/K, Esc, `expandHref`, `useSheetParam('open')`). Старая модальная шторка переименована в `ModalSheet`; имя `Sheet` из `@/components/ui/dialog` оставлено как deprecated-алиас, чтобы не трогать pay-sheet, catalog-manager, client-sheet, new-booking-button. `StatusPill` (static) — `ui/status-pill`, меню статусов `StatusMenu` — `ui/status-menu`, `EmptyState`, `InlineEdit`, `PropertyList/PropertyRow`, `toast.undo(text, onUndo)`.

**Не 0B (по ROADMAP).** `NextStep`, `EntityHeader`, `Stepper` — 1D; `ViewBar`, `BulkBar` — 1A.1/1A.8; `KbdHelp` сделан в 0B раньше срока (`?`, `G`+`T/D/I`), строки клавиш волны 1 помечены «появится».

**Вкладки разделов** (0B.5) рисует `SectionTabsAuto` в layout по пути (`SECTIONS` в `nav-config.ts`), страницы разделов не правились. «Деньги» пока одна вкладка и не рисуется. Нужно владельцам: добавить вкладку — строка в `SECTIONS`.

**Правки вне зоны 0B (мелкие замены классов).** `src/app/(app)/settings/page.tsx` (`hover:bg-frost`, `bg-slate-300`), `src/app/(app)/content/calendar/page.tsx` (`bg-sky-400` → токены).
