import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business, Contact, Conversation, Task } from "../db/schema";
import { CHANNEL_LABEL } from "./constants";
import { MANUAL_PREFIX, NotFound, UserError, findDuplicates, findOrCreateContact, logActivity, phoneProblem, createTask, type ContactHint } from "./service";
import { completeByRefKey, setTaskStatus } from "./tasks";
import { withTx, userActor } from "../mutate";

type Channel = Conversation["channel"];

/** Channels a person can record by hand («клиент написал в WhatsApp», «клиент позвонил»). */
export const MANUAL_CHANNELS = ["whatsapp", "instagram", "telegram", "email", "sms", "phone", "web"] as const;

export type Direction = "in" | "out" | "note";

export type NewContactInput = ContactHint & { source?: Channel | null; allowDuplicate?: boolean };

/** Manual dialog of a contact on a channel (one per contact, business and channel). */
export async function ensureManualConversation(contact: Pick<Contact, "id">, business: Business, channel: Channel) {
  const cv = schema.conversations;
  const [conv] = await db().insert(cv).values({
    business, channel, externalId: `${MANUAL_PREFIX}${contact.id}:${channel}`, contactId: contact.id, status: "open",
  }).onConflictDoUpdate({ target: [cv.channel, cv.externalId, cv.business], set: { contactId: contact.id } }).returning();
  return conv;
}

/** Create a contact by hand; a possible duplicate stops the save (409 with the existing card) unless the person confirmed it. */
export async function createContactChecked(business: Business, input: NewContactInput) {
  const phoneErr = phoneProblem(input.phone);
  if (phoneErr) throw new UserError(phoneErr, 422);
  if (!input.allowDuplicate) {
    const dups = await findDuplicates(input);
    if (dups.length) {
      const d = dups[0];
      throw new UserError(`Клиент уже есть в базе: ${d.name || "без имени"}${d.phone ? `, ${d.phone}` : ""}. Откройте его карточку, чтобы не создавать дубль.`, 409, { duplicate: d });
    }
  }
  return findOrCreateContact(business, input.source ?? "phone", input);
}

export type RecordInput = {
  business: Business;
  contactId?: string;
  newContact?: NewContactInput & { name: string };
  channel: Channel;
  direction: Direction;
  text: string;
  at?: Date;
  /** «клиент написал»: needs an answer (starts the 15-minute timer). Default true; false for «ответ не нужен». */
  needsReply?: boolean;
  task?: { title: string; dueAt: Date | null } | null;
  actor?: string;
  authorId?: string | null;
  clientKey?: string | null;
};

const DIR_LABEL: Record<Direction, string> = { in: "Клиент", out: "Мы", note: "Заметка" };
const channelWord = (c: Channel, d: Direction) => c === "phone" ? (d === "in" ? "Входящий звонок" : d === "out" ? "Исходящий звонок" : "Заметка о звонке") : `${DIR_LABEL[d]} · ${CHANNEL_LABEL[c] ?? c}`;

/**
 * Manual record of a client interaction (замена вебхука): contact (existing or new), a message in the manual dialog and an
 * optional task. «Я написал» (out) never creates unread/SLA and clears «ждёт ответа»; «клиент написал» (in) starts SLA only when
 * a reply is needed. Repeating the same `clientKey` returns the first result.
 */
