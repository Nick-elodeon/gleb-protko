import { and, desc, eq, ilike, inArray, isNull, lt, or, sql, gte } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business, Contact, Conversation, Order, Segment } from "../db/schema";
import { sendOut, ChannelError } from "./channels";
import { claim } from "./claims";
import { ORDER_STAGE_LABEL, ORDER_STAGE_MESSAGE, fillTemplate, stageLabel } from "./constants";
import { fmt } from "../format";

type Channel = Conversation["channel"];
const now = () => new Date();

export class NotFound extends Error {}

// ------------------------------------------------------------------ activity

export async function logActivity(contactId: string, kind: string, text: string, opts: { business?: Business | null; ref?: string; actor?: string } = {}) {
  await db().insert(schema.activities).values({ contactId, kind, text, business: opts.business ?? null, ref: opts.ref ?? null, actor: opts.actor ?? "system" });
  await db().update(schema.contacts).set({ lastActivityAt: now() }).where(eq(schema.contacts.id, contactId));
}

// ------------------------------------------------------------------ contacts

export type ContactHint = Partial<Pick<Contact, "name" | "phone" | "email" | "igUserId" | "igUsername" | "telegramId" | "telegramUsername" | "language">>;

export function normalizePhone(p?: string | null) {
  if (!p) return null;
  const d = p.replace(/[^\d+]/g, "");
  if (!d) return null;
  if (d.startsWith("+")) return d;
  if (d.length === 8) return `+371${d}`; // Latvian local number
  return `+${d}`;
}

/** Match by strongest identifier (IG id, Telegram id, phone, email), else create. */
export async function findOrCreateContact(business: Business, source: Channel, hint: ContactHint): Promise<Contact> {
  const c = schema.contacts;
  const phone = normalizePhone(hint.phone);
  const email = hint.email?.trim().toLowerCase() || null;
  const conds = [
    hint.igUserId ? eq(c.igUserId, hint.igUserId) : undefined,
    hint.telegramId ? eq(c.telegramId, hint.telegramId) : undefined,
    phone ? eq(c.phone, phone) : undefined,
    email ? eq(c.email, email) : undefined,
  ].filter(Boolean);
  if (conds.length) {
    const [found] = await db().select().from(c).where(or(...conds)).limit(1);
    if (found) {
      const patch: Partial<Contact> = {};
      if (!found.businesses.includes(business)) patch.businesses = [...found.businesses, business];
      if (!found.name && hint.name) patch.name = hint.name;
      if (!found.phone && phone) patch.phone = phone;
      if (!found.email && email) patch.email = email;
      if (!found.igUserId && hint.igUserId) patch.igUserId = hint.igUserId;
      if (!found.igUsername && hint.igUsername) patch.igUsername = hint.igUsername;
      if (!found.telegramId && hint.telegramId) patch.telegramId = hint.telegramId;
      if (Object.keys(patch).length) {
        const [u] = await db().update(c).set(patch).where(eq(c.id, found.id)).returning();
        return u;
      }
      return found;
    }
  }
  const [created] = await db().insert(c).values({
    name: hint.name ?? hint.igUsername ?? phone ?? email ?? "Новый клиент",
    phone, email, igUserId: hint.igUserId ?? null, igUsername: hint.igUsername ?? null,
    telegramId: hint.telegramId ?? null, telegramUsername: hint.telegramUsername ?? null,
    language: hint.language ?? "lv", businesses: [business], source,
  }).returning();
  await logActivity(created.id, "contact", "Новый контакт", { business, actor: "system" });
  return created;
}

// ------------------------------------------------------------------ inbox

const WINDOW_MS = 24 * 3600_000;
const SLA_MS = 15 * 60_000;

/** Store an inbound message; idempotent by provider message id. */
export async function ingestInbound(p: {
  business: Business; channel: Channel; threadId: string; contact: ContactHint;
  text: string; externalMessageId?: string; at?: Date; attachments?: { url: string; mime: string; name?: string }[];
}) {
  const at = p.at ?? now();
  if (p.externalMessageId) {
    const [dup] = await db().select({ id: schema.messages.id }).from(schema.messages).where(eq(schema.messages.externalId, p.externalMessageId));
    if (dup) return { duplicate: true as const };
  }
  const contact = await findOrCreateContact(p.business, p.channel, p.contact);
  const cv = schema.conversations;
  const preview = (p.text || (p.attachments?.length ? "Вложение" : "")).slice(0, 140);
  const [conv] = await db().insert(cv).values({
    business: p.business, channel: p.channel, externalId: p.threadId, contactId: contact.id,
    status: "open", unread: 1, lastMessageAt: at, lastPreview: preview,
    windowEndsAt: new Date(at.getTime() + WINDOW_MS), slaDueAt: new Date(at.getTime() + SLA_MS),
  }).onConflictDoUpdate({
    target: [cv.channel, cv.externalId, cv.business],
    set: {
      status: "open", unread: sql`${cv.unread} + 1`, lastMessageAt: at, lastPreview: preview,
      windowEndsAt: new Date(at.getTime() + WINDOW_MS),
      slaDueAt: sql`coalesce(${cv.slaDueAt}, ${new Date(at.getTime() + SLA_MS).toISOString()}::timestamptz)`,
    },
  }).returning();
  const [msg] = await db().insert(schema.messages).values({
    conversationId: conv.id, direction: "in", text: p.text, attachments: p.attachments ?? [],
    externalId: p.externalMessageId ?? null, createdAt: at, delivery: "delivered",
  }).onConflictDoNothing().returning();
  await db().update(schema.contacts).set({ lastActivityAt: at }).where(eq(schema.contacts.id, contact.id));
  return { duplicate: false as const, conversation: conv, message: msg, contact };
}

