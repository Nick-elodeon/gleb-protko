# Архитектура автоматизации и ИИ-систем (единый движок)

Роль: архитектор автоматизации и ИИ (agentic workflows, event-driven, human-in-the-loop). Дата: 2026-11-15.
Изучено: `src/lib/crm/{events,rules,rules-meta,automations,tasks,claims,service,activity}.ts`, `src/worker/index.ts`, `src/lib/{queue,ai,assistant,posts,reports,storage,assets,env,settings-defaults}.ts`, `src/instrumentation.ts`, `src/lib/db/schema.ts`, `src/app/api/{hypotheses,assets,files}`, `src/app/(app)/lab/board.tsx`, `tests/setup-db.ts`, `docs/audit/critique.md`. Код не менялся.

Главная мысль: сейчас в проекте **три разных механизма автоматизации** (шина `emit/on` в памяти, `automations` с опросом каждые 15 мин, ручные вызовы ИИ в `posts.ts`/`reports.ts`/`assistant.ts`) и **ни одного журнала**. Предлагаю **один движок**: `событие → правило (условие, задержка, уровень автоматизации 0–4) → шаги-действия (в т.ч. «запустить ИИ-агента», «запросить апрув») → журнал запусков`. Каждый модуль (задачи, CRM, заказы, Polar, лаборатория, контент, рассылки, отчёты) только публикует события и регистрирует действия. ИИ-агент — это действие с формой вывода (JSON-схема), которое при наличии ключа заполняет модель, а без ключа — человек в той же форме.

---

## 0. Уровни автоматизации (сквозная модель для всех сценариев)

Каждое правило (и каждый шаг-агент внутри него) имеет поле `level` 0–4, переключаемое в настройках правила (`/settings/automation/<rule>`), с ограничением сверху `maxLevel`, заданным в коде по риску действия.

| Уровень | Название в UI | Что делает движок | Пример (ответ на заявку) |
|---|---|---|---|
| 0 | Вручную | Ничего не создаёт; в карточке видна кнопка действия с пустой формой и подсказками-автозаполнением из данных (не из ИИ) | Менеджер сам пишет ответ, шаблоны под рукой |
| 1 | Подсказка | Создаёт пометку/бейдж «нужно сделать X» + задача без черновика | Задача «Ответить на заявку» через 15 мин |
| 2 | Черновик по кнопке | На карточке кнопка «Сделать» → запуск агента/шаблона по запросу, результат в форме для правки | Кнопка «Черновик ответа» в диалоге |
| 3 | Авто с апрувом | Движок сам запускает агента при событии, результат попадает в «Решения»; применяется после «Утвердить» (или правки) | Черновик уже лежит в композере и в «Решениях» |
| 4 | Полностью авто | Применяет сам, пишет журнал; есть «Отменить» в течение окна отката; ежедневно — сводка, что сделано | Ответ на FAQ-вопрос «во сколько вы открыты» уходит сам |

Правила:
- **Без ИИ-ключа** уровни 2–4 для шагов-агентов автоматически понижаются до «человек заполняет ту же форму»: при 3–4 создаётся задача исполнителю с формой агента (никаких выдуманных данных, предзаполнение только детерминированными фактами: цифры из SQL, поля карточки, расчёт ткани). Шаги без ИИ (шаблонные сообщения, задачи, обновление полей) работают на заявленном уровне.
- `maxLevel` по риску: внешнее сообщение клиенту и всё с деньгами (скидка, бюджет теста, возврат) — максимум 3, пока владелец явно не разрешит 4 для конкретного правила (и только для интентов/сумм из белого списка). Публикация поста — максимум 3 (сейчас так и есть: `approvePost`). Внутренние действия (задача, заметка, сводка, заполнение пустого поля) — до 4.
- Автоподнятие уровня (предложение, не автоматически): если за 30 дней ≥ 20 запусков и ≥ 90 % утверждено без правок → в «Решениях» карточка «Перевести правило X на уровень 4?». Обратное: при ≥ 30 % отклонений — предложение понизить.
- На каждом экране, где правило что-то сделало, видна плашка «Сделано автоматически · правило X · уровень 4 · Отменить · Настроить».

---

## 1. Сценарии (от частых к редким)

Формат: актор → действие → система/ИИ → результат → исключения. «Ур.» — целевой уровень для первого месяца / потолок.

### С1. Входящее сообщение клиента (десятки в день). Ур. 3 / 4 для FAQ
1. Клиент пишет в WhatsApp/IG/Telegram (или сотрудник вносит обращение вручную — `ingestInbound`).
2. Система: `conversation.message_received` в `domain_events` (в той же транзакции, что сообщение). Дебаунс 90 с на диалог (клиенты пишут очередью из 3 сообщений).
3. Правило `inbox.triage` → агент `inbound_triage`: намерение, язык, срочность, извлечённые поля, черновик ответа, предложенные изменения карточки, следующее действие.
4. Результат: в диалоге над композером — черновик (подставлен, не отправлен), чипы «Намерение: замер», «Заполнить: адрес Brīvības 12 (из сообщения)», кнопки «Создать сделку / Записать в Polar / Создать заказ» предзаполненные. Тот же пакет — карточка в «Решениях» у дежурного.
5. Сотрудник: «Отправить» (или правит) → `message.send`; поля карточки применяются галочками (по умолчанию все отмечены, если поле было пустым; перезапись непустого — всегда снята).
6. Исключения: канал не подключён → «К отправке» (wa.me), как сейчас; LLM 429/таймаут → повтор с backoff 3 раза, затем шаг уходит человеку (задача «Ответить» без черновика, как правило `new_lead` сейчас); спам → архив с пометкой, без задачи; язык не определён → язык контакта; клиент написал повторно до ответа → предыдущий ai_run помечается `superseded`, новый учитывает всю ветку.
7. Успех: медиана первого ответа < 10 мин в рабочие часы; доля черновиков, отправленных без правок; доля корректно заполненных полей.

### С2. Изменение карточки сотрудником → цепочка действий (десятки в день). Ур. 4
1. Менеджер переводит заказ на «Замер», указывает время.
2. `order.stage_changed` (+ `order.measure_scheduled`). Правила: напоминание за 24 ч (задача монтажнику), подтверждение клиенту (черновик), наблюдатели получают уведомление.
3. Отложенный шаг ставится в pg-boss со `startAfter`; при срабатывании — **повторная проверка условия** (guard: этап всё ещё `measure` и `measureAt` не изменился — сейчас это обеспечено refKey с `measureAt`, переносим как guard).
4. Исключения: время перенесли → старый отложенный шаг завершается `skipped: guard_failed`, новый создаётся; время в прошлом — шаг не создаётся (как сейчас).

### С3. Обсуждение в карточке с @упоминанием (десятки в день). Ур. — (сервис)
1. Швея в заказе №1042: «@Глеб ткань пришла другого оттенка, фото ниже» + 2 фото.
2. Система: `comment.created`, `mention.created`, `attachment.added`; Глеб и все наблюдатели заказа — уведомления (панель + Telegram, если включено); Глеб автоматически подписывается.
3. Глеб отвечает в ветке; при > 15 комментариях или по кнопке «Резюме» — агент `thread_summary` закрепляет резюме (решения, открытые вопросы, задачи → предложены к созданию).
4. Исключения: упомянут деактивированный пользователь → предупреждение при отправке; удаление комментария — мягкое (`deleted_at`), в истории остаётся факт.

