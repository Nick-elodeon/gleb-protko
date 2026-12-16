/**
 * Очередь «Не распределено» (16.12): сообщения WhatsApp / Instagram на номер или аккаунт без бизнеса (`unrouted_messages`).
 * Видит и решает только владелец. «В HomeStory» / «В Polar» — все сообщения этого человека с этого аккаунта уходят во «Входящие»
 * бизнеса обычным путём (`ingestInbound`: клиент, заявка, таймер ответа); «Убрать» — спам, ничего не создаётся.
 */
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business, Conversation, UnroutedMessage } from "../db/schema";
import { NotFound, UserError } from "./errors";

const CHANNELS = new Set<Conversation["channel"]>(["whatsapp", "instagram", "messenger", "telegram", "email"]);

/**
 * «Не распределено»: an inbound lead whose business is unknown goes to the owners only (a personal notification, important
 * kind). The raw payload stays in `webhook_events`. Nothing is created in either business, so no manager sees the personal data.
 */
export async function unroutedLead(key: string, title: string, lines: string[]) {
  const { ownerIds, notifyNow } = await import("../engine/consumers");
  const owners = await ownerIds();
  console.warn(`[unrouted] unrouted lead ${key}: owners=${owners.length}`);
  if (!owners.length) return;
  await notifyNow({ to: owners, kind: "lead_unrouted", entity: null, actorId: "system", title: `Не распределено: ${title}`, body: lines.filter(Boolean).join("\n"), dedupeKey: `lead_unrouted:${key}` });
}
/**
 * 16.12: сообщение WhatsApp / Instagram на номер или аккаунт, не привязанный ни к одному бизнесу, не теряется: оно ложится в
 * очередь «Не распределено» (`unrouted_messages`), владельцу — уведомление `lead_unrouted`. Владелец одним нажатием отправляет его
 * во «Входящие» нужного бизнеса (`routeUnrouted`). Бизнес номера — одна функция `resolveBusinessForAccount` (lib/crm/routing).
 */
export async function queueUnrouted(m: { channel: string; accountId: string; threadId: string; contact: Record<string, string | undefined>; text: string; attachments?: { url: string; mime: string; name?: string }[]; externalMessageId: string; at: Date }): Promise<boolean> {
  const [row] = await db().insert(schema.unroutedMessages).values({
    channel: m.channel, accountId: m.accountId, threadId: m.threadId, contact: m.contact, text: m.text.slice(0, 8000), attachments: m.attachments ?? [],
    externalMessageId: m.externalMessageId, receivedAt: m.at,
  }).onConflictDoNothing().returning({ id: schema.unroutedMessages.id });
  if (!row) return false;
  const label = m.channel === "whatsapp" ? "WhatsApp" : m.channel === "instagram" ? "Instagram" : m.channel === "messenger" ? "Messenger" : m.channel;
  // Текст клиента в уведомление не кладём: бизнес неизвестен (может быть Polar), в Telegram он не уходит. Всё — в очереди панели.
  await unroutedLead(`${m.channel}:${m.accountId}:${m.threadId}`, `${label}: сообщение на непривязанный номер или аккаунт`, [
    `Канал: ${label}, аккаунт ${m.accountId || "не указан"}.`, "Сообщение ждёт во «Входящих» → «Не распределено»: выберите бизнес одним нажатием.",
  ]);
  return true;
}


export async function listUnrouted(limit = 100): Promise<UnroutedMessage[]> {
  const U = schema.unroutedMessages;
  return db().select().from(U).where(and(isNull(U.routedAt), isNull(U.dismissedAt))).orderBy(desc(U.receivedAt)).limit(limit);
}

export async function countUnrouted(): Promise<number> {
  return (await listUnrouted(500)).length;
}

export async function routeUnrouted(id: string, business: Business, who: { userId: string }): Promise<{ conversationId: string | null; moved: number }> {
  const U = schema.unroutedMessages;
  const [m] = await db().select().from(U).where(eq(U.id, id));
  if (!m) throw new NotFound("Сообщение не найдено");
  if (m.routedAt) return { conversationId: m.conversationId, moved: 0 };
  if (!CHANNELS.has(m.channel as Conversation["channel"])) throw new UserError("Этот канал пока нельзя распределить из панели.", 422);
  const same = await db().select().from(U).where(and(eq(U.channel, m.channel), eq(U.accountId, m.accountId), eq(U.threadId, m.threadId), isNull(U.routedAt), isNull(U.dismissedAt))).orderBy(asc(U.receivedAt));
  const { ingestInbound } = await import("./service");
  let conversationId: string | null = null;
  for (const x of same) {
    const r = await ingestInbound({
      business, channel: x.channel as Conversation["channel"], threadId: x.threadId, contact: x.contact, text: x.text,
      externalMessageId: x.externalMessageId ?? undefined, at: x.receivedAt, attachments: x.attachments,
    });
    if (!r.duplicate) conversationId = r.conversation.id;
    await db().update(U).set({ business, routedAt: new Date(), routedBy: who.userId, conversationId: r.duplicate ? null : r.conversation.id }).where(eq(U.id, x.id));
  }
  return { conversationId, moved: same.length };
}

export async function dismissUnrouted(id: string): Promise<void> {
  const U = schema.unroutedMessages;
  const [m] = await db().select({ id: U.id }).from(U).where(eq(U.id, id));
  if (!m) throw new NotFound("Сообщение не найдено");
  await db().update(U).set({ dismissedAt: new Date() }).where(eq(U.id, id));
}
