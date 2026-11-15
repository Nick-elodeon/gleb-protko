# Запросы волны 2

## 2D «Telegram-пульт» — что сделано и что нужно от других

**Контракт 2D.** `src/lib/bot.ts` только маршрутизирует; логика пульта — `src/lib/tgpult/**` (новая папка 2D, тонкие обёртки над сервисами). Всё сообщение/нажатие идёт через подменяемый транспорт `setTelegramTransport` (1C), файлы — через `setFileDownloader` (`tgpult/io.ts`), сервисы 2B/2C — через порты `tgpult/ports.ts` (`setApprovalsPort`, `setDigestPort`, `setVacationPort`). Без токена бот ничего не шлёт, без порта честно говорит «не подключено».

Экспорты для других пакетов (`@/lib/tgpult`):
- `botTick(now)` — воркер вызывает раз в 10 минут: 08:00 сводка владельцу (`daily`), 19:00 вечерняя сводка владельцу + «Закрыть день» сотрудникам/менеджерам; идемпотентно (ключ `tg.sent:<вид>:<день>:<userId>` в `settings`), тихие часы уважает, окно 4 часа от номинала.
- `alertFailure({title, body?, entity?, to?, dedupeKey})` — сбой автоматики владельцу: уведомление `run_failed` с кнопками [Сделать вручную] [Открыть] (+ «Решения»). Кнопка «Сделать вручную» резолвит уведомление с аудитом.
- `deliverApproval(approvalId, userIds)` — прямой пуш апрува с кнопками `appr:<id>:ok|no|open` (нужен только если не идти через уведомление 2B; кнопки `n:<id>:ok|no` под уведомлением 2B бот тоже понимает).
- Кнопки: `appr:<id>:ok|no|open`, `apprg:ask|go|no|undo:<batchKey>`, `tq:<taskId>:undo`, `tf:<тип>:<id>|s|x|ask`, `vac:ok|edit|no`, `dg:dec`. В callback только id; права — `can()` при нажатии.

### 2D → интегратор / 2A (воркер, `src/worker/**`)
- Добавить расписание: `b.schedule(Q.botTick, "*/10 * * * *", null, { tz })` → обработчик `botTick()` из `@/lib/tgpult`. Очередь в `src/lib/queue.ts` я не трогал (не моё).
- 2A: при падении run (5 попыток → failed) звать `alertFailure({ title: "Процесс «…» упал", body: <причина>, entity, dedupeKey: "run:<id>" })`.

### 2D → 2C (digest)
- Порт ждёт `digest(kind: "daily"|"evening", …)` → факт-лист строк (то же, что на «Сегодня»). После слияния 2C интегратор включает одной строкой, например в `src/lib/tgpult/wiring.ts`:
  `setDigestPort({ build: async (kind, s) => { const f = await digest(kind, null, s); return { lines: f.lines }; } });`
  (подогнать под реальную сигнатуру `digest()`; бот режет сводку до 10 строк вместе с заголовком, цифры не пересчитывает и не добавляет: числа на кнопках «Решения (N)» = `decisionsCount`, «зелёные (N)» = `listGreen` 2B). Пока порта нет, сводка **не отправляется** (ничего не выдумываем).
- Ссылка «Закрыть день» из вечернего сообщения — `/?close=day` (SPEC §3.12): нужен экран.
- «Пауза всех исходящих» (`automation.pause`): порт `VacationPort.apply` сейчас применяет только делегата (`setApprovalPolicy({delegate})` 2B) и честно пишет «пауза исходящих пока не подключена». Когда 2C даст сервис паузы — вызвать его в `vacationOverService.apply` при `draft.pauseOutbound` (период `draft.from…draft.to`).

### 2D → 1C (`src/lib/notify/telegram.ts`)
- Не обязательно: `renderNotification` рисует кнопки под апрувом как `n:<id>:ok|no`; бот их понимает, поэтому правок не нужно. Если захотите единые `appr:<approvalId>:ok|no|open` — достаточно для `entityType==='approval'` писать их.

