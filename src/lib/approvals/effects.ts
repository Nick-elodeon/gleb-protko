/**
 * Что каждый вид решения делает вне панели (`KindEffect`, 03-spec §4.4). Один источник правды для пакета «Одобрить безопасные»,
 * для типа карточки и для честных глаголов. Новый вид без записи здесь считается `client_message`: по умолчанию НЕ пакетный.
 * Файл не импортирует registry (нет цикла): registry читает отсюда.
 */
import type { KindEffect } from "@/lib/contracts";

const EFFECTS: Record<string, KindEffect> = {
  // внутреннее: ничего не уходит наружу, денег нет
  "content.plan": "internal",
  "content.lesson": "internal",
  "ai.lesson": "internal",
  "lab.hypotheses": "internal",
  "lab.report": "internal",
  "quote.draft": "internal",
  "idea.plan": "internal",
  "task.assign": "internal",
  "task.stuck": "internal",
  "lab.decision": "internal_reversible",
  "consent.unsubscribe": "internal_reversible",
  // наружу
  "post.publish": "publish",
  "lab.launch": "publish",
  "message.send": "client_message",
  "inbox.first_reply": "client_message",
  "outbox.send": "client_message",
  "quote.send": "client_message",
  "campaign.send": "client_message",
  // деньги
  "discount": "money",
  "expense": "money",
  "refund": "money",
  "month.close": "money",
  // данные и доступы
  "data.delete": "data",
  "data.retention": "data",
  "content.connect": "data",
  // автономия ИИ
  "rule.level_change": "rule",
  "ai.apply": "rule",
};

const ADS = /^(ads|mkt)\./;

export function kindEffect(kind: string): KindEffect {
  if (EFFECTS[kind]) return EFFECTS[kind];
  if (ADS.test(kind)) return "ads";
  if (kind.startsWith("data.")) return "data";
  return "client_message";
}

/**
 * Белый список пакета (§4.4): вид должен быть и с безопасным эффектом, и назван здесь.
 * `lab.decision` внутренний, но меняет подход «везде»: решается по одному.
 */
export const BATCH_SAFE_KINDS: readonly string[] = [
  "content.plan", "content.lesson", "ai.lesson", "lab.hypotheses", "lab.report", "quote.draft", "idea.plan", "task.assign", "task.stuck",
];

export const isSafeEffect = (e: KindEffect) => e === "internal" || e === "internal_reversible";

/** Вид, который может войти в пакет (до проверок самой карточки). */
export const batchSafeKind = (kind: string): boolean => BATCH_SAFE_KINDS.includes(kind) && isSafeEffect(kindEffect(kind));