export async function getConversation(id: string) {
  const [conv] = await db().select().from(schema.conversations).where(eq(schema.conversations.id, id));
  if (!conv) throw new NotFound("Диалог не найден");
  const [contact] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, conv.contactId));
  return { conv, contact };
}

/** Send a reply (or save an internal note). The message is stored even if delivery fails. */
export async function sendMessage(conversationId: string, text: string, opts: { authorId?: string | null; note?: boolean; actor?: string } = {}) {
  const { conv, contact } = await getConversation(conversationId);
  const body = text.trim();
  if (!body) throw new ChannelError("Пустое сообщение");
  const [msg] = await db().insert(schema.messages).values({
    conversationId, direction: opts.note ? "note" : "out", text: body, authorId: opts.authorId ?? null,
    delivery: opts.note ? "sent" : "queued",
  }).returning();
  if (opts.note) return { message: msg };

  let delivery = "sent", error: string | null = null, externalId: string | null = null;
  try {
    if (conv.windowEndsAt && conv.windowEndsAt < now() && (conv.channel === "whatsapp" || conv.channel === "instagram")) {
      throw new ChannelError("Окно 24 часа закрыто: нужен утверждённый шаблон WhatsApp или ответ клиента", false, true);
    }
    externalId = (await sendOut(conv, contact, body)) || null;
  } catch (e) {
    delivery = "failed";
    error = (e as Error).message;
  }
  const [saved] = await db().update(schema.messages).set({ delivery, error, externalId }).where(eq(schema.messages.id, msg.id)).returning();
  // Only a human reply clears "unanswered"; automated and campaign sends leave inbox state alone.
  const human = Boolean(opts.authorId);
  await db().update(schema.conversations).set({
    lastMessageAt: now(), lastPreview: `${human ? "Вы" : "Авто"}: ${body.slice(0, 120)}`,
    ...(human ? { unread: 0, slaDueAt: null } : {}),
  }).where(eq(schema.conversations.id, conversationId));
  return { message: saved };
}

export async function markRead(conversationId: string) {
  await db().update(schema.conversations).set({ unread: 0 }).where(eq(schema.conversations.id, conversationId));
}

/** Find the best conversation to reach a contact for a business (WhatsApp first). */
export async function preferredConversation(contactId: string, business: Business) {
  const rows = await db().select().from(schema.conversations)
    .where(and(eq(schema.conversations.contactId, contactId), eq(schema.conversations.business, business)))
    .orderBy(desc(schema.conversations.lastMessageAt));
  const order: Channel[] = ["whatsapp", "telegram", "instagram", "email"];
  const rank = (c: Channel) => { const i = order.indexOf(c); return i === -1 ? order.length : i; }; // unknown channels go last
  // Manual phone/web records are journal entries, not a reachable channel: never pick them for outgoing messages.
  return rows.filter((r) => r.channel !== "phone" && r.channel !== "web").sort((a, b) => rank(a.channel) - rank(b.channel))[0] ?? null;
}

/** Open (or create) a conversation on a channel for an outbound message to a known contact. */
export async function ensureConversation(contact: Contact, business: Business, channel: Channel) {
  const threadId = channel === "whatsapp" ? contact.phone?.replace("+", "") : channel === "email" ? contact.email
    : channel === "telegram" ? contact.telegramId : channel === "instagram" ? contact.igUserId : null;
  if (!threadId) return null;
  const cv = schema.conversations;
  const [conv] = await db().insert(cv).values({ business, channel, externalId: threadId, contactId: contact.id, status: "closed" })
    .onConflictDoUpdate({ target: [cv.channel, cv.externalId, cv.business], set: { contactId: contact.id } }).returning();
  return conv;
}

// ------------------------------------------------------------------ deals