### 2D → 2B
- Сервис используется как есть (`decide`, `decideBatch(…, "telegram")`, `cancelBatch`, `pendingApprovalsFor`+`approvalViews().green`, `kindSpec(kind).telegramButtons`). Кнопки «Одобрить/Отклонить» бот показывает только если `telegramButtons` и нет суммы и риск не `high`; клиентские тексты и деньги — только «Открыть», даже при подделанном `appr:<id>:ok`.

### Схема / миграция
- Новых колонок и таблиц нет. Состояние диалогов («К чему?», «Отпуск…») — строки `settings` с ключом `tg.pending:<chatId>` (TTL 30 мин), отметки отправки сводок — `tg.sent:*`. Интегратору ничего генерировать не нужно; sweeper старых `tg.*` строк можно добавить в 2A (по `updated_at` > 2 суток).

### Среда
- Postgres в этой сессии требует пароль для `postgres@localhost` (раньше пускал без пароля), поэтому DB-тесты 2D (`tests/bot-pult.test.ts`) не удалось выполнить; pure-тесты (`tests/bot-pult-pure.test.ts`) зелёные. См. отчёт.

## 2C «Сегодня, Автопилот, Сводки»

### 2C -> интегратор (подключение)
- `digest(kind, { biz, now, session, today? })` из `@/lib/digest`; `digestPortImpl` (`@/lib/digest/port`) подходит под `DigestPort` 2D. Включить одной строкой: `setDigestPort(digestPortImpl)` (например в `src/lib/tgpult/wiring.ts`). Цифры сводки берутся из `ownerToday().facts`, то же, что рисует панель «Сегодня» (тест T2 `tests/digest.test.ts`).
- Расписание `botTick` и недельной сводки (`weekly`) остаётся за 2A/2D/интегратором: я воркер не трогал.
- Пауза всех исходящих: сервис `@/lib/autopilot/pause` (`isOutboundPaused`, `setPause`, `clearPause`), хранится в `settings` ключ `autopilot.pause`. 2D: в `vacationOverService.apply` при `draft.pauseOutbound` вызвать `setPause({ until: draft.to }, actor)`. 2A: движку перед отправкой клиенту проверять `isOutboundPaused()`.

### 2C -> 2A (реестр процессов)
- Пока нет таблицы `automation_rules`, `listProcesses()` работает через адаптер: уровни в `settings` (`autopilot.levels`), включённость и тексты из `settings.rules` и `automations`. Когда таблица есть (`engineTablesReady()`), уровень, включённость и параметры читаются и пишутся в неё (ключ + business=''), статистика и «Журнал» идут из `automation_runs`. Ключи процессов в каталоге: `src/lib/autopilot/catalog.ts` (`polar.*`, `hs.*`, `money.*`, `crm.*`), сверить с вашими ключами правил.
- LV/EN тексты: пока живут только RU (settings.rules / automations). Предпросмотр на клиенте показывает честную пометку «перевода нет, уйдёт RU». Когда у правила появятся `texts.lv/en`, `textsOf()` в `autopilot/preview.ts` нужно подключить к ним.
- Кнопка «Повторить» вызывает `retryRun(runId)` из `@/lib/engine/dispatcher`.

### 2C -> владельцы файлов
- `src/lib/overview.ts`: добавлена `bizRevenue()` (выручка = платежи минус аннулированные плюс неоплаченные пришедшие записи Altegio); `kpis` её использует.
- Правки страниц `finance/page.tsx` (полоса «Должны» + «Напомнить N») и `bookings/page.tsx` (блок «Абонементы на грани» + «Написать всем») точечные.
- Новые права не нужны: используются `rule.level.change`, `automation.pause`.

