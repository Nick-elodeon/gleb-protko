/**
 * S9 (03-spec §8, решение владельца): текст клиентов Polar Recovery Club никогда не уходит в ИИ (там бывает здоровье).
 * Один источник правды для всех путей: разбор входящего, понимание клиента, резюме переписки, правка карточки, КП, замер,
 * а также шлюз и `runAgent` (страховка для прямых вызовов и ручного повтора шага).
 *
 * Клиент Polar — если выполняется хоть одно:
 *   • в `contacts.businesses` есть `polar`;
 *   • у контакта есть диалог Polar (`conversations.business = 'polar'`);
 *   • у контакта есть сделка Polar (`deals.business = 'polar'`).
 * Единственный способ включить старое поведение — флаг `ai.polar_triage_text` (по умолчанию выключен).
 *
 * Исключение (решение владельца 16.12): разбор входящего (`inbound_triage`) читает сообщения клиентов Polar, чтобы администратор
 * видел, о чём пишут, и ничего не терялось. Слова о здоровье по-прежнему не уходят в модель (шлюз: `special_category`), ИИ
 * никогда не даёт медицинского ответа, а в Telegram и пуш текст клиента Polar не попадает (notify/pii).
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "../db";
import { loadFeatureFlags } from "../auth/flags";

/** Агенты, которым текст клиентов Polar разрешён решением владельца (16.12). */
export const POLAR_TEXT_AGENTS: ReadonlySet<string> = new Set(["inbound_triage", "inbox_first_reply", "inbox_reply_learner"]);

/** Флаг владельца: текст клиентов Polar разрешено отправлять в ИИ. По умолчанию нет. */
export async function polarTextAllowed(): Promise<boolean> {
  return (await loadFeatureFlags())["ai.polar_triage_text"] === true;
}

/** Есть ли среди контактов клиент Polar (по полю, диалогам или сделкам). */
export async function hasPolarClient(ids: readonly (string | null | undefined)[] | undefined): Promise<boolean> {
  const list = [...new Set((ids ?? []).filter((x): x is string => Boolean(x)))];
  if (!list.length) return false;
  const [byField] = await db().select({ id: schema.contacts.id }).from(schema.contacts)
    .where(and(inArray(schema.contacts.id, list), sql`${schema.contacts.businesses} @> '["polar"]'::jsonb`)).limit(1);
  if (byField) return true;
  const [byConv] = await db().select({ id: schema.conversations.id }).from(schema.conversations)
    .where(and(inArray(schema.conversations.contactId, list), eq(schema.conversations.business, "polar"))).limit(1);
  if (byConv) return true;
  const [byDeal] = await db().select({ id: schema.deals.id }).from(schema.deals)
    .where(and(inArray(schema.deals.contactId, list), eq(schema.deals.business, "polar"))).limit(1);
  return Boolean(byDeal);
}

/**
 * Нельзя ли отправлять в ИИ текст этих клиентов / этого диалога. `business` — бизнес диалога (если есть).
 * true → модель не вызывается, текст никуда не передаётся.
 */
export async function polarTextBlocked(p: { business?: string | null; contactIds?: readonly (string | null | undefined)[]; agentKey?: string | null }): Promise<boolean> {
  if (p.agentKey && POLAR_TEXT_AGENTS.has(p.agentKey)) return false;
  if (p.business !== "polar" && !(await hasPolarClient(p.contactIds))) return false;
  return !(await polarTextAllowed());
}