export async function createDeal(p: { business: Business; contactId: string; title: string; stage: string; value?: number; source?: Channel | null; ownerId?: string | null; actor?: string }) {
  const [d] = await db().insert(schema.deals).values({
    business: p.business, contactId: p.contactId, title: p.title, stage: p.stage, value: String(p.value ?? 0),
    source: p.source ?? null, ownerId: p.ownerId ?? null,
  }).returning();
  await logActivity(p.contactId, "deal", `Сделка «${d.title}»: ${stageLabel(d.stage, d.business)}`, { business: p.business, ref: `deal:${d.id}`, actor: p.actor });
  return d;
}

export async function moveDeal(id: string, to: { stage?: string; status?: "open" | "won" | "lost"; lostReason?: string }, actor = "system") {
  const [cur] = await db().select().from(schema.deals).where(eq(schema.deals.id, id));
  if (!cur) throw new NotFound("Сделка не найдена");
  if (to.status === "lost" && !to.lostReason?.trim()) throw new Error("Укажите причину проигрыша");
  const [d] = await db().update(schema.deals).set({
    ...(to.stage ? { stage: to.stage, stageChangedAt: now() } : {}),
    ...(to.status ? { status: to.status, closedAt: to.status === "open" ? null : now(), lostReason: to.status === "lost" ? to.lostReason ?? null : null } : {}),
  }).where(eq(schema.deals.id, id)).returning();
  const what = to.status === "won" ? "выиграна" : to.status === "lost" ? `проиграна: ${to.lostReason}` : stageLabel(d.stage, d.business);
  await logActivity(d.contactId, "deal_stage", `Сделка «${d.title}»: ${what}`, { business: d.business, ref: `deal:${d.id}`, actor });
  return d;
}

// ------------------------------------------------------------------ orders (HomeStory)

export async function createOrder(p: Omit<typeof schema.orders.$inferInsert, "number" | "id"> & { actor?: string }) {
  const { actor, ...values } = p;
  for (let attempt = 0; attempt < 3; attempt++) {
    const [{ n }] = await db().select({ n: sql<number>`coalesce(max(${schema.orders.number}), 1000)::int` }).from(schema.orders);
    try {
      const [o] = await db().insert(schema.orders).values({ ...values, number: n + 1 }).returning();
      await logActivity(o.contactId, "order", `Заказ №${o.number} создан`, { business: "homestory", ref: `order:${o.id}`, actor });
      return o;
    } catch (e) {
      if (attempt === 2) throw e; // unique(number) race: retry
    }
  }
  throw new Error("unreachable");
}

export function orderMessage(o: Order, contact: Contact, stage: Order["stage"]) {
  const tpl = ORDER_STAGE_MESSAGE[stage];
  if (!tpl) return null;
  const when = stage === "measure" ? o.measureAt : stage === "pickup" ? o.pickupAt : stage === "delivery" ? o.deliveryAt : null;
  if (tpl.includes("{дата}") && !when) return null; // never send a literal {дата}: set the date first
  return fillTemplate(tpl, {
    имя: contact.name.split(" ")[0], номер: o.number, адрес: o.address,
    дата: when ? fmt(when, "d MMMM, HH:mm") : "", ссылка: "https://g.page/r/homestory-riga/review",
  });
}

/** Move an order; optionally message the client (stage template or custom text). */
export async function moveOrder(id: string, stage: Order["stage"], opts: { notify?: boolean; text?: string; actor?: string } = {}) {
  const [cur] = await db().select().from(schema.orders).where(eq(schema.orders.id, id));
  if (!cur) throw new NotFound("Заказ не найден");
  if (cur.stage === stage) return { order: cur, sent: null }; // double click: no second message
  const [o] = await db().update(schema.orders).set({
    stage, stageChangedAt: now(),
    ...(stage === "done" ? { completedAt: now() } : cur.stage === "done" ? { completedAt: null } : {}), // reopened order is not completed
  }).where(eq(schema.orders.id, id)).returning();
  await logActivity(o.contactId, "order_stage", `Заказ №${o.number}: ${ORDER_STAGE_LABEL[stage]}`, { business: "homestory", ref: `order:${o.id}`, actor: opts.actor });
  let sent: { ok: boolean; error?: string | null } | null = null;
  if (opts.notify) {
    const [contact] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, o.contactId));
    const text = opts.text?.trim() || orderMessage(o, contact, stage);
    const conv = text ? (await preferredConversation(contact.id, "homestory")) ?? (await ensureConversation(contact, "homestory", contact.phone ? "whatsapp" : "email")) : null;
    if (text && conv) {
      const r = await sendMessage(conv.id, text, { actor: opts.actor });
      sent = { ok: r.message.delivery !== "failed", error: r.message.error };
    } else sent = { ok: false, error: text ? "Нет канала связи с клиентом" : "Сначала укажите дату в заказе" };
  }
  return { order: o, sent };
}

// ------------------------------------------------------------------ tasks