### 2C: не сделано / ограничения
- «Анкета не подписана» в «Нужно решить сейчас» администратора: данных об анкетах в схеме нет (нужна колонка/таблица, это миграция, не моя).
- `nav.bookings` ложно для администратора-сотрудника: его день собран на «Сегодня», отдельная страница «Записи» ему закрыта навигацией.
- NextStep/шаблоны событий заказа и календарь задач: не вошли в эту сдачу.

### Среда тестов
- `resetDb()` мигрирует и не создаёт таблицы, добавленные `drizzle-kit push` (approvals и др.): после первого прогона в `gp_2c_test` выполнить `DATABASE_URL=<test> npx drizzle-kit push --force`.

## 2A Движок

### Правки вне «Владеет» (в пределах «Состава» 2A: перевод производителей на `emit(tx)`)
- `src/lib/crm/service.ts`: `moveOrder` → `order.stage_changed`, `moveDeal` → `deal.stage_changed`, `ingestInbound` → `conversation.message_received` (в транзакции с записью); `newLeadTask` не вызывается, когда `crm.new_lead` у движка; `kickEngine()` после транзакций. Других изменений нет.
- `src/app/api/finance/debt-reminder/route.ts`: событие `debt.reminder_requested` в транзакции (dedupe заказ+день); legacy-шина параллельно; если правило у движка — ждёт задачу до 8 с (воркер опрашивает каждые 2 с).

### Запросы
- **wave 0 / интегратор → `src/lib/mutate.ts`**: добавить в `DomainEvents` события волны 2 из `src/lib/engine/events.ts` (`EngineEvents`: `task.due_soon`, `task.overdue`, `conversation.sla_breached`, `deal.stale`, `booking.upcoming`, `pass.expiring`, `contact.inactive`, `automation.run_failed`, `event.dispatch_failed`) и поле `first?: boolean` в `conversation.message_received` (сейчас — приведение типа в service.ts). После этого `emitEvent` = `emit`.
- **интегратор → `tests/setup-db.ts`**: в `truncate` в `resetDb()` добавить `automation_rules, automation_runs` (пока `tests/engine.test.ts` чистит их сам в afterAll). Миграция `0006_wave2`: таблицы `automation_rules` (уникальный индекс `(key, business)`, `business text not null default ''` вместо `coalesce`), `automation_runs` из `schema/engine.ts`.
- **1B/1C (уведомления комментариев/упоминаний/назначений)**: фан-аут этих уведомлений по-прежнему синхронный в сервисах (`notify(tx)` в чужих файлах). На диспетчере — новые уведомления волны 2 (сроки, просрочки, SLA, сбои, вне нормы). Перенос старых — заменить синхронный `notify` на `defineConsumer({on:["comment.created",…]})` из `@/lib/engine` (идемпотентно по dedupeKey).
- **2C (Автопилот)**: API — `allRules()` (key, title, business, defaultLevel, maxLevel, requires), `ruleConfig(key)`, `updateRule(key, {enabled, level, params})` (уровень ограничен maxLevel; у перенесённых правил `enabled`/тексты пишутся и в `settings.rules`/`automations`), `setRuleEngine(key, on)`, `LEVEL_WORDS`, журнал — таблица `automation_runs` (status, reason, effective_level, steps), «Повторить» — `retryRun(id)`. `digest.due` движок не пишет: сводки 08:00/19:00 — cron владельца `digest()`; если нужен процесс в журнале — `defineRule({key:"owner.digest_daily", …})` в своём файле.
- **NOTIFICATION_KINDS**: для SLA используется `overdue` (отдельного вида нет), для «вне нормы» — `watcher_update`.

## 2B «Решения и апрувы» — контракты и запросы

Контракт: `src/lib/approvals/index.ts` — `requestApproval(tx,{kind,entity,title,payload,risk,amountCents?,requestedBy,…})`, `decideApproval(tx,id,'approve'|'reject',actor,comment?,opts?)` (outcome approved|rejected|expired|stale), `batchApprove(tx,ids,actor)`, `cancelBatch`, `settleApproval(id)` (исполнение после коммита), `sweepApprovals()`, `decide()`/`decideBatch()` (однократные обёртки для web и бота), `gateQuoteSend/gateCampaignSend/gateAmount`, тип `ApprovalKind`. События: `approval.requested|decided|expired` (пишутся прямой вставкой в domain_events).