### С4. Утренняя сводка владельцу (ежедневно 08:00 Riga). Ур. 4
1. Cron-правило `report.daily_brief`. Детерминированный сбор фактов (SQL): записи Polar сегодня, замеры/монтажи, просроченные задачи, долги, неотвеченные диалоги, ожидающие решения, вчерашние цифры, сбои автоматизаций.
2. С ключом — агент `daily_brief` пишет 5–8 строк «что важно и что сделать» со ссылками на сущности; без ключа — та же сводка шаблоном (это не фейк: те же цифры, без «интерпретации»).
3. Доставка: главная панели (блок «Сегодня») + Telegram. Кнопки в Telegram: «Открыть решения (7)».
4. Исключения: нет данных за вчера (сбой синка Altegio) — строка «Данные Altegio не обновлялись с …» вместо нуля.

### С5. Разбор «Входящих решений» владельцем (1–3 раза в день). Ур. —
1. Глеб открывает `/decisions` (или Telegram-кнопки): лента карточек, сгруппированных по типу: «Отправить ответ клиенту (4)», «КП на утверждение (1)», «Лаборатория: принять результат (1)», «Сбои (1)», «Упоминания (3)».
2. Каждая карточка: что предлагается (превью), почему (короткое обоснование агента + ссылки на факты), риск, кнопки «Утвердить», «Править», «Отклонить (причина)», «Делегировать».
3. Пакетное «Утвердить все низкорисковые» для однотипных (подтверждения записей).
4. Исключения: истёк срок (`expires_at`) — по политике: отклонить / эскалировать / утвердить автоматически (только для низкого риска); объект изменился после создания апрува (версия сущности другая) → карточка помечена «устарело, пересобрать» и ИИ-шаг перезапускается.

### С6. Замер записан → черновик КП (несколько в неделю). Ур. 3
1. Монтажник после замера заполняет в мобильной карточке заказа комнаты/окна/размеры, прикладывает фото окон.
2. `order.measurement_recorded` → агент `quote_drafter`: строки КП только из `price_items` (валидатор отвергает строку без `priceItemId` или с ценой ≠ каталогу), метраж — из детерминированного калькулятора `homestory.calc`, скидка — из пресетов при повторном клиенте; список допущений и вопросов клиенту.
3. Менеджер в «Решениях» → «Открыть в редакторе КП» (предзаполнено) → правит → «Отправить» (существующий `quote_sent`).
4. Без ключа: тот же редактор, предзаполненный калькулятором (уровень 2 детерминированно).
5. Исключения: позиции нет в каталоге → строка-вопрос «Нет цены для: римская штора, лён» + задача «Добавить позицию в прайс»; размеры неполные → КП не строится, задача монтажнику «Дозаполнить замер».

### С7. Лабораторный цикл (главный запрос заказчика, еженедельно). Ур. 3 на каждом шаге
1. **Идея**. Глеб голосом в Telegram «а давай попробуем утренние сеты по субботам» (assistant → `add_hypothesis` уже есть) или карточка в `/lab`. → `lab.idea_created`.
2. **Гипотезы**. Агент `hypothesis_generator`: 1–3 гипотезы «Если…, то…», метрика с источником (bookings/ads/IG/orders), базовая линия (из SQL), цель, минимальный эффект, ICE, риски, похожие прошлые эксперименты из базы выводов (`learnings`). → апрув: выбрать/править/отклонить. → `lab.hypothesis_approved`.
3. **Дизайн теста**. Агент `experiment_designer`: варианты, аудитория/сегмент, канал, длительность, бюджет, критерии успеха и стоп-критерии, метка измерения (UTM/промокод/тег записи), список подготовительных работ. → апрув «Запустить тест» (всегда уровень ≤ 3: деньги). 
4. **Запуск**: движок создаёт задачи людям (настроить рекламу, подготовить зал), черновики контента (агент `content_writer` → посты в `pending_approval`), черновик рассылки, ставит контрольные точки. `lab.experiment_started`.
5. **Сбор**: ежедневно детерминированный снимок метрик эксперимента (`experiment_snapshots`), без ИИ. Стоп-критерий (расход > бюджета, метрика хуже базы на X %) → `lab.experiment_guardrail_hit` → уведомление + апрув «Остановить?».
6. **Промежуточный/итоговый отчёт**: агент `results_analyst` — цифры только из снимков (валидатор чисел), вывод, уверенность, оговорки (мало данных, сезонность). → апрув «Принять результат». → `lab.result_approved`.
7. **Вывод и рекомендации**: агент `conclusion_author` — решение scale/iterate/kill, что убрать, что доработать, следующие гипотезы, запись в базу выводов. → апрув → применение: поле решения, задачи, новые идеи в колонку «Идеи», запись `learnings`.
8. Без ключа: каждый шаг 2/3/6/7 — задача владельцу/маркетологу с той же формой; шаги 4–5 работают полностью (это не ИИ).
9. Исключения: нет источника метрики (Meta не подключена) → дизайнер обязан выбрать измеримую метрику или пометить «ручной ввод результата» с задачей; эксперимент пересекается по аудитории с другим активным → предупреждение в апруве.
10. Успех: время «идея → решение», число завершённых экспериментов в месяц, доля экспериментов с измеримым результатом.

### С8. Работа без ключа / подключение ключа / исчерпан бюджет. Ур. —
- Без ключа (`integrationStatus().ai=false`): в `/settings/ai` статус «ИИ не подключён: N шагов выполняются людьми», для каждого агента счётчик ручных задач за 30 дней и оценка экономии времени.
- Ключ подключили: ничего не перезапускается задним числом; открытые «ручные» ai_runs получают кнопку «Пусть сделает ИИ».
- Бюджет месяца достигнут 80 % → уведомление; 100 % → агенты с уровнем 3–4 переводятся в ручной режим, критичные (inbound_triage) — на быструю модель, если разрешено.

### С9. Сбой (ежедневно что-то). Ур. 4 (повторы) + эскалация
1. Шаг упал (канал вернул ошибку, LLM 529, правило бросило исключение).
2. pg-boss повторяет по политике действия (экспонента, 3–5 попыток); каждый попытка — запись в `automation_run_steps.attempts`.
3. Последняя попытка → run `failed`, карточка «Сбой: правило X, объект Y, ошибка Z, [Повторить] [Сделать вручную] [Отключить правило]» в «Решениях» + Telegram владельцу (не чаще 1 раза в час на правило — агрегирование).
4. Одинаковая ошибка у > 5 запусков подряд → автоматическая пауза правила (circuit breaker) + уведомление.

### С10. Настройка/тест правила владельцем (еженедельно в начале, потом редко). Ур. —
1. `/settings/automation` → модуль → правило: «Когда» (событие/расписание), «Если» (условия из конструктора), «Через» (задержка, окно отправки), «Что сделать» (шаги), «Уровень» 0–4, «Шаблоны текста по языкам».
2. «Проверить на примере»: выбор реальной сущности → dry-run показывает, что будет создано (без побочных эффектов); «Теневой режим 7 дней»: журнал «сделал бы», без действий.
3. Изменение правила = новая версия (`rule_version` в журнале запусков).

### С11. Откат действия ИИ/автоматики (редко). Ур. —
1. Сотрудник видит «Сделано автоматически» → «Отменить».
2. Система: по `audit_log` восстанавливает поля, если они не менялись после (иначе — показать конфликт), закрывает созданные задачи (`cancelled_by_revert`), удаляет неотправленные черновики. Отправленные клиенту сообщения не откатываются (поэтому для них потолок 3) — предлагается «Отправить исправление» (черновик).
3. ai_run → `reverted`, причина собирается для качества агента.

### С12. Отзыв/обратная связь клиента (несколько в неделю). Ур. 3
1. Ответ на «как самочувствие после визита» (автоматизация `after_visit`) или отзыв Google.
2. `feedback.received` → агент `review_analyzer`: тональность, темы, проблемы, черновик ответа, предложенные задачи (например «починить душ 2»). Негатив → апрув владельцу с высоким приоритетом; позитив → предложение попросить отзыв в Google (`homestory.reviewUrl`).

