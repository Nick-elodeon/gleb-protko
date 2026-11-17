# Запросы волны 6 (от пакетов 5A–5x)

## От 5A (агенты переписки и замера)

Миграций нет: данные лежат в `ai_runs.output`, `contacts.profile` (jsonb), согласованиях и задачах.

Что нужно от интегратора:

1. `message.send`: одобрение сейчас только создаёт в outbox задачу «К отправке» с черновиком, ничего не уходит. Пакет 5B должен переключить `run` в `src/lib/messaging/kinds.ts` на отправку через канал (`sendMessage`).
2. Однострочные правки общих файлов: `src/lib/engine/index.ts` (`import "../messaging/rules"`), `src/lib/approvals/registry.ts` (регистрация `MESSAGING_KINDS`), `src/lib/approvals/types.ts` (`message.send`, `quote.draft` в `KNOWN_KINDS`), `src/lib/approvals/service.ts` (`decideApproval` проставляет `ai_runs.review`), `src/lib/ai/run-agent.ts` (отозванное согласие `ai_processing` = «не обрабатывать ИИ»), `src/lib/ai/agents/index.ts` (экспорт 5 агентов), `src/lib/autopilot/catalog.ts` (4 записи, wave 5), `src/lib/auth/flags.ts` (5 флагов `ai.*`, включены).
3. Новые правила движка: `crm.inbound_triage` (по умолчанию 3), `crm.night_autoreply` (по умолчанию 0, выключено; включается в «Автопилоте», уровень 4 шлёт шаблон сам), `hs.quote_draft` (3), `crm.profile_extractor` (4).
4. Пакетное одобрение не проставляет `ai_runs.review` (мои виды не low-risk, пакетно не одобряются). Если 5B сделает их пакетными, добавить review и туда.
5. Не сделано: поле `extracted[]` из спецификации триажа; `settleDraftAfterSend` отменяет согласие напрямую, уведомления о нём остаются нерешёнными.
6. Тест `tests/ai-providers.test.ts` требует, чтобы шлюз импортировался только из `src/lib/ai`; код 5A берёт `REFUSAL_TEXT` из `@/lib/ai`.