export async function createTask(p: typeof schema.tasks.$inferInsert) {
  const [t] = await db().insert(schema.tasks).values(p).returning();
  if (t.contactId) await logActivity(t.contactId, "task", `Задача: ${t.title}`, { business: t.business, ref: `task:${t.id}` });
  return t;
}

export async function setTaskDone(id: string, done: boolean) {
  const [t] = await db().update(schema.tasks).set({ done, doneAt: done ? now() : null }).where(eq(schema.tasks.id, id)).returning();
  return t;
}

// ------------------------------------------------------------------ segments & campaigns

const CONSENT_KEY: Partial<Record<Channel, "email" | "whatsapp" | "sms" | "telegram">> = { email: "email", whatsapp: "whatsapp", sms: "sms", telegram: "telegram" };

/** Contacts of a business matching the segment. Marketing requires consent for the channel. */
export async function segmentContacts(business: Business, seg: Segment, channel?: Channel) {
  const c = schema.contacts;
  const conds = [sql`${c.businesses} @> ${JSON.stringify([business])}::jsonb`];
  if (seg.tags?.length) conds.push(sql`${c.tags} ?| string_to_array(${seg.tags.join("\u001f")}, ${"\u001f"})`);
  if (seg.inactiveDays) conds.push(or(isNull(c.lastVisitAt), lt(c.lastVisitAt, new Date(Date.now() - seg.inactiveDays * 86_400_000)))!);
  if (seg.minVisits) conds.push(gte(c.visits, seg.minVisits));
  if (seg.language) conds.push(eq(c.language, seg.language));
  if (seg.hasOrderKind) conds.push(sql`exists (select 1 from orders o where o.contact_id = ${c.id} and o.kind = ${seg.hasOrderKind})`);
  const key = channel ? CONSENT_KEY[channel] : undefined;
  if (key) conds.push(sql`${c.consent} ? ${key}`);
  return db().select().from(c).where(and(...conds)).limit(5000);
}

export async function sendCampaign(id: string, actor = "system") {
  // Atomic claim: only one runner moves draft/scheduled → sending.
  const [camp] = await db().update(schema.campaigns).set({ status: "sending" })
    .where(and(eq(schema.campaigns.id, id), inArray(schema.campaigns.status, ["draft", "scheduled"]))).returning();
  if (!camp) {
    const [cur] = await db().select().from(schema.campaigns).where(eq(schema.campaigns.id, id));
    if (!cur) throw new NotFound("Рассылка не найдена");
    return cur;
  }
  const people = await segmentContacts(camp.business, camp.segment, camp.channel);
  let delivered = 0;
  for (const p of people) {
    const conv = await ensureConversation(p, camp.business, camp.channel);
    if (!conv) continue;
    const key = `campaign:${camp.id}:${p.id}`;
    if (!(await claim(key))) continue; // already sent to this person (retry after a crash)
    const r = await sendMessage(conv.id, fillTemplate(camp.text, { имя: p.name.split(" ")[0] }), { actor });
    if (r.message.delivery !== "failed") delivered++;
    await logActivity(p.id, "campaign", `Рассылка «${camp.name}»`, { business: camp.business, ref: `campaign:${camp.id}`, actor });
  }
  const [done] = await db().update(schema.campaigns).set({
    status: delivered || !people.length ? "sent" : "failed", sentAt: now(),
    stats: { ...camp.stats, recipients: people.length, delivered },
  }).where(eq(schema.campaigns.id, id)).returning();
  return done;
}

// ------------------------------------------------------------------ search

export async function search(q: string, businesses: Business[]) {
  const term = `%${q.trim().replace(/[%_]/g, "")}%`;
  if (term.length < 4) return { contacts: [], deals: [], orders: [] };
  const c = schema.contacts;
  const digits = q.trim().replace(/^№/, "");
  const num = /^\d{1,7}$/.test(digits) ? Number(digits) : 0;
  const [contacts, deals, orders] = await Promise.all([
    db().select({ id: c.id, name: c.name, phone: c.phone, igUsername: c.igUsername, businesses: c.businesses }).from(c)
      .where(and(or(ilike(c.name, term), ilike(c.phone, term), ilike(c.email, term), ilike(c.igUsername, term)),
        sql`${c.businesses} ?| string_to_array(${businesses.join(",")}, ',')`)).limit(6),
    db().select({ id: schema.deals.id, title: schema.deals.title, business: schema.deals.business }).from(schema.deals)
      .where(and(ilike(schema.deals.title, term), inArray(schema.deals.business, businesses))).limit(5),
    businesses.includes("homestory") && num
      ? db().select({ id: schema.orders.id, number: schema.orders.number, address: schema.orders.address }).from(schema.orders).where(eq(schema.orders.number, num)).limit(3)
      : Promise.resolve([]),
  ]);
  return { contacts, deals, orders };
}
