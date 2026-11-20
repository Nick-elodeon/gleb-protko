/**
 * S14: клиент попросил не писать. Флаг на контакте (`contacts.unsubscribed_at`) останавливает АВТОСООБЩЕНИЯ (правила, напоминания,
 * ночной автоответ, рассылки: `checkSend` и `sendMessage`); ручные сообщения сотрудника не блокируются, в диалоге виден значок
 * и предупреждение. Владельцу и менеджерам бизнеса — строка в ленте «Клиент попросил не писать». Все маркетинговые согласия снимаются.
 */
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import { mutate, userActor, withTx } from "../mutate";
import { deliverMany, notify } from "../notify";
import { logActivity } from "../crm/activity";
import { localeOf } from "../tgpult/strings";
import { unsubBlockReason, unsubTexts } from "../tgpult/unsub-text";
import { detectUnsubscribe, type UnsubVerdict } from "./unsubscribe-intent";
import { revokeAllMarketing } from "./service";


export { detectUnsubscribe } from "./unsubscribe-intent";

export async function isUnsubscribed(contactId: string): Promise<boolean> {
  const [c] = await db().select({ at: schema.contacts.unsubscribedAt }).from(schema.contacts).where(eq(schema.contacts.id, contactId));
  return !!c?.at;
}

/** Кто видит строку в ленте: владельцы и менеджеры этого бизнеса. */
async function feedRecipients(business: Business) {
  const U = schema.users;
  return db().select({ id: U.id, locale: U.locale }).from(U)
    .where(and(eq(U.active, true), or(eq(U.role, "owner"), and(eq(U.role, "manager"), sql`${business} = any(${U.businesses})`))));
}

export type UnsubOutcome = "unsubscribed" | "maybe" | "none";

/**
 * Разобрать входящее сообщение (после того как оно сохранено). `messageId` — для ключа «один раз на сообщение».
 * Модель не вызывается ни для какого бизнеса: правила одинаково работают для Polar (текст клиента в ИИ не уходит) и HomeStory.
 */
export async function applyUnsubscribeIntent(p: { contactId: string; business: Business; channel: string; text: string; messageId: string }): Promise<UnsubOutcome> {
  const v: UnsubVerdict = detectUnsubscribe(p.text);
  if (v.verdict === "no") return "none";
  const [contact] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, p.contactId));
  if (!contact) return "none";
  const name = contact.name?.trim() || "—";
  const yes = v.verdict === "yes";
  if (yes && contact.unsubscribedAt) return "none"; // уже остановлено: второй раз не шумим
  const ids = await withTx(async (tx) => {
    if (yes) {
      await tx.update(schema.contacts).set({ unsubscribedAt: new Date(), unsubscribedVia: `rule:${v.lang ?? "ru"}` }).where(eq(schema.contacts.id, p.contactId));
      await revokeAllMarketing(tx, p.contactId, { source: "chat", evidence: { channel: p.channel, messageId: p.messageId, rule: v.rule }, actor: { kind: "integration" } });
      await mutate(tx, { entityType: "contact", entityId: p.contactId, actor: { kind: "integration" }, changes: { unsubscribed: [null, `rule:${v.lang}`] } });
    }
    const out: string[] = [];
    for (const r of await feedRecipients(p.business)) {
      const txt = unsubTexts(localeOf({ locale: r.locale }), yes, name);
      out.push(...await notify(tx, {
        to: r.id, kind: "client_unsubscribed", entity: { type: "contact", id: p.contactId }, actorId: "system",
        title: txt.title, body: txt.body,
        actions: [{ key: "open", label: txt.open }], dedupeKey: `${yes ? "unsub" : "unsub_maybe"}:${p.messageId}`,
      }));
    }
    return out;
  });
  if (yes) await logActivity(p.contactId, "consent", "Клиент попросил не писать: автосообщения остановлены", { business: p.business, actor: "system" }).catch(() => undefined);
  await deliverMany(ids);
  return yes ? "unsubscribed" : "maybe";
}

/** Сотрудник снял (или поставил) отметку вручную: клиент передумал или написал по ошибке. */
export async function setUnsubscribed(contactId: string, on: boolean, actorUserId: string): Promise<void> {
  await withTx(async (tx) => {
    const [cur] = await tx.select({ at: schema.contacts.unsubscribedAt }).from(schema.contacts).where(eq(schema.contacts.id, contactId)).for("update");
    if (!cur) return;
    if (!!cur.at === on) return;
    await tx.update(schema.contacts).set(on ? { unsubscribedAt: new Date(), unsubscribedVia: "staff" } : { unsubscribedAt: null, unsubscribedVia: null }).where(eq(schema.contacts.id, contactId));
    await mutate(tx, { entityType: "contact", entityId: contactId, actor: userActor(actorUserId), changes: { unsubscribed: [cur.at ? "on" : null, on ? "on" : null] } });
  });
}

export { unsubBlockReason };

/** Для списков: какие из контактов попросили не писать. */
export async function unsubscribedAmong(ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await db().select({ id: schema.contacts.id }).from(schema.contacts).where(and(inArray(schema.contacts.id, ids), sql`${schema.contacts.unsubscribedAt} is not null`));
  return new Set(rows.map((r) => r.id));
}
