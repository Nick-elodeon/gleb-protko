/**
 * S7 (03-spec §8): в Telegram нет имени и текста клиента Polar. Любое личное уведомление, чей объект — клиент, запись, разговор,
 * сделка или решение про клиента Polar (и общие карточки без бизнеса), уходит с общей строкой «… ждёт в панели» и без тела.
 * Задачи без клиента и свои сообщения команды проходят как раньше. Для HomeStory тексты клиентов обрезаются до 120 знаков.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { Locale } from "../locale";
import { clip, hidesClient, MAX_CLIENT_TEXT } from "../tgpult/pii";
import { tr } from "../tgpult/strings";

type Notification = typeof schema.notifications.$inferSelect;
const UUID = /^[0-9a-f-]{36}$/i;

/** Бизнес объекта уведомления: `polar`, `homestory`, `both` (клиент обоих) или null (нет объекта или не знаем). */
async function entityBusiness(n: Pick<Notification, "entityType" | "entityId">): Promise<{ business: "polar" | "homestory" | "both" | null; kind?: string; client: boolean }> {
  const id = n.entityId;
  if (!n.entityType || !id || !UUID.test(id)) {
    // booking ids are Altegio's, not uuids
    return n.entityType === "booking" ? { business: "polar", client: true } : { business: null, client: false };
  }
  const d = db(), s = schema;
  switch (n.entityType) {
    case "approval": { const [a] = await d.select({ b: s.approvals.business, k: s.approvals.kind }).from(s.approvals).where(eq(s.approvals.id, id)); return { business: a?.b ?? "both", kind: a?.k, client: true }; }
    case "conversation": { const [c] = await d.select({ b: s.conversations.business }).from(s.conversations).where(eq(s.conversations.id, id)); return { business: c?.b ?? "both", client: true }; }
    case "deal": { const [x] = await d.select({ b: s.deals.business }).from(s.deals).where(eq(s.deals.id, id)); return { business: x?.b ?? "both", client: true }; }
    case "contact": { const [c] = await d.select({ b: s.contacts.businesses }).from(s.contacts).where(eq(s.contacts.id, id)); const b = c?.b ?? []; return { business: b.length === 1 ? b[0] : "both", client: true }; }
    case "booking": return { business: "polar", client: true };
    case "order": return { business: "homestory", client: true };
    case "task": { const [t] = await d.select({ b: s.tasks.business, c: s.tasks.contactId }).from(s.tasks).where(eq(s.tasks.id, id)); return { business: t?.b ?? null, client: !!t?.c }; }
    default: return { business: null, client: false };
  }
}

/** The notification as Telegram may show it. */
export async function telegramSafe(n: Notification, locale: Locale = "ru"): Promise<Notification> {
  const e = await entityBusiness(n);
  if (!e.client) return n;
  if (e.business === "homestory") return { ...n, title: clip(n.title, MAX_CLIENT_TEXT + 40), body: clip(n.body, MAX_CLIENT_TEXT) };
  // Polar, a client of both, or an object without a business: only the topic
  if (n.entityType === "approval" && e.kind && !hidesClient(e.business === "both" || !e.business ? "all" : e.business, e.kind)) return n;
  const polar = e.business === "polar";
  const client = n.entityType === "approval" || n.entityType === "conversation" || n.entityType === "contact";
  return { ...n, title: tr(locale, polar ? (client ? "card.polar.client" : "notif.polar") : client ? "card.client" : "card.other"), body: "" };
}