### С13. Еженедельный отчёт (понедельник 09:00). Ур. 4
Существующий `weeklyReport` переносится на движок: факты SQL → агент `weekly_report` (структурированный вывод, числа из фактов) → панель + Telegram. Сейчас без ключа сводка пустая (`summary = ""`), с ошибкой — «AI-разбор недоступен» без задачи; станет: шаблонный отчёт + (при уровне 3) задача владельцу «Сформулировать 3 действия на неделю» в той же форме.

### С14. Рассылка (еженедельно). Ур. 3
Цель + сегмент → агент `campaign_writer` (варианты текста lv/ru/en, тема, лимиты длины) → апрув → существующий `sendCampaign` (claims заменяются ключами шагов). Ответы/записи получателей → `campaign.recipient_replied/booked` → статистика.

### С15. Для разработчика: добавить новый модуль (редко, но определяет архитектуру)
Добавить события в каталог (zod-схема), зарегистрировать действия (`defineAction`), при необходимости агента (`defineAgent`), системные правила (seed). Никаких правок в движке.

---

## 2. Архитектура движка

### 2.1. Поток

```
API route / service ──(tx)──► domain change + INSERT domain_events (transactional outbox) ──► NOTIFY gp_events
                                                                                    │
worker: engine.dispatch (LISTEN + опрос каждые 5 с на случай пропуска) ◄─────────────┘
   └─ для каждого события: найти правила (event_name, business, enabled) → условие → automation_runs (idempotency_key unique)
         └─ шаги → pg-boss engine.step (startAfter для задержек) → action.execute(ctx)
               ├─ task.create / message.draft / entity.update / notify / comment.add ...
               ├─ agent.run → pg-boss agent.run → ai_runs → (уровень 3) approvals → ждём approval.decided
               └─ approval.request → run в статусе waiting → resume при решении
cron/sweep: engine.tick (каждую минуту) → cron-правила и «сборщики» (inactive 30d, deal stale, SLA) → синтетические события с dedupe по периоду
```

Ключевые решения:
1. **Transactional outbox** вместо `emit()` в памяти. Сейчас: событие теряется, если процесс упал между записью и `emit`, ошибки обработчиков «глотаются» (`events.ts:33`), обработчики работают в веб-процессе (instrumentation) без повторов и журнала. В новой схеме `emit(tx, name, payload)` пишет строку в ту же транзакцию.
2. **Вся исполнительная логика — в воркере** (веб только пишет события). Убирает двойную регистрацию `registerRules()` в двух процессах.
3. **pg-boss** остаётся единственной очередью (уже есть, Postgres). Новые очереди: `engine.dispatch`, `engine.step`, `engine.tick`, `agent.run`, `notify.fanout`. Temporal не нужен: долгие процессы (эксперимент 2 недели) моделируются как run в статусе `waiting` + отложенные шаги + события, состояние — в Postgres.
4. **Сборщики (sweeps) вместо временных окон**. Сейчас `runAutomations` выбирает «записи через p-1..p часов» — если воркер лежал > 1 ч, напоминания теряются. Сборщик выбирает «всё, что должно было сработать и ещё не имеет run с этим ключом» (антиджойн по `automation_runs.idempotency_key`), с ограничением давности (не слать напоминание о прошедшем визите).
5. **Идемпотентность на трёх уровнях**: `domain_events.dedupe_key` (повтор вебхука), `automation_runs.idempotency_key = rule_key:event_dedupe` (повтор доставки события), `automation_run_steps.idempotency_key` (повтор шага после сбоя: побочный эффект с этим ключом уже был → вернуть сохранённый результат). Существующие `tasks.refKey` сохраняются как естественный ключ задачи. `claim/once` на `webhook_events` (смешение назначений таблицы) заменяются ключами шагов; `once()` для двойного клика в формах остаётся, но в отдельной таблице `idempotency_keys`.

### 2.2. Каталог событий (v1)

Имя `module.entity.verb`, полезная нагрузка всегда `{ entityType, entityId, business, actor: {kind: user|system|agent|automation|integration, id?}, data, v }`, схема — zod в `src/lib/engine/catalog.ts` (сборка из `src/lib/<module>/events.ts`). Сейчас есть только 6 событий (`events.ts`), и нет ни одного события задач, сделок, лаборатории, контента.

- **Общие**: `comment.created`, `mention.created`, `attachment.added`, `entity.updated` (с diff полей — из audit), `watcher.added`.
- **Задачи**: `task.created`, `task.assigned`, `task.updated`, `task.due_soon` (sweep), `task.overdue` (sweep), `task.completed`, `task.reopened`, `checklist.item_done`.
- **Инбокс/CRM**: `contact.created`, `contact.updated`, `contact.merged`, `conversation.message_received`, `conversation.message_sent`, `conversation.message_failed`, `conversation.sla_breached` (sweep), `conversation.window_closing` (sweep, 24h-окно IG/WA), `deal.created`, `deal.stage_changed`, `deal.won`, `deal.lost`, `deal.stale` (sweep), `lead.form_received`.
- **HomeStory**: `order.created`, `order.stage_changed`, `order.measure_scheduled`, `order.measurement_recorded`, `order.fabric_status_changed`, `order.due_soon`, `order.debt_overdue` (sweep), `quote.created`, `quote.sent`, `quote.viewed` (публичная ссылка), `quote.accepted`, `quote.declined`, `quote.expiring` (sweep), `payment.recorded`, `payment.voided`.
- **Polar**: `booking.created`, `booking.moved`, `booking.cancelled`, `booking.attended`, `booking.no_show`, `booking.upcoming` (sweep T-24h), `visit.followup_due` (sweep T+3d), `pass.sold`, `pass.low_balance`, `pass.expiring`, `contact.inactive` (sweep 30/60/90 д), `hometub.lead_created`.
- **Лаборатория**: `lab.idea_created`, `lab.hypothesis_proposed`, `lab.hypothesis_approved`, `lab.experiment_designed`, `lab.experiment_started`, `lab.experiment_snapshot` (ежедневно), `lab.experiment_guardrail_hit`, `lab.experiment_ended`, `lab.result_ready`, `lab.result_approved`, `lab.decision_made`.
- **Контент**: `asset.uploaded`, `asset.described`, `post.created`, `post.generated`, `post.ready_for_review`, `post.approved`, `post.rejected`, `post.published`, `post.failed`, `post.insights_ready` (через 48 ч), `content.slot_empty` (sweep: нет поста на слот через 2 дня).
- **Рассылки**: `campaign.created`, `campaign.approved`, `campaign.sent`, `campaign.recipient_replied`, `campaign.recipient_booked`.
- **Отчёты**: `report.daily_due`, `report.weekly_due`, `report.generated`.
- **Обратная связь**: `feedback.received` (ответ после визита, отзыв).
- **Система**: `approval.requested`, `approval.decided`, `approval.expired`, `agent.run_completed`, `agent.run_failed`, `automation.run_failed`, `ai.budget_threshold`, `integration.connected`, `integration.failed`.

### 2.3. Правила

Хранятся в БД (`automation_rules`), системные правила засеваются кодом (как `DEFAULT_AUTOMATIONS`), пользователь меняет параметры, уровень, тексты, условия; добавляет копии. Произвольного кода в правилах нет.

