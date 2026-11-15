# Бриф разработчика волны 2 «Движок, Решения, Автопилот, Telegram-пульт»

Главное: docs/council/ROADMAP.md (раздел «Волна 2»: твой пакет, критерии; тесты владельца T1–T26 — в docs/council/debate-owner.md и SPEC.md), docs/council/SPEC.md (разметка экранов и общие слои), docs/council/debate-design.md (ASCII-разметки, паттерны), docs/council/CHANGELOG-wave-0.md, CHANGELOG-wave-1.md, requests-w1.md (что дала волна 0: mutate/emit(tx), can()/scopeQuery, notify/subscribe, entities, files, UI-кит в src/components/ui/** — Sheet, InlineEdit, PropertyRow, StatusPill, StatusMenu, Toast.undo, EmptyState, витрина /dev/ui). Правила качества: docs/audit/DEV-BRIEF.md.

Параллельная работа в ОДНОМ репозитории /home/claude/gp/app:
- Трогай только файлы своего пакета («Владеет» в ROADMAP). Контракты-заглушки уже лежат: src/components/activity/index.tsx (1B), src/components/entity/index.tsx (1D), src/lib/decisions/feed.ts (1C) — сигнатуры НЕ менять без записи в docs/council/requests-w2.md; владелец заменяет тела, потребители импортируют с первого дня.
- Нужна правка чужого файла — запиши в docs/council/requests-w2.md (кому, что, зачем) и сделай обходной путь у себя.
- Новые колонки БД: правь только свой файл src/lib/db/schema/<свой>.ts; миграцию НЕ генерируй — интегратор сделает 0005 при слиянии. Для своей dev-базы применяй изменения через `npx drizzle-kit push` с DATABASE_URL на СВОЮ базу (gp_<пакет>), никогда на gpdev.
- Тесты: TEST_DATABASE_URL=postgres://postgres@localhost:5432/gp_<пакет>_test (своя база!). Новые тесты — в своих файлах tests/*.
- Браузерная проверка: свой next dev на порту 34<NN> в КОПИИ репозитория (`mkdir -p /home/claude/gp/w<пакет> && cd /home/claude/gp/app && tar --exclude=./.next --exclude=./node_modules -cf - . | (cd /home/claude/gp/w<пакет> && tar xf -) && ln -sfn /home/claude/gp/app/node_modules /home/claude/gp/w<пакет>/node_modules`; пересинхронизируй так же), без NODE_ENV=production, с переменными из /home/claude/dev-env.sh, но DATABASE_URL на gp_<пакет> и APP_URL на свой порт. Сервер :3200 и папку /home/claude/gp/app/.next не трогай. Логин gleb@local / demo-gleb (в копиях БД).
- Не коммить.
- Python Playwright доступен: проверяй 1440 и 390, сохраняй скриншоты в docs/council/shots-w2/<пакет>/.
- В конце: `npx tsc --noEmit` (в основном репозитории) и свои тесты зелёные. Отчёт до 25 строк: сделано по критериям (номера задач), не сделано и почему, контракты/запросы, файлы.

## Особенно для волны 2
- Память машины 8 ГБ, в волне 1 dev-серверы убивало OOM. Запускай свой next dev только для финальной браузерной проверки, с `NODE_OPTIONS=--max-old-space-size=1536`, и останавливай сразу после. Основная проверка — тесты.
- Контракты волны 2: 2A — `defineRule`, `emit(tx)` (уже есть), `drainEngine()`, `ENGINE_INLINE`, таблицы `automation_rules`/`automation_runs` в schema/engine.ts; 2B — `src/lib/approvals/index.ts`: `requestApproval(tx, {kind, entity, title, payload, risk, amountCents?, requestedBy})`, `decideApproval(tx, id, 'approve'|'reject', actor, comment?)`, `batchApprove`, тип `ApprovalKind`. Поставщик создаёт файл с сигнатурами в первые шаги, потребитель импортирует; пока функции нет — тонкий адаптер у себя + запись в requests-w2.md.
- Без внешних ключей (Telegram-токен, ИИ, каналы) всё работает и тестируется через подменяемые транспорты; в UI — честное «не подключено».
- Миграцию не генерируй: интегратор сделает 0006_wave2.