- **2A (worker)**: раз в минуту вызывать `sweepApprovals()` из `@/lib/approvals` (истечение + исполнение пакетов после окна 10 мин). Пока воркер не зовёт, sweep вызывается при открытии `/decisions` и `GET /api/approvals`.
- **2A (mutate.ts)**: добавить `approval.requested/decided/expired` в каталог `DomainEvents` (2B пишет их напрямую).
- **Интегратор**: таблица `approvals` в `src/lib/db/schema/approvals.ts` (+ строка `export * from "./approvals"` в schema/index.ts), миграция 0006; добавить `approvals` в truncate-список tests/setup-db.ts; `import "@/lib/approvals/entity"` в entities.ts (регистрация типа `approval`).
- **2C**: `decisionsCount` теперь включает апрувы, сбои (владелец) и посты `ready/pending_approval` без апрува. В tests/digest.test.ts добавить `posts, approvals` в truncate (иначе остатки других тестов дают `facts.decisions` = 2).
- **2D (bot.ts)**: кнопки `appr:<id>:ok|no|open` → `decide(session, id, 'approve'|'reject', {via:'telegram'})`; для пакета `decideBatch(session, ids, 'telegram')`. Уведомления `approval_requested` содержат ok/no только у low-risk без суммы и без клиентских текстов (`kindSpec(kind).telegramButtons`).
- Правки чужих файлов (минимальные): `api/quotes/[id]/route.ts` (case send → `gateQuoteSend`, ответ с `pendingApproval`), `api/campaigns/[id]/route.ts` (→ `gateCampaignSend`). UI редактора КП должен показать `pendingApproval.message`.
- Настройки: `settings.approvals` читаются через `getApprovalPolicy()` (собственные дефолты, SettingsMap не менялся); форма «Пороги и делегат» — внизу /decisions у владельца.

## Интегратор: статус запросов

- ✔ сделано интегратором: миграция `0006_wave2` (automation_rules, automation_runs, approvals); `export * from "./approvals"` уже в schema/index.ts.
- ✔ сделано интегратором: `setDigestPort(digestPortImpl)` (wiring.ts, из tgpult/index.ts: веб и воркер); weekly — `weeklyTick` в задаче `bot-tick`.
- ✔ сделано интегратором: воркер — `botTick` каждые 10 мин, `sweepApprovals` раз в минуту; очереди `bot-tick`, `sweep-approvals` в `Q`.
- ✔ сделано интегратором: события волны 2 и `first?` в `DomainEvents` (mutate.ts); приведение типа в service.ts убрано.
- ✔ сделано интегратором: тип `approval` в entities.ts (прямо там: импорт `@/lib/approvals/entity` дал бы цикл).
- ✔ сделано интегратором: `isOutboundPaused` перед клиентскими отправками (`deliver`, `sendDraftTask`, отложенная рассылка воркера).
- ✔ сделано интегратором: 2D vacation → `setPause`.
- ✔ сделано интегратором: кнопки апрувов бота через `decide`/`decideBatch` (wiring.ts, порт 2B).
- ✔ сделано интегратором: редактор КП показывает `pendingApproval.message`.
- ✔ сделано интегратором: truncate в tests/setup-db.ts (approvals, automation_rules, automation_runs; posts уже был); tests/digest.test.ts и today.test.ts чистят posts, approvals.
- ✔ сделано интегратором: 2A → `alertFailure` при окончательном сбое (consumer `notify.run_failed`).
- Не сделано, не интегратора: «Анкета не подписана», NextStep/шаблоны событий заказа, календарь задач (2C); LV/EN-тексты процессов; sweeper старых `tg.*` строк `settings` (не критично).