```ts
type Rule = {
  key: string; module: "tasks"|"crm"|"orders"|"polar"|"lab"|"content"|"campaigns"|"reports";
  business: Business | null;
  trigger: { type: "event"; event: EventName }
         | { type: "cron"; cron: string; tz: "Europe/Riga" }
         | { type: "sweep"; sweeper: SweeperKey; params: Record<string, unknown> };
  when?: Condition;                    // {all|any: [{path:"order.kind", op:"eq", value:"sewing"}, ...]}
  delay?: { anchor?: string /* "order.measureAt" */; offsetMin: number; respectWindow: boolean };
  guard?: Condition;                   // перепроверка в момент исполнения отложенного шага
  steps: Step[];                       // [{action:"agent.run", agent:"inbound_triage"}, {action:"approval.request", if:"level==3"}, {action:"message.send"}]
  level: 0|1|2|3|4; maxLevel: 0|1|2|3|4;
  cooldown?: { per: "contact"|"entity"; minutes: number };   // анти-спам: не более 1 сообщения клиенту в 24 ч от автоматик
  mode: "live" | "shadow" | "paused";
  templates?: Record<Lang, string>;    // fillTemplate {имя} как сейчас
};
```
Условия вычисляются по снимку: `payload + загруженная сущность + связанные (contact, order)` через реестр загрузчиков сущностей. Операторы: eq, ne, in, gte, lte, exists, contains, changed_to, older_than.

Существующие правила переносятся 1:1: `new_lead`, `measure_reminder`, `quote_followup`, `no_show`, `debt`, `debt_reminder` (ручная кнопка = событие), `booking_created → закрыть new_lead`, `payment_recorded → закрыть debt` и 5 `automations` (`reminder_24h`, `after_visit`, `winback_30`, `lead_reply`, `clean_again`) → правила с триггером sweep. Настройки `settings.rules` и таблица `automations` на переходный период читаются адаптером, UI `/settings` не ломается.

### 2.4. Действия (реестр в коде)

```ts
defineAction({
  key: "task.create", risk: "internal", maxLevel: 4,
  input: z.object({...}), idempotencyKey: (ctx) => `task:${ctx.rule.key}:${ctx.entityId}`,
  execute: async (ctx, input) => ({ output, audit: [...], undo?: UndoRecord }),
  retry: { limit: 3, backoff: true },
});
```
MVP-набор: `task.create`, `task.complete` (по refKey), `message.draft` (задача «К отправке» / черновик в композере), `message.send` (risk external, maxLevel 3 по умолчанию; уважает окно отправки, согласия, cooldown), `entity.update` (только поля из белого списка сущности; risk internal или money), `comment.add` (от имени агента/системы), `notify` (пользователь/роль/наблюдатели), `approval.request`, `agent.run`, `post.create_draft`, `campaign.create_draft`, `quote.create_draft`, `event.emit` (связать цепочки), `wait_until` (событие или срок — для лаборатории).

### 2.5. Журнал запусков

`automation_runs` + `automation_run_steps`: каждый запуск видно на экране «Журнал» и на карточке сущности (вкладка «Автоматизация»): правило/версия, событие-причина (с переходом), шаги, входы/выходы, попытки, ошибки, длительность, кто утвердил. Это аналог event history Temporal, но без воспроизведения кода: мы храним **результаты** шагов, повтор шага с тем же ключом возвращает сохранённый результат. Кнопки: «Повторить шаг», «Отменить запуск», «Отменить последствия» (undo).

---

## 3. ИИ-агенты как первоклассные объекты

### 3.1. Определение агента (код, версионируется)

```ts
defineAgent({
  key: "inbound_triage", version: 3, title: "Разбор входящего", module: "crm",
  purpose: "Понять, что хочет клиент, подготовить ответ и обновление карточки",
  model: "fast" | "main",                         // env ANTHROPIC_MODEL_FAST / ANTHROPIC_MODEL
  input: z.object({ conversationId: z.string().uuid() }),
  context: async (input, privacy) => ContextPack,  // детерминированный сбор: факты с id (fact:booking:123), redaction
  tools?: ["get_contact_history", "find_free_slots", "price_lookup"],  // ТОЛЬКО чтение; запись — только через вывод + apply
  output: OutputSchema (zod → JSON Schema для tool_use, tool_choice forced — как сейчас в ai.ts),
  validate?: (out, ctx) => Issue[],               // числа ⊂ фактов, цены ⊂ каталогу, ссылки на существующие id
  humanForm: { title, hints, prefill: (ctx) => Partial<Output> /* только факты */, assigneeRole: "manager" },
  apply: (out, ctx) => Step[],                     // во что превращается утверждённый вывод
  approval: { default: "always" | "never" | { when: Condition } , risk: "low"|"medium"|"high", expiresInMin?: number },
  budget: { maxInputTokens: 12000, maxOutputTokens: 1200, maxCostCents: 3, timeoutMs: 45000 },
  privacy: { allow: ["contact.firstName", "contact.language", "messages.text"], redact: ["phone","email","iban","address?"] },
  prompt: { system: (brand) => string, task: string },  // системная часть кэшируется (cache_control)
  evals: "tests/agents/inbound_triage/*.json",
});
```

Пользовательские настройки агента (`agent_settings`): включён, уровень по умолчанию, модель (fast/main), месячный лимит, дополнительные инструкции владельца (текст, добавляется в промпт; хранится версионно), языки.

### 3.2. Исполнение

1. `agent.run` шаг → проверка: агент включён, ключ есть, бюджет (день/месяц/агент), rate limit (токен-бакет на минуту, `localConcurrency` 2 для очереди `agent.run`).
2. Сбор контекста → redaction → `ai_runs` (status `running`, сохранён **отредактированный** вход, хеш промпта, версия агента).
3. Вызов Anthropic SDK через единый клиент `src/lib/ai/client.ts` (обёртка над текущим `anthropic()`): таймаут, учёт `usage` (input/output/cache tokens), стоимость по таблице цен моделей из настроек, обработка 429/529 с `retry-after` → повтор pg-boss.
4. Парсинг zod; при ошибке — 1 «ремонтный» запрос с текстом ошибки; затем `validate()` (например, каждая цифра в тексте отчёта должна быть в фактах; каждая строка КП — из каталога). Провал → `failed_validation` → шаг уходит человеку с частично заполненной формой и пометкой, что не прошло.
5. Уровень 3 → `approvals` (payload = вывод), run ждёт. Уровень 4 → сразу `apply`.
6. Решение человека: `approved` / `edited` (сохраняется `output_edited` и diff — главный сигнал качества) / `rejected` (обязательная причина из списка + текст).
7. `apply` → действия через движок (аудит, undo).

### 3.3. Режим «без ключа»

Тот же `ai_runs` с `mode = "human"`: создаётся задача исполнителю (`humanForm.assigneeRole` → конкретный пользователь по правилу назначения) со ссылкой «Заполнить» → экран формы, сгенерированной из `output`-схемы (поля, перечисления → селекты, массивы → повторяемые блоки), предзаполнение только фактами (`prefill`). Отправка формы проходит те же `validate` и `apply`. Если позже подключат ключ — открытые ручные ai_runs получают «Пусть сделает ИИ». Нигде не создаются «примерные» гипотезы, отчёты, цифры. Детерминированные заготовки (как `fallbackGenerated` для поста — раскладка брифа по шаблонам) допустимы только когда они явно помечены «заготовка без ИИ» и не содержат сочинённых фактов.

### 3.4. Ограничения