export async function recordInteraction(p: RecordInput) {
  const text = p.text.trim();
  if (!text) throw new UserError("Напишите, что именно сказал клиент или что вы ответили.", 422);
  let contact: Contact | undefined;
  if (p.contactId) {
    [contact] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, p.contactId));
    if (!contact) throw new NotFound("Клиент не найден: возможно, его уже удалили.");
  } else if (p.newContact) {
    contact = await createContactChecked(p.business, p.newContact);
  } else throw new UserError("Выберите клиента или добавьте нового.", 422);

  if (p.at && p.at.getTime() > Date.now() + 5 * 60_000) throw new UserError("Время обращения в будущем. Укажите, когда это произошло.", 422);
  const at = p.at ?? new Date();
  if (!contact.businesses.includes(p.business)) {
    await db().update(schema.contacts).set({ businesses: [...contact.businesses, p.business] }).where(eq(schema.contacts.id, contact.id));
  }
  const conv = await ensureManualConversation(contact, p.business, p.channel);
  const [dupMsg] = p.clientKey ? await db().select({ id: schema.messages.id }).from(schema.messages).where(eq(schema.messages.externalId, `manual:${p.clientKey}`)) : [];
  if (dupMsg) return { contact, conversation: conv, message: null, task: null as Task | null, duplicate: true as const };

  const [message] = await db().insert(schema.messages).values({
    conversationId: conv.id, direction: p.direction, text, authorId: p.authorId ?? null, createdAt: at,
    delivery: p.direction === "out" ? "manual_sent" : "sent", externalId: p.clientKey ? `manual:${p.clientKey}` : null,
  }).onConflictDoNothing().returning();
  if (!message) return { contact, conversation: conv, message: null, task: null as Task | null, duplicate: true as const };

  const cv = schema.conversations;
  const wait = p.direction === "in" && p.needsReply !== false;
  await db().update(cv).set({
    lastMessageAt: sql`greatest(${cv.lastMessageAt}, ${at.toISOString()}::timestamptz)`,
    lastPreview: `${p.direction === "out" ? "Вы" : p.direction === "note" ? "Заметка" : "Клиент"}: ${text.slice(0, 120)}`,
    ...(p.direction === "in" ? { status: "open" as const } : {}),
    ...(wait ? { slaDueAt: sql`coalesce(${cv.slaDueAt}, ${(await (await import("./service")).slaDueFor(p.business, at)).toISOString()}::timestamptz)` } : {}),
    ...(p.direction === "out" ? { unread: 0, slaDueAt: null } : {}),
  }).where(eq(cv.id, conv.id));
  if (p.direction === "out") await completeByRefKey(`rule:new_lead:${conv.id}`);
  await logActivity(contact.id, "message", `${channelWord(p.channel, p.direction)}: ${text.length > 140 ? `${text.slice(0, 140)}…` : text}`, { business: p.business, ref: `conv:${conv.id}`, actor: p.actor });

  let task: Task | null = null;
  if (p.task?.title.trim()) {
    task = await createTask({ business: p.business, title: p.task.title.trim(), dueAt: p.task.dueAt, contactId: contact.id, assigneeId: p.authorId ?? null });
  }
  return { contact, conversation: conv, message, task, duplicate: false as const };
}

/**
 * «Отправлено» on a «К отправке» task: the person sent the text by hand. Writes an outgoing message (delivery manual_sent) to the
 * manual dialog, clears «ждёт ответа» and closes the task. The text sent may differ from the draft: the edited text is stored.
 */
export async function markTaskSent(taskId: string, p: { text?: string; actor?: string; authorId?: string | null } = {}) {
  const [t] = await db().select().from(schema.tasks).where(eq(schema.tasks.id, taskId));
  if (!t) throw new NotFound("Задача не найдена: возможно, её уже удалили.");
  if (!t.draft && !p.text) throw new UserError("У этой задачи нет текста сообщения.", 409);
  if (t.done) return { task: t, message: null, duplicate: true as const };
  const actor = userActor(p.authorId);
  if (!t.contactId) {
    const done = await withTx((tx) => setTaskStatus(tx, taskId, "done", actor, { onlyIfOpen: true }));
    return done ? { task: done, message: null, duplicate: false as const } : { task: t, message: null, duplicate: true as const };
  }
  const [contact] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, t.contactId));
  if (!contact) throw new NotFound("Клиент этой задачи удалён.");
  const business: Business = t.business ?? contact.businesses[0] ?? "polar";
  const channel: Channel = t.channel ?? (contact.phone ? "whatsapp" : contact.email ? "email" : "phone");
  const text = (p.text ?? t.draft ?? "").trim();
  if (!text) throw new UserError("Текст сообщения пустой.", 422);
  // Atomic claim of the task: a double click records one message.
  const claimed = await withTx((tx) => setTaskStatus(tx, taskId, "done", actor, { onlyIfOpen: true }));
  if (!claimed) return { task: t, message: null, duplicate: true as const };
  const conv = await ensureManualConversation(contact, business, channel);
  const [message] = await db().insert(schema.messages).values({ conversationId: conv.id, direction: "out", text, authorId: p.authorId ?? null, delivery: "manual_sent" }).returning();
  await db().update(schema.conversations).set({ lastMessageAt: new Date(), lastPreview: `Вы: ${text.slice(0, 120)}`, unread: 0, slaDueAt: null }).where(eq(schema.conversations.id, conv.id));
  await logActivity(contact.id, "message", `Отправлено вручную (${CHANNEL_LABEL[channel] ?? channel}): ${text.length > 140 ? `${text.slice(0, 140)}…` : text}`, { business, ref: `conv:${conv.id}`, actor: p.actor });
  // Real dialogs of this client on the same business also stop waiting for an answer: the person has just answered.
  await db().update(schema.conversations).set({ slaDueAt: null }).where(and(eq(schema.conversations.contactId, contact.id), eq(schema.conversations.business, business), sql`${schema.conversations.channel} = ${channel}`));
  return { task: claimed, message, duplicate: false as const };
}