- **Стоимость**: `settings.ai.budget = { monthlyCents, dailyCents, perAgent: {key: cents} }`; перед вызовом — оценка по max tokens; 80 % → `ai.budget_threshold`; 100 % → ручной режим. В `/settings/ai` — расход по агентам, стоимость одного полезного результата (утверждённого).
- **Rate limit**: очередь `agent.run` (concurrency 2), токен-бакет, дебаунс на источник (диалог 90 с, комментарии 5 мин), singletonKey pg-boss на (агент, сущность) — не больше одного активного запуска на объект.
- **Приватность** (что не отправлять в LLM): никогда — телефоны, email, IBAN, номера документов, адреса (кроме агентов замера/КП, где нужен только район/тип помещения), платёжные данные, пароли/токены, данные других клиентов в контексте одного клиента, внутренние комментарии с пометкой «конфиденциально». Замена плейсхолдерами `{PHONE_1}` с обратной подстановкой в выводе. Флаг контакта «не обрабатывать ИИ» (запрос клиента по GDPR) → агенты по нему только в ручном режиме. Фото клиентов (окна, интерьер) — только агентам с явным `allow: ["attachments.images"]`. В `ai_runs` хранится отредактированный вход; срок хранения входа 90 дней (настройка), вывод — бессрочно.
- **Логирование**: каждый вызов модели — строка `ai_runs` (сейчас ни `describeImage`, ни `generatePost`, ни `summarizeWeek`, ни `assistant` ничего не пишут о стоимости/входе/ошибках).
- **Откат**: `apply` пишет `audit_log` с `ai_run_id`; «Отменить» на карточке и в ai_run (окно 7 дней; конфликтующие изменения показываются); отправленное клиенту не отменяется → потолок уровня 3.
- **Качество**: метрики по агенту — % утверждено без правок, средний diff, % отклонений и причины, % провалов валидации; evals-набор фикстур на агента (`npm run eval:agents`, ручной запуск с ключом); смена версии промпта видна в журнале.

---

## 4. Approvals и «Входящие решения»

- `approvals` — универсальная очередь: `kind` (ai_output, outbound_message, quote_send, post_publish, experiment_launch, budget_spend, discount, rule_level_change, field_overwrite), субъект (`entity_type/id` + `entity_version`), источник (`ai_run_id`, `automation_run_id/step`), `payload` (что применится), `risk`, `assignee_user_id | assignee_role`, `status` (pending/approved/edited/rejected/expired/cancelled/superseded), `expires_at` + `on_expire` (reject/escalate/approve — последнее только для risk=low), решение (кто, когда, комментарий, `edited_payload`).
- Существующее утверждение постов (`posts.status pending_approval` + Telegram-кнопки в `bot.ts`) становится одним из `kind`, Telegram-кнопки обобщаются: `appr:<id>:ok|no|edit`.
- **«Решения»** `/decisions` — единая лента владельца (и каждого сотрудника для своих): pending approvals + ручные ai_runs на мне + сбои автоматизаций + @упоминания + просроченные задачи. Счётчик в навигации (`nav-counts.ts`). Блоки сверху вниз: фильтры-чипы по типу и бизнесу → «Срочное» (риск high, истекают сегодня) → группы по типу с «Утвердить все» для low → карточки. Карточка: заголовок, объект (ссылка), превью результата, «почему» (обоснование агента + факты), риск, срок, кнопки. Горячие клавиши J/K/A/E/R, на мобильном — свайп.

---

## 5. Общие полиморфные сервисы

Единая ссылка на объект: `entity_type text` + `entity_id text` (text, потому что `bookings.id` — текст из Altegio). Реестр `src/lib/entities.ts`: тип → название, URL карточки, загрузчик, бизнес, права, белый список полей для `entity.update`, поля для истории. Типы: task, contact, deal, order, quote, booking, pass, payment, conversation, post, campaign, hypothesis (lab_item), experiment, asset.

Один React-блок `<EntityActivity type id />` на всех карточках, вкладки: **Обсуждение** (комментарии + ветки + @) | **Файлы** | **История** | **Автоматизация** (runs, ai_runs, ожидающие апрувы по объекту) | **Наблюдатели** (аватары + «Следить»).

- **Комментарии** (`comments`): внутренние, отличаются от сообщений клиенту (`messages.direction='note'` в диалоге оставляем, позже показываем там же). Markdown-lite, ветка через `parent_id`, `author_kind` user/agent/system, правка (`edited_at`), мягкое удаление.
- **@упоминания**: токен `@[Имя](user:<uuid>)` в теле, массив `mentions uuid[]` → `mention.created` → уведомление + автоподписка. `@ИИ` (later): упоминание агента-ассистента в комментарии запускает `thread_summary` или вопрос-ответ по объекту (уровень 2).
- **Вложения**: хранилище есть (`src/lib/storage.ts`, `STORAGE_DRIVER=local|s3`), но `assets` заточены под контент (`asset_kind` только image/video/audio), а `/api/files/[...key]` отдаёт файлы **без авторизации** по неугадываемому ключу — годится для Instagram, не годится для договоров, фото квартир клиентов. Решение: расширить `asset_kind` значениями `document`, `other`; добавить `assets.visibility` (`public` для контента, `private` по умолчанию для вложений), префикс ключа `att/`; новая выдача `/api/attachments/:id` с `requireSession` и presigned URL на S3 (5 мин) / стрим для local; связь `attachments(asset_id, entity_type, entity_id, comment_id?)`. Лимиты: 25 МБ документ, 500 МБ видео (как сейчас); превью изображений через sharp (HEIC → JPEG); `ingestAsset` описывает фото вложений только если агент разрешён приватностью.
- **История изменений** (`audit_log`): каждое изменение через сервисный слой пишет `changes {field: [old, new]}`, актор (user/agent/automation/integration), `ai_run_id`/`automation_run_id`. `activities` (лента контакта) остаётся как человекочитаемая проекция, `post_events` — как есть, позже читаются через общий интерфейс. Без audit невозможен откат.
- **Уведомления** (`notifications`): пользователь, тип (mention, assigned, approval, run_failed, due, watcher_update), объект, текст, `read_at`, `dedupe_key`; колокольчик в панели; доставка в Telegram по настройкам пользователя (`users.telegramChatId` уже есть) с режимами «сразу / дайджест раз в час / только упоминания».
- **Наблюдатели** (`subscriptions`): (user, entity) уникально, причина (creator/assignee/mentioned/manual), `muted`. Фан-аут: событие по объекту → уведомления наблюдателям, кроме актора; агрегация («3 новых комментария в заказе №1042»).

---

## 6. Схема БД (новые таблицы, ключевые поля, индексы)

```
domain_events(id uuid pk, name text, v int, entity_type text, entity_id text, business business null,
  actor_kind text, actor_id text null, payload jsonb, correlation_id uuid, causation_id uuid null,
  dedupe_key text null, occurred_at tstz, dispatched_at tstz null, error text null)
  idx (dispatched_at) where dispatched_at is null; idx (entity_type, entity_id, occurred_at); uniq (dedupe_key) where not null

automation_rules(id, key text, module text, business null, name, trigger jsonb, when jsonb, delay jsonb, guard jsonb,
  steps jsonb, level smallint, max_level smallint, cooldown jsonb, templates jsonb, mode text, system bool,
  version int, updated_by uuid, updated_at)   uniq (key, coalesce(business,''))
automation_rule_versions(rule_id, version, snapshot jsonb, created_by, created_at)  pk (rule_id, version)

automation_runs(id, rule_id, rule_version, event_id null, trigger_kind, entity_type, entity_id, business,
  status text /* pending|running|waiting|succeeded|failed|skipped|cancelled|shadow */, level smallint,
  idempotency_key text unique, correlation_id, started_at, finished_at, error text)
  idx (status, started_at); idx (entity_type, entity_id); idx (rule_id, started_at desc)
automation_run_steps(id, run_id, idx smallint, action text, input jsonb, output jsonb, status, attempts smallint,
  idempotency_key text unique, scheduled_for tstz, started_at, finished_at, error, undo jsonb null, undone_at)
  idx (run_id, idx)

agent_settings(agent_key pk, enabled bool, level smallint, model text, monthly_cents int, extra_instructions text, updated_by, updated_at)
ai_runs(id, agent_key, agent_version, prompt_hash, mode text /* ai|human */, status text
  /* queued|running|needs_input|needs_review|approved|edited|rejected|applied|failed|failed_validation|superseded|reverted|cancelled */,
  run_step_id null, entity_type, entity_id, business, input jsonb /* redacted */, redactions jsonb,
  output jsonb, output_edited jsonb, issues jsonb, model text, input_tokens, output_tokens, cache_read_tokens,
  cost_cents numeric(10,4), latency_ms, error, assignee_id null, task_id null, decided_by, decided_at,
  applied_at, reverted_at, reject_reason text, idempotency_key unique, created_at)
  idx (agent_key, created_at); idx (status) where status in ('needs_input','needs_review'); idx (entity_type, entity_id)

approvals(id, kind, entity_type, entity_id, entity_version text, ai_run_id null, run_step_id null, title, summary,
  payload jsonb, risk text, assignee_user_id null, assignee_role role null, status, expires_at, on_expire text,
  decided_by, decided_at, comment, edited_payload jsonb, dedupe_key unique null, created_at)
  idx (status, assignee_user_id); idx (status, assignee_role); idx (entity_type, entity_id)

comments(id, entity_type, entity_id, parent_id null, author_kind, author_id null, body text, mentions uuid[],
  edited_at, deleted_at, created_at)  idx (entity_type, entity_id, created_at)
attachments(id, asset_id, entity_type, entity_id, comment_id null, label text, created_by, created_at)  idx (entity_type, entity_id)
assets: + visibility text default 'public', asset_kind + 'document','other', + sha256 text (дедуп)
audit_log(id bigserial, entity_type, entity_id, action text, actor_kind, actor_id, ai_run_id null, run_id null,
  changes jsonb, created_at)  idx (entity_type, entity_id, created_at desc); idx (ai_run_id) where not null
notifications(id, user_id, kind, entity_type, entity_id, title, body, read_at, delivered_tg_at, dedupe_key, created_at)
  idx (user_id, read_at, created_at desc); uniq (user_id, dedupe_key) where not null
subscriptions(user_id, entity_type, entity_id, reason, muted bool, created_at)  pk (user_id, entity_type, entity_id); idx (entity_type, entity_id)
idempotency_keys(key pk, result jsonb, processed_at, created_at)   -- перенос once() из webhook_events
-- Лаборатория (минимум для цикла, детали — у роли лаборатории):
lab_items: развить hypotheses → + kind (idea|hypothesis|experiment), parent_id, metric_source, baseline, target_value, mde,
  design jsonb, guardrails jsonb, tracking_tag, budget_cents, ai_run_ids; experiment_snapshots(experiment_id, day, metrics jsonb) pk(experiment_id, day);
learnings(id, lab_item_id, business, summary, evidence jsonb, tags, created_at)   -- база выводов = контекст генератора
```
Сущностям, которые правят люди и ИИ одновременно, — колонка `version int` (оптимистическая блокировка; нужно для «апрув устарел»).

---

## 7. API

- События/журнал: `GET /api/events?entityType&entityId`, `GET /api/automation/runs?status&rule&entity`, `GET /api/automation/runs/:id`, `POST /api/automation/runs/:id/retry|cancel|undo`.
- Правила: `GET /api/automation/rules?module`, `PATCH /api/automation/rules/:id` (level, mode, params, templates, when), `POST /api/automation/rules` (копия системного), `POST /api/automation/rules/:id/dry-run {entityType, entityId}`.
- Агенты: `GET /api/agents` (определения + настройки + расход за месяц), `PATCH /api/agents/:key`, `POST /api/agents/:key/run {entityType, entityId, input?}` (кнопка «Сделать», уровень 2) → `{aiRunId}`, `GET /api/ai-runs/:id`, `POST /api/ai-runs/:id/submit` (ручной вывод), `POST /api/ai-runs/:id/retry-ai`, `POST /api/ai-runs/:id/revert`.
- Решения: `GET /api/decisions?type&business`, `POST /api/approvals/:id/decide {decision, editedPayload?, comment?, reason?}`, `POST /api/approvals/batch`.
- Полиморфные: `GET|POST /api/entities/:type/:id/comments`, `PATCH|DELETE /api/comments/:id`, `GET|POST /api/entities/:type/:id/attachments` (multipart), `GET /api/attachments/:id` (авторизованная выдача), `GET /api/entities/:type/:id/history`, `GET /api/entities/:type/:id/activity` (сводная лента для `<EntityActivity>`), `POST|DELETE /api/entities/:type/:id/watchers`, `GET /api/notifications`, `POST /api/notifications/read`.
- Все мутации проходят сервис-слой `mutate(entity, patch, actor)` = проверка прав + version + audit + emit в одной транзакции.

---

## 8. Агенты MVP (с промпт-задачами)

Обозначения: триггер / вход (контекст) / вывод / апрув / ручной режим. Все — tool_use с принудительным вызовом, язык вывода = язык клиента для клиентских текстов, русский для внутренних.

1. **daily_brief** — cron 08:00. Вход: факты дня (SQL). Промпт: «Ты операционный помощник владельца двух бизнесов. По фактам ниже выдели до 3 главных действий на сегодня и до 3 рисков. Каждый пункт ссылается на factId. Не добавляй цифр, которых нет в фактах». Вывод `{headline, actions[{text, factIds[], entity}], risks[{text, factIds[]}]}`. Апрув: нет (ур. 4). Без ключа: шаблонная сводка из тех же фактов.
2. **inbound_triage** — `conversation.message_received` (дебаунс). Вход: последние 20 сообщений, карточка контакта (redacted), открытые сделки/заказы/записи/абонементы, FAQ и услуги из `settings` (часы, адрес, услуги Polar, правила замера), шаблоны ответов. Промпт: «Определи намерение клиента и подготовь ответ на его языке в тоне бренда; используй только факты из контекста (часы, услуги, цены); если данных нет — ответ уточняющий вопрос или “уточню и вернусь”; извлеки поля только с цитатой-доказательством». Вывод `{intent: enum, language, urgency, summary, extracted[{field, value, evidence}], reply{text}, nextAction{type, prefill}}`. Апрув: ответ — ур. 3 (ур. 4 разрешим только для intent ∈ {hours, address, how_to_book}); заполнение пустых полей — ур. 4. Без ключа: задача «Ответить» + шаблоны.
3. **thread_summary** — кнопка «Резюме», > 15 комментариев, перед передачей задачи другому. Вход: комментарии/сообщения объекта. Промпт: «Сожми обсуждение: что решили, что открыто, кто что делает и к какому сроку; не придумывай договорённостей». Вывод `{summary, decisions[], openQuestions[], actionItems[{text, assigneeId?, dueAt?}]}`. Резюме — ур. 4 (закреплённый комментарий от «ИИ»); задачи из actionItems — ур. 3.
4. **hypothesis_generator** — `lab.idea_created`. Вход: идея, бизнес, базовые метрики за 8 недель (SQL), список прошлых выводов `learnings`, активные эксперименты. Промпт: «Преврати идею в 1–3 проверяемые гипотезы “Если…, то…, потому что…”, у каждой — одна основная метрика из доступных источников, базовая линия из фактов, реалистичная цель, ICE, риски; отметь пересечения с прошлыми выводами». Вывод `{hypotheses[{ifThen, because, metric{source, key}, baselineFactId, target, mde, ice{i,c,e}, risks[], relatedLearningIds[]}]}`. Апрув: ур. 3.
5. **experiment_designer** — `lab.hypothesis_approved`. Вход: гипотеза, доступные каналы/интеграции, сегменты, бюджетные ограничения, календарь (слоты, загрузка Polar). Вывод `{variants[], audience, channel, durationDays, sampleEstimate, budgetCents, successCriteria, stopCriteria, trackingTag, prepTasks[{title, role, dueOffsetDays}], contentBriefs[]}`. Апрув: всегда (деньги), потолок 3.
6. **results_analyst** — `lab.experiment_snapshot` (контрольные точки) и `lab.experiment_ended`. Вход: снимки метрик, база, критерии. Промпт: «Оцени результат строго по снимкам; укажи размер эффекта и достаточность данных; перечисли альтернативные объяснения». Вывод `{verdict: success|fail|inconclusive, effect{metric, baseline, actual, deltaPct}, confidence: low|med|high, caveats[], chartsSpec}`. Валидатор чисел. Апрув: ур. 3.
7. **conclusion_author** — `lab.result_approved`. Вывод `{decision: scale|iterate|kill, keep[], remove[], improve[], nextHypotheses[], learning{summary, tags}, followupTasks[]}`. Апрув: ур. 3; применение создаёт задачи, идеи и `learnings`.
8. **quote_drafter** — `order.measurement_recorded`. Вход: замер (комнаты, окна, размеры), фото (если разрешено), каталог `price_items`, `homestory.calc`, пресеты скидок, история клиента, язык. Вывод `{lines[{priceItemId, qty, note}], discount{presetLabel}|null, assumptions[], questionsForClient[]}` (цена подставляется из каталога кодом, не моделью). Апрув: ур. 3 (отправка — существующий поток КП).
9. **content_writer** — существующий `generatePost` переносится как агент (вывод = `GeneratedSchema`), триггеры: кнопка, `content.slot_empty`, `contentBriefs` эксперимента. Апрув: существующее утверждение поста.
10. **review_analyzer** — `feedback.received`, еженедельная пачка. Вывод `{sentiment, topics[], issues[{text, severity}], replyDraft, suggestedTasks[], askForPublicReview: bool}`. Апрув: ответ — 3; задачи по проблемам — 3; позитив без проблем → предложение отзыва — 3.
11. **weekly_report** — перенос `summarizeWeek` на структурированный вывод с factIds; ур. 4.
12. **followup_writer** (next) — персонализированные тексты вместо шаблонов для `quote_followup`, `no_show`, `debt`, `winback` с учётом истории; ур. 3, без ключа — текущие шаблоны.
13. **campaign_writer** (next) — цель+сегмент → 2 варианта × языки, лимиты длины; ур. 3.
14. Next/later: `task_breakdown` (задача → чек-лист), `lead_scorer`, `translator` (lv/ru/en исходящих), `assistant` (Джарвис) — существующие `toolDefs` в `assistant.ts` переводятся на реестр действий и `ai_runs`, чтобы голосовые команды шли через те же права и апрувы.

---

## 9. Аналоги: что взять, что не брать

- **Zapier / Make / n8n**: взять — модель «триггер → фильтр → шаги», журнал каждого запуска с входом/выходом шага и кнопкой «повторить», шаблоны готовых сценариев, тест шага на реальном объекте (n8n «execute step»). Не брать — визуальный холст с ветвлением и произвольным кодом: для 1–5 сотрудников это не поддерживаемо; у нас линейные шаги + условия + системные правила.
- **HubSpot Workflows + Breeze**: взять — правила, привязанные к объекту CRM (enrollment trigger + re-enrollment = наш idempotency_key и cooldown), задержки «до даты поля» (anchor), «suppression» (окно и согласия), агенты внутри карточки с черновиком. Не брать — отдельные продукты под каждый тип автоматизации (sequences, workflows, chatflows): у нас один движок.
- **Salesforce Flow + Agentforce**: взять — агент = назначение + инструменты (actions) + ограничения + «topics», обязательная передача человеку (human handoff), «Einstein Trust Layer» как идея: redaction PII, журнал промптов, отсутствие хранения у вендора. Не брать — сложность конфигурации и метаданных.
- **Linear / Notion agents**: взять — агент как участник рабочего пространства: пишет комментарии в треде от своего имени, его можно @упомянуть, он предлагает, человек принимает; триаж входящего с предложением полей (Linear Triage Intelligence — «предложение с обоснованием, принять в один клик»). Не брать — свободный «агент делает что угодно» без схемы вывода.
- **Temporal / Inngest / Trigger.dev**: взять — durable execution: шаги с сохранёнными результатами, идемпотентные ключи, `sleep until`/`wait for event` для длинных процессов (эксперимент), видимая история. Не брать — сам Temporal (отдельный кластер). Реализуем на Postgres + pg-boss: run/step таблицы + `startAfter` + события.
- **Reflexion/eval-практики (LangSmith, Braintrust)**: взять — хранить вход/выход/правку человека как датасет и прогонять evals при смене промпта. Не брать — внешний SaaS для логов на старте (приватность).
(Бенчмарк `docs/council/bench-lab-ai.md` на момент написания отсутствовал — сверить после его появления.)

---

## 10. Что в текущем сервисе поверхностно или отсутствует

1. `src/lib/crm/events.ts` — шина в памяти: без персистентности, без повторов, ошибки обработчиков проглатываются (`console.error`), события вне транзакции; только 6 событий; задачи, сделки (`moveDeal`), лаборатория, контент, комментарии событий не публикуют.
2. `src/instrumentation.ts` + `ensureDefaultAutomations()` — правила регистрируются в двух процессах; события из API обрабатываются в веб-процессе (долгие действия, ИИ — в запросе пользователя недопустимы).
3. `src/lib/crm/automations.ts` `runAutomations` — опрос по временным окнам (`gte(now+p-1h) … lt(now+p)`, `visit_after` 12 ч): при простое воркера напоминания теряются; нет журнала («отправлено 30 дн» — счётчик `sent30d`, который не уменьшается); нет уровней, нет апрува.
4. `src/lib/crm/claims.ts` — `claim/once` хранятся в `webhook_events` (provider=claim/idem): смешение входящих вебхуков и идемпотентности.
5. `src/lib/crm/rules.ts` — 5 правил захардкожены в коде, настройки — только enabled/offset/text (`settings.rules`), нет условий, нет теста, нет журнала, правило `new_lead` вызывается напрямую из `ingestInbound` (в обход шины).
6. ИИ (`src/lib/ai.ts`, `assistant.ts`, `reports.ts`, `posts.ts`, `worker ingestAsset`) — нет учёта токенов/стоимости, нет таблицы запусков, нет бюджета, нет redaction, нет таймаутов; `weeklyReport` без ключа = пустая сводка, с ошибкой — строка «AI-разбор недоступен» (тупик, нет задачи человеку); `posts.runGenerate` без ключа — заготовка (приемлемо), но правки человека не сохраняются как сигнал качества.
7. Утверждения есть только для постов (`posts.status`, `bot.ts` callback `pub/slot`) — нет общей очереди, нет «Входящих решений».
8. Лаборатория `src/app/(app)/lab/board.tsx`, `src/app/api/hypotheses/route.ts` — плоская канбан-доска со свободными текстовыми полями (`metric`, `target`, `result` — строки), нет связи с метриками, экспериментами, снимками, ИИ-шагами, нет базы выводов; `posts.hypothesisId` есть, но нигде не используется в аналитике.
9. Задачи (`schema.tasks`, `src/app/(app)/tasks/page.tsx`, 91 строка) — нет описания, комментариев, вложений, наблюдателей, чек-листов, истории; `createTask/setTaskDone` без событий.
10. Вложения — `assets` только image/video/audio; `/api/files/[...key]` без авторизации (для договоров и фото квартир — недопустимо); `messages.attachments` — jsonb с URL, не связаны с `assets`.
11. История — `activities` только по контакту, `post_events` только по посту; общего audit нет, откат невозможен.
12. Уведомления — только Telegram-рассылка в `TELEGRAM_ALLOWED_CHAT_IDS` (очередь `notify`), нет персональных уведомлений в панели и настроек.
13. Тесты (`tests/*.test.ts`) — `useTestEnv()` ставит `ANTHROPIC_API_KEY="test"`, но нет внедряемого фейкового клиента ИИ — ветки с ИИ фактически не тестируются.

---

## 11. Порядок миграции без поломки

- **M0 (схема, без поведения)**: таблицы раздела 6; расширение `asset_kind`; `idempotency_keys`. Одна миграция, выполняется одним разработчиком до параллельной работы (см. «пакет 0» в critique.md).
- **M1 (outbox)**: `emit()` получает перегрузку `emit(tx, name, payload)` и пишет в `domain_events`; старые in-memory обработчики остаются (двойной режим). Добавить публикацию недостающих событий в сервис-слой (`moveDeal`, `createTask`, `setTaskDone`, `ingestInbound`, hypotheses API, `posts.update`). Экран «Журнал событий» только для чтения.
- **M2 (движок)**: воркер `engine.dispatch/step/tick`; системные правила засеваются с теми же ключами; адаптер читает параметры из `settings.rules` и `automations`. Правила запускаются в `shadow`, сравнение с legacy 3–7 дней (refKey задач одинаковые — дублей не будет даже при ошибке). Затем legacy-обработчики снимаются (`unregisterRules`), `runAutomations` → сборщики; `sent30d` — вычисляемый из runs. `claims` → ключи шагов (старые ключи переносятся одноразовым скриптом, чтобы не отправить повторно).
- **M3 (полиморфные сервисы)**: comments/attachments/audit/notifications/subscriptions + `<EntityActivity>`; порядок внедрения карточек: задача → заказ → сделка → контакт → лаборатория → пост. `mutate()` с audit — по мере перевода API.
- **M4 (рантайм агентов)**: `ai/client.ts`, `defineAgent`, `ai_runs`, `approvals`, `/decisions`, `/settings/ai`; перенос существующих вызовов (`describeImage`, `generatePost`, `summarizeWeek`, assistant) на рантайм без изменения поведения + учёт стоимости. Утверждение постов → `approvals` (старые статусы поста сохраняются, approval — обёртка).
- **M5 (агенты MVP)**: inbound_triage, daily_brief, quote_drafter, лабораторный цикл (4 агента + снимки метрик), thread_summary, review_analyzer.
- **M6**: удаление адаптеров `settings.rules`/`automations` → UI правил целиком на `automation_rules`.

## 12. Тестируемость

- Чистые функции: `evaluateCondition`, `matchRules`, `computeIdempotencyKey`, `applyOffset` (есть), `fillTemplate` (есть), redaction, валидатор чисел — юнит-тесты.
- Интеграционные (существующая обвязка `tests/setup-db.ts`): `ENGINE_INLINE=1` → `drainEngine()` выполняет очередь синхронно в тесте; проверки: событие дважды → один run; падение на шаге 2 → повтор не повторяет шаг 1; guard отменяет отложенный шаг; уровень 0–4 даёт ожидаемые артефакты (ничего / задача / кнопка / апрув / применено + журнал); без ключа → ai_run human + задача → submit → тот же apply.
- ИИ: интерфейс `AiClient` с внедрением; в тестах — фикстурный клиент (записанные ответы tool_use), **только в тестах**, в демо и проде запрещён (проверка env при старте). Контракт: JSON Schema каждого агента валидна для API; evals-набор по агенту с ключом вручную/в CI по расписанию.
- Тест «нет утечек ПДн»: снимок контекста каждого агента на фикстурном контакте не содержит телефона/email/IBAN.

## 13. Экраны (блоки сверху вниз)

- `/settings/automation`: вкладки модулей → список правил (название, «Когда → Что», уровень-переключатель 0–4 с потолком, режим, за 30 дней: запусков / утверждено без правок / сбоев, последний запуск) → карточка правила: Когда, Если, Через, Что сделать (шаги), Тексты по языкам, Уровень, Теневой режим, «Проверить на примере», История версий.
- `/automation/runs`: фильтры (статус, модуль, правило, объект, период) → таблица → карточка запуска (событие, шаги, вход/выход, попытки, кнопки).
- `/decisions`: см. раздел 4.
- `/settings/ai`: статус ключа, бюджет (полоса месяц/день), таблица агентов (уровень, модель, расход, качество), приватность (галочки категорий данных), доп. инструкции владельца.
- Карточка ai_run: вход (отредактированный, с плашками «скрыто: телефон»), вывод, правка (diff), стоимость, модель, кто решил, «Отменить».
- Любая карточка сущности: плашки «Ожидает решения», «Сделано автоматически», блок `<EntityActivity>`, кнопки уровня 2 («Черновик ответа», «Резюме», «Черновик КП», «Предложить гипотезы»).

## 14. Метрики

- Движок: запусков/день по правилам, % сбоев, % повторов, p95 «событие → действие», размер очереди `domain_events` не разосланных (алерт > 100 или старше 5 мин), пропущенные сборщиком.
- ИИ: стоимость по агенту/месяц и на утверждённый результат, % утверждено без правок, средняя доля правки, % отклонений по причинам, % провалов валидации, доля ручного режима.
- Решения: среднее время до решения, число истёкших, доля пакетных.
- Бизнес-исходы: время первого ответа клиенту, «замер → КП отправлено», конверсия КП, неявки после напоминаний, лаборатория «идея → решение» и экспериментов/месяц, часы ручной работы, сэкономленные автоматикой (оценка по ручным задачам, ставшим ур. 4).

---

## 15. Приоритеты

**Must (первый рабочий месяц)**
1. M0 схема + M1 outbox + публикация событий всех модулей (каталог v1, минимум: задачи, сделки, заказы, КП, платежи, записи, входящие, лаборатория, посты).
2. M2 движок: правила с уровнями 0–4, задержки+guard, сборщики вместо окон, журнал запусков, повтор/отмена, circuit breaker, перенос 5 правил + 5 автоматизаций; исправление потери напоминаний при простое воркера.
3. Полиморфные комментарии с @, вложения (приватные, авторизованная выдача), audit, уведомления в панели, наблюдатели — сначала на задаче и заказе.
4. Рантайм агентов + `ai_runs` + бюджет + redaction + ручной режим (форма из схемы) + `approvals` + `/decisions` (+ Telegram-кнопки).
5. Агенты: inbound_triage, daily_brief, quote_drafter, лабораторный цикл (hypothesis_generator, experiment_designer, results_analyst, conclusion_author) + ежедневные снимки метрик экспериментов; перенос content_writer и weekly_report на рантайм.
6. Тесты: drainEngine, фикстурный AiClient, тесты уровней, идемпотентности, ручного режима, отсутствия ПДн.

**Next**: thread_summary, review_analyzer, followup_writer, campaign_writer; теневой режим и dry-run в UI; предложения повысить/понизить уровень; откат с конфликтами; ассистент (Джарвис) через реестр действий; evals-набор.

**Later**: @ИИ в комментариях, task_breakdown, lead_scorer, translator, пользовательские правила с нуля (кроме копий системных), A/B версий промптов, внешние вебхуки как действия (Zapier-совместимый выход), хранение эмбеддингов для поиска по `learnings`/переписке.
