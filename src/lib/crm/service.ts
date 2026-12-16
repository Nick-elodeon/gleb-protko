import { and, desc, eq, inArray, isNull, lt, or, sql, gte } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business, Contact, Conversation, Order, Segment } from "../db/schema";
import { sendOut, ChannelError, channelReady } from "./channels";
import { claim, unclaim } from "./claims";
import { ORDER_STAGES, ORDER_STAGE_LABEL, ORDER_STAGE_MESSAGE, ORDER_KIND_LABEL, fillTemplate } from "./constants";
import { stageColumns, stageLabelAsync } from "./pipelines";
import { fmt } from "../format";
import { emit } from "./events";
import { NotFound, UserError } from "./errors";
import { logActivity } from "./activity";
import { createAutoTask, completeByRefKey, newLeadTask, setTaskStatus } from "./tasks";
import { withTx, SYSTEM, type Actor, type DomainEvents } from "../mutate";
import { kickEngine } from "../engine/kick";
import { legacySilenced } from "../engine/flags";
import { foldWords, digitsOnly } from "./search";
import { getSetting } from "../settings";
import { revokeAllMarketing } from "../consent/service";
import { isStopMessage } from "../consent/purposes";
import { applyUnsubscribeIntent } from "../consent/unsubscribe";
import { routingSettings } from "./routing";
import { deliverMany } from "../notify";
import { addWorkingMinutes } from "./working-hours";
import { autoLead, notifyNewMessage, suggestLead } from "./leads";
import { routingAutoReply } from "./autoreply";
import { findByIdentities, pickMostRecent, recordIdentities, suggestDuplicatesFor, suggestPair, channelKey, type IdentityInput } from "./identity";

type Channel = Conversation["channel"];
const now = () => new Date();

export { NotFound, UserError, logActivity };

/** Conversations created by hand ("ручной диалог") have no provider thread: nothing can be sent through them. */
export const MANUAL_PREFIX = "manual:";
export const isManualConversation = (c: Pick<Conversation, "externalId">) => c.externalId.startsWith(MANUAL_PREFIX);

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

/** A human-readable problem with a typed phone number, or null when it is fine (or empty). */
export function phoneProblem(p?: string | null): string | null {
  if (!p || !p.trim()) return null;
  if (/[^\d\s+()\-.]/.test(p)) return "Телефон: допустимы только цифры, пробелы, «+», скобки и дефисы";
  const d = p.replace(/\D/g, "");
  if (d.length < 8) return "Телефон слишком короткий: для Латвии нужно 8 цифр или номер с кодом страны";
  if (d.length > 15) return "Телефон слишком длинный: не больше 15 цифр";
  return null;
}

/** Existing contacts that look like the same person (same phone, email or Instagram), for the "already in the base" warning. */
export async function findDuplicates(hint: ContactHint & { excludeId?: string }, limit = 3): Promise<Pick<Contact, "id" | "name" | "phone" | "email" | "igUsername" | "businesses">[]> {
  const c = schema.contacts;
  const phone = normalizePhone(hint.phone);
  const email = hint.email?.trim().toLowerCase() || null;
  const ig = hint.igUsername?.replace(/^@/, "").trim().toLowerCase() || null;
  const conds = [
    phone ? eq(c.phone, phone) : undefined, email ? eq(c.email, email) : undefined,
    ig ? sql`lower(${c.igUsername}) = ${ig}` : undefined, hint.igUserId ? eq(c.igUserId, hint.igUserId) : undefined,
  ].filter(Boolean);
  if (!conds.length) return [];
  const rows = await db().select({ id: c.id, name: c.name, phone: c.phone, email: c.email, igUsername: c.igUsername, businesses: c.businesses })
    .from(c).where(or(...conds)).limit(limit + 1);
  return rows.filter((r) => r.id !== hint.excludeId).slice(0, limit);
}

/**
 * Match through every known way to reach a person (0057 `contact_identities`: main and secondary phones/e-mails incl. Bitrix-imported,
 * Instagram, Telegram), else create. Several people found → the one with the latest activity wins and the pair is flagged
 * «возможный дубль» (`contact_duplicates`). Every identifier of the message is written down for next time.
 */
export async function findOrCreateContact(business: Business, source: Channel, hint: ContactHint): Promise<Contact> {
  const c = schema.contacts;
  const phone = normalizePhone(hint.phone);
  const email = hint.email?.trim().toLowerCase() || null;
  const ids: IdentityInput[] = [
    ...(hint.igUserId ? [{ kind: "ig_id" as const, value: hint.igUserId }] : []),
    ...(hint.telegramId ? [{ kind: "tg_id" as const, value: hint.telegramId }] : []),
    ...(phone ? [{ kind: "phone" as const, value: phone }] : []),
    ...(email ? [{ kind: "email" as const, value: email }] : []),
  ];
  // an Instagram login is not a key (people rename), but it is remembered and helps the duplicate check
  const remember: IdentityInput[] = [...ids, ...(hint.igUsername ? [{ kind: "ig_username" as const, value: hint.igUsername }] : [])]
    .map((i) => ({ ...i, channel: channelKey(source, i.kind), business, source: "inbound" as const }));
  if (ids.length) {
    // demo-tagged contacts are never reused for real data (findByIdentities skips them), otherwise `wipe-demo` would delete a real client's new records
    const hits = await findByIdentities(ids);
    if (hits.length) {
      const found = pickMostRecent(hits).contact;
      const patch: Partial<Contact> = {};
      if (!found.businesses.includes(business)) patch.businesses = [...found.businesses, business];
      if (!found.name && hint.name) patch.name = hint.name;
      if (!found.phone && phone) patch.phone = phone;
      if (!found.email && email) patch.email = email;
      if (!found.igUserId && hint.igUserId) patch.igUserId = hint.igUserId;
      if (!found.igUsername && hint.igUsername) patch.igUsername = hint.igUsername;
      if (!found.telegramId && hint.telegramId) patch.telegramId = hint.telegramId;
      // a number or address the client writes from now that the card does not list yet joins its lists (Bitrix-style «все телефоны»)
      if (phone && found.phone !== phone && !found.phones.some((p) => normalizePhone(p.value) === phone)) patch.phones = [...found.phones, { value: phone, type: "other" }];
      if (email && found.email !== email && !found.emails.some((e) => e.value.toLowerCase() === email)) patch.emails = [...found.emails, { value: email, type: "other" }];
      let result = found;
      if (Object.keys(patch).length) [result] = await db().update(c).set(patch).where(eq(c.id, found.id)).returning();
      try {
        await recordIdentities(db(), found.id, remember);
        for (const h of hits) if (h.contact.id !== found.id) await suggestPair(found.id, h.contact.id, { forceReason: { kind: "ambiguous", weight: 0 } });
      } catch (e) { console.error("[crm] identities", e); }
      return result;
    }
  }
  const [created] = await db().insert(c).values({
    name: hint.name ?? hint.igUsername ?? phone ?? email ?? "Новый клиент",
    phone, email, igUserId: hint.igUserId ?? null, igUsername: hint.igUsername ?? null,
    telegramId: hint.telegramId ?? null, telegramUsername: hint.telegramUsername ?? null,
    language: hint.language ?? "lv", businesses: [business], source,
  }).returning();
  await logActivity(created.id, "contact", "Новый контакт", { business, actor: "system" });
  try {
    await recordIdentities(db(), created.id, remember);
    await suggestDuplicatesFor(created.id);
  } catch (e) { console.error("[crm] identities", e); }
  return created;
}

// ------------------------------------------------------------------ inbox

const WINDOW_MS = 24 * 3600_000;

/**
 * Когда истекает время первого ответа: «Напомнить через N минут» бизнеса, считая только рабочие часы (ночью и в выходной таймер
 * стоит и начинается в момент открытия). Настройки — «Распределение» (`inbox_routing`).
 */
export async function slaDueFor(business: Business, at: Date): Promise<Date> {
  const cfg = await routingSettings(business);
  return addWorkingMinutes(at, cfg.reminderMin, cfg.hours);
}

/** Store an inbound message; idempotent by provider message id. */
export async function ingestInbound(p: {
  business: Business; channel: Channel; threadId: string; contact: ContactHint;
  text: string; externalMessageId?: string; at?: Date; attachments?: { url: string; mime: string; name?: string }[];
  /**
   * History, not a fresh request (the 30-day import of a newly connected mailbox, a newsletter of a known client): the letter is stored
   * in the dialog, but nothing reacts to it — no «ждёт ответа», no new-lead task, no `conversation.message_received` (no AI, no auto-reply).
   */
  quiet?: boolean;
  /** 0056: the known client of this thread (Messenger: a PSID is not a contact field) — reused instead of a lookup by hint. */
  contactId?: string;
}) {
  const at = p.at ?? now();
  const quiet = Boolean(p.quiet);
  if (p.externalMessageId) {
    const [dup] = await db().select({ id: schema.messages.id }).from(schema.messages).where(eq(schema.messages.externalId, p.externalMessageId));
    if (dup) return { duplicate: true as const };
  }
  // 0057 × 0056: the thread id of WhatsApp (wa_id) / Messenger (PSID) is an identity of the person — merge / duplicates see it
  const threadIds: IdentityInput[] = p.channel === "messenger" ? [{ kind: "messenger_psid", value: p.threadId }] : p.channel === "whatsapp" ? [{ kind: "wa_id", value: p.threadId }] : [];
  let known = p.contactId ? (await db().select().from(schema.contacts).where(eq(schema.contacts.id, p.contactId)))[0] : undefined;
  // a PSID is not a contact field: the person already known by it (also after a merge) is the client of this message
  if (!known && p.channel === "messenger") {
    const hits = await findByIdentities(threadIds).catch(() => []);
    if (hits.length) known = pickMostRecent(hits).contact;
  }
  const contact = known ?? await findOrCreateContact(p.business, p.channel, p.contact);
  if (threadIds.length) {
    await recordIdentities(db(), contact.id, threadIds.map((i) => ({ ...i, channel: channelKey(p.channel, i.kind), business: p.business, source: "inbound" as const })))
      .catch((e) => console.error("[crm] thread identity", e));
  }
  const cv = schema.conversations;
  const [existing] = await db().select({ id: cv.id, status: cv.status }).from(cv).where(and(eq(cv.channel, p.channel), eq(cv.externalId, p.threadId), eq(cv.business, p.business)));
  const preview = (p.text || (p.attachments?.length ? "Вложение" : "")).slice(0, 140);
  const slaDue = quiet ? null : await slaDueFor(p.business, at);
  const [conv] = await db().insert(cv).values({
    business: p.business, channel: p.channel, externalId: p.threadId, contactId: contact.id,
    status: "open", unread: quiet ? 0 : 1, lastMessageAt: at, lastPreview: preview,
    windowEndsAt: new Date(at.getTime() + WINDOW_MS), slaDueAt: slaDue,
  }).onConflictDoUpdate({
    target: [cv.channel, cv.externalId, cv.business],
    set: quiet
      // an older letter never moves the dialog back in time and never opens «ждёт ответа»
      ? { lastMessageAt: sql`greatest(${cv.lastMessageAt}, ${at.toISOString()}::timestamptz)`, lastPreview: sql`case when ${cv.lastMessageAt} is null or ${cv.lastMessageAt} <= ${at.toISOString()}::timestamptz then ${preview} else ${cv.lastPreview} end` }
      : {
        status: "open", unread: sql`${cv.unread} + 1`, lastMessageAt: at, lastPreview: preview,
        windowEndsAt: new Date(at.getTime() + WINDOW_MS),
        slaDueAt: sql`coalesce(${cv.slaDueAt}, ${slaDue!.toISOString()}::timestamptz)`,
      },
  }).returning();
  // The message and `conversation.message_received` commit together (wave 2A: consumers crm.new_lead, hs.lead_reply).
  const msg = await withTx(async (tx) => {
    const [m] = await tx.insert(schema.messages).values({
      conversationId: conv.id, direction: "in", text: p.text, attachments: p.attachments ?? [],
      externalId: p.externalMessageId ?? null, createdAt: at, delivery: "delivered",
    }).onConflictDoNothing().returning();
    if (m && !quiet) {
      await emit(tx, "conversation.message_received", {
        // `first`: the message opened a new dialog
        data: { conversationId: conv.id, channel: p.channel, lang: contact.language, first: !existing },
        entity: { type: "conversation", id: conv.id }, business: p.business, actor: { kind: "integration" }, dedupeKey: `message_received:${m.id}`,
      });
    }
    // «STOP» withdraws every marketing consent (journal + cache, audit); service messages (booking, reminders) keep working.
    if (m && p.text && isStopMessage(p.text)) await revokeAllMarketing(tx, contact.id, { source: "chat", evidence: { channel: p.channel, messageId: m.id }, actor: { kind: "integration" } });
    return m;
  });
  if (quiet) return { duplicate: false as const, conversation: conv, message: msg, contact };
  await db().update(schema.contacts).set({ lastActivityAt: at }).where(eq(schema.contacts.id, contact.id));
  // S14: «не пишите мне» / «отпишите» / «nerakstiet vairs» in any wording (rules RU/LV/EN, no model): automatic messages to this client stop.
  if (msg && p.text) await applyUnsubscribeIntent({ contactId: contact.id, business: p.business, channel: p.channel, text: p.text, messageId: msg.id }).catch((e) => console.error("[unsubscribe]", e));
  // Rule «новая заявка»: first message of a new dialog gets a call-back task (rules are tuned in Settings). Engine: crm.new_lead.
  if (!existing && !(await legacySilenced("new_lead"))) await newLeadTask({ conversationId: conv.id, contactId: contact.id, contactName: contact.name, business: p.business, at }).catch((e) => console.error("[rules] new_lead", e));
  if (msg) {
    // 16.12: первая переписка человека без открытой сделки — сразу заявка «Новая» (ждёт «Принять»), предложение правилами сразу,
    // ИИ уточнит его в разборе входящего. Новый диалог или снова открытый (был закрыт).
    let lead: { dealId: string } | null = null;
    if (!existing || existing.status === "closed") {
      lead = await autoLead({ business: p.business, contact, conversationId: conv.id, channel: p.channel, at }).catch((e) => { console.error("[leads] auto", e); return null; });
      if (lead) await suggestLead(conv.id, null, at).catch((e) => console.error("[leads] suggest", e));
    }
    // уведомление для пуша: новая заявка → `lead`, иначе → `new_message` (+ событие inbox.new_message)
    // … and it goes to the phones now (web push; never Telegram — `PUSH_ONLY_KINDS`; quiet hours / mode of each person respected)
    const ids = await notifyNewMessage({ conversation: conv, contactName: contact.name, preview, messageId: msg.id, lead: Boolean(lead) }).catch((e) => { console.error("[leads] new_message", e); return [] as string[]; });
    if (ids.length) await deliverMany(ids);
    // Ночь / выходной: один автоответ за закрытый период (шаблон бизнеса, обычный путь отправки).
    await routingAutoReply(conv.id, at).catch((e) => console.error("[autoreply]", (e as Error).message));
  }
  await kickEngine();
  return { duplicate: false as const, conversation: conv, message: msg, contact };
}

export async function getConversation(id: string) {
  const [conv] = await db().select().from(schema.conversations).where(eq(schema.conversations.id, id));
  if (!conv) throw new NotFound("Диалог не найден");
  const [contact] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, conv.contactId));
  if (!contact) throw new NotFound("Клиент этого диалога удалён");
  return { conv, contact };
}

/**
 * Send a reply (or save an internal note). The message is stored even if delivery fails.
 *  - `manual: true` — the person sent the text themselves (WhatsApp app, phone): stored as «отправлено вручную»;
 *  - a person's reply through a channel that is not connected is refused with a clear text (nothing is stored);
 *  - a failed delivery never clears «ждёт ответа» (the client got nothing).
 */
export async function sendMessage(conversationId: string, text: string, opts: { authorId?: string | null; note?: boolean; actor?: string; manual?: boolean } = {}) {
  const { conv, contact } = await getConversation(conversationId);
  const body = text.trim();
  if (!body) throw new ChannelError("Пустое сообщение");
  const human = Boolean(opts.authorId);
  const manualDialog = isManualConversation(conv);
  if (!opts.note && !opts.manual) {
    if (manualDialog) throw new UserError("Это ручной диалог: отправьте текст сами (WhatsApp, звонок) и нажмите «Отметить отправленным».", 409, { manualRequired: true });
    if (human && !(await channelReady(conv.business, conv.channel))) {
      throw new UserError("Канал не подключён: отправьте текст сами (кнопки «WhatsApp» или «Копировать») и нажмите «Отметить отправленным».", 409, { manualRequired: true });
    }
  }
  const [msg] = await db().insert(schema.messages).values({
    conversationId, direction: opts.note ? "note" : "out", text: body, authorId: opts.authorId ?? null,
    delivery: opts.note ? "sent" : opts.manual ? "manual_sent" : "queued",
  }).returning();
  if (opts.note) return { message: msg };

  let delivery = "sent", error: string | null = null, externalId: string | null = null;
  if (opts.manual) delivery = "manual_sent";
  else {
    try {
      if (conv.windowEndsAt && conv.windowEndsAt < now() && (conv.channel === "whatsapp" || conv.channel === "instagram")) {
        throw new ChannelError("Окно 24 часа закрыто: нужен утверждённый шаблон WhatsApp или ответ клиента", false, true);
      }
      externalId = (await sendOut(conv, contact, body)) || null;
    } catch (e) {
      delivery = "failed";
      error = (e as Error).message;
    }
  }
  const [saved] = await db().update(schema.messages).set({ delivery, error, externalId }).where(eq(schema.messages.id, msg.id)).returning();
  // Only a delivered human reply clears "unanswered"; automated and campaign sends leave inbox state alone.
  const answered = human && delivery !== "failed";
  await db().update(schema.conversations).set({
    lastMessageAt: now(), lastPreview: `${human ? "Вы" : "Авто"}: ${body.slice(0, 120)}`,
    ...(answered ? { unread: 0, slaDueAt: null } : {}),
  }).where(eq(schema.conversations.id, conversationId));
  if (answered) await completeByRefKey(`rule:new_lead:${conversationId}`);
  return { message: saved };
}

/** Retry a failed outgoing message through its channel. */
export async function retryMessage(messageId: string, actor?: string) {
  const [m] = await db().select().from(schema.messages).where(eq(schema.messages.id, messageId));
  if (!m) throw new NotFound("Сообщение не найдено");
  if (m.direction !== "out" || m.delivery !== "failed") throw new UserError("Повторить можно только сообщение со статусом «не доставлено».", 409);
  const { conv, contact } = await getConversation(m.conversationId);
  if (isManualConversation(conv) || !(await channelReady(conv.business, conv.channel))) {
    throw new UserError("Канал не подключён: отправьте текст сами и нажмите «Отправлено вручную».", 409, { manualRequired: true });
  }
  let delivery = "sent", error: string | null = null, externalId: string | null = null;
  try { externalId = (await sendOut(conv, contact, m.text)) || null; } catch (e) { delivery = "failed"; error = (e as Error).message; }
  const [saved] = await db().update(schema.messages).set({ delivery, error, externalId }).where(eq(schema.messages.id, m.id)).returning();
  if (delivery !== "failed") {
    await db().update(schema.conversations).set({ unread: 0, slaDueAt: null }).where(eq(schema.conversations.id, conv.id));
    await logActivity(contact.id, "message", "Повторная отправка: доставлено", { business: conv.business, ref: `conv:${conv.id}`, actor });
  }
  return { message: saved };
}

/** The person sent a failed message by hand: keep the text, mark it «отправлено вручную», and clear «ждёт ответа». */
export async function markMessageSentManually(messageId: string, actor?: string) {
  const [m] = await db().select().from(schema.messages).where(eq(schema.messages.id, messageId));
  if (!m) throw new NotFound("Сообщение не найдено");
  if (m.direction !== "out") throw new UserError("Отметить отправленным можно только исходящее сообщение.", 409);
  const [saved] = await db().update(schema.messages).set({ delivery: "manual_sent", error: null }).where(eq(schema.messages.id, m.id)).returning();
  const { conv, contact } = await getConversation(m.conversationId);
  await db().update(schema.conversations).set({ unread: 0, slaDueAt: null }).where(eq(schema.conversations.id, conv.id));
  await logActivity(contact.id, "message", "Сообщение отправлено вручную", { business: conv.business, ref: `conv:${conv.id}`, actor });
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
  // Manual phone/web records and hand-made dialogs are journal entries, not a reachable channel: never pick them for outgoing messages.
  return rows.filter((r) => r.channel !== "phone" && r.channel !== "web" && !isManualConversation(r)).sort((a, b) => rank(a.channel) - rank(b.channel))[0] ?? null;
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

async function requireContact(contactId: string) {
  const [c] = await db().select({ id: schema.contacts.id }).from(schema.contacts).where(eq(schema.contacts.id, contactId));
  if (!c) throw new UserError("Клиент не найден: возможно, его уже удалили.", 422);
}

export async function createDeal(p: { business: Business; contactId: string; title: string; stage: string; value?: number; source?: Channel | null; ownerId?: string | null; actor?: string }) {
  await requireContact(p.contactId);
  const [d] = await db().insert(schema.deals).values({
    business: p.business, contactId: p.contactId, title: p.title, stage: p.stage, value: String(p.value ?? 0),
    source: p.source ?? null, ownerId: p.ownerId ?? null, ...(await stageColumns(p.business, p.stage)),
  }).returning();
  await db().insert(schema.dealStageHistory).values({ dealId: d.id, fromStage: null, toStage: d.stage, at: d.createdAt, actor: p.actor ?? "system" });
  await logActivity(p.contactId, "deal", `Сделка «${d.title}»: ${await stageLabelAsync(d.stage, d.business)}`, { business: p.business, ref: `deal:${d.id}`, actor: p.actor });
  return d;
}

/** `note` — пояснение в истории клиента («по заказу №1051»), когда сделку двигает не человек, а связанный заказ. */
export async function moveDeal(id: string, to: { stage?: string; status?: "open" | "won" | "lost"; lostReason?: string }, actor = "system", note?: string) {
  const [cur] = await db().select().from(schema.deals).where(eq(schema.deals.id, id));
  if (!cur) throw new NotFound("Сделка не найдена");
  if (to.status === "lost" && !to.lostReason?.trim()) throw new UserError("Укажите причину проигрыша");
  const d = await withTx(async (tx) => {
    const [row] = await tx.update(schema.deals).set({
      ...(to.stage ? { stage: to.stage, stageChangedAt: now(), ...(await stageColumns(cur.business, to.stage, tx)) } : {}),
      ...(to.status ? { status: to.status, closedAt: to.status === "open" ? null : now(), lostReason: to.status === "lost" ? to.lostReason ?? null : null } : {}),
    }).where(eq(schema.deals.id, id)).returning();
    const from = to.status && to.status !== cur.status ? cur.status : cur.stage;
    const target = to.status && to.status !== cur.status ? to.status : row.stage;
    if (to.stage && to.stage !== cur.stage) await tx.insert(schema.dealStageHistory).values({ dealId: row.id, fromStage: cur.stage, toStage: row.stage, at: row.stageChangedAt, actor });
    if (from !== target) {
      await emit(tx, "deal.stage_changed", { data: { from, to: target }, entity: { type: "deal", id: row.id }, business: row.business, actor: SYSTEM });
    }
    return row;
  });
  const what = to.status === "won" ? "выиграна" : to.status === "lost" ? `проиграна: ${to.lostReason}` : await stageLabelAsync(d.stage, d.business);
  await logActivity(d.contactId, "deal_stage", `Сделка «${d.title}»: ${what}${note ? ` (${note})` : ""}`, { business: d.business, ref: `deal:${d.id}`, actor });
  await kickEngine();
  return d;
}

/** Edit title / amount / expected date of a deal (404 for an unknown deal, never a silent 200). */
export async function updateDeal(id: string, p: { title?: string; value?: number; expectedAt?: Date | null; ownerId?: string | null }, actor = "system") {
  const [cur] = await db().select().from(schema.deals).where(eq(schema.deals.id, id));
  if (!cur) throw new NotFound("Сделка не найдена");
  let ownerName: string | null = null;
  if (p.ownerId) {
    const [u] = await db().select({ name: schema.users.name, active: schema.users.active }).from(schema.users).where(eq(schema.users.id, p.ownerId));
    if (!u || !u.active) throw new UserError("Этот сотрудник не найден или деактивирован: выберите другого ответственного.", 422);
    ownerName = u.name;
  }
  const [d] = await db().update(schema.deals).set({
    ...(p.title ? { title: p.title } : {}), ...(p.value !== undefined ? { value: String(p.value) } : {}), ...(p.expectedAt !== undefined ? { expectedAt: p.expectedAt } : {}),
    ...(p.ownerId !== undefined ? { ownerId: p.ownerId } : {}),
  }).where(eq(schema.deals.id, id)).returning();
  if (p.ownerId !== undefined && cur.ownerId !== p.ownerId) await logActivity(d.contactId, "deal", `Сделка «${d.title}»: ответственный — ${ownerName ?? "не назначен"}`, { business: d.business, ref: `deal:${d.id}`, actor });
  if (p.value !== undefined && Number(cur.value) !== p.value) await logActivity(d.contactId, "deal", `Сделка «${d.title}»: сумма ${p.value} €`, { business: d.business, ref: `deal:${d.id}`, actor });
  return d;
}

// ------------------------------------------------------------------ orders (HomeStory)

export async function createOrder(p: Omit<typeof schema.orders.$inferInsert, "number" | "id"> & { actor?: string }) {
  const { actor, ...values } = p;
  await requireContact(values.contactId);
  for (let attempt = 0; attempt < 3; attempt++) {
    const [{ n }] = await db().select({ n: sql<number>`coalesce(max(${schema.orders.number}), 1000)::int` }).from(schema.orders);
    try {
      const [o] = await db().insert(schema.orders).values({ ...values, number: n + 1 }).returning();
      await logActivity(o.contactId, "order", `Заказ №${o.number} создан`, { business: "homestory", ref: `order:${o.id}`, actor });
      if (o.dealId) await (await import("../orders/deal-sync")).syncDealWithOrder(o.id, actor);
      return o;
    } catch (e) {
      if (attempt === 2) throw e; // unique(number) race: retry
    }
  }
  throw new Error("unreachable");
}

/**
 * Default client text for an order stage (null when the stage has no template or a required date is missing).
 * `reviewUrl` is settings `homestory.reviewUrl`; while it is empty the «done» message goes without the review sentence
 * (no invented links).
 */
export function orderMessage(o: Order, contact: Contact, stage: Order["stage"], reviewUrl = "") {
  const tpl = ORDER_STAGE_MESSAGE[stage];
  if (!tpl) return null;
  const when = stage === "measure" ? o.measureAt : stage === "pickup" ? o.pickupAt : stage === "delivery" ? o.deliveryAt : null;
  if (tpl.includes("{дата}") && !when) return null; // never send a literal {дата}: set the date first
  const link = reviewUrl.trim();
  const text = tpl.includes("{ссылка}") && !link ? tpl.replace(/\s*Будем рады отзыву:?\s*\{ссылка\}/, "") : tpl;
  return fillTemplate(text, {
    имя: contact.name.split(" ")[0], номер: o.number, адрес: o.address,
    дата: when ? fmt(when, "d MMMM, HH:mm") : "", ссылка: link,
  });
}

/**
 * Move an order; optionally message the client (stage template or custom text).
 * Without a connected channel nothing is sent and no failed message is created: the text goes to «К отправке» as a draft task
 * (`sent.manual = true`, `sent.text`, `sent.taskId`), so the person can copy it or open WhatsApp.
 * Emits `order_stage` for the auto-task rules.
 */
export async function moveOrder(id: string, stage: Order["stage"], opts: { notify?: boolean; text?: string; actor?: string } = {}) {
  const [cur] = await db().select().from(schema.orders).where(eq(schema.orders.id, id));
  if (!cur) throw new NotFound("Заказ не найден");
  if (cur.stage === stage) return { order: cur, sent: null as OrderSend | null }; // double click: no second message
  const def = ORDER_STAGES.find((s) => s.key === stage);
  if (def && !def.kinds.includes(cur.kind)) {
    throw new UserError(`Этап «${def.label}» не подходит для заказа вида «${ORDER_KIND_LABEL[cur.kind].toLowerCase()}». Выберите другой этап.`, 422);
  }
  const o = await withTx(async (tx) => {
    const [row] = await tx.update(schema.orders).set({
      stage, stageChangedAt: now(),
      ...(stage === "done" ? { completedAt: now() } : cur.stage === "done" ? { completedAt: null } : {}), // reopened order is not completed
    }).where(eq(schema.orders.id, id)).returning();
    await emit(tx, "order.stage_changed", { data: { from: cur.stage, to: stage }, entity: { type: "order", id: row.id }, business: "homestory", actor: SYSTEM });
    return row;
  });
  await logActivity(o.contactId, "order_stage", `Заказ №${o.number}: ${ORDER_STAGE_LABEL[stage]}`, { business: "homestory", ref: `order:${o.id}`, actor: opts.actor });
  let sent: OrderSend | null = null;
  if (opts.notify) {
    const [contact] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, o.contactId));
    const text = opts.text?.trim() || (contact ? orderMessage(o, contact, stage, await getSetting("homestory.reviewUrl")) : null);
    if (!contact || !text) sent = { ok: false, error: text ? "Клиент не найден" : "Сначала укажите дату в заказе" };
    else {
      const real = await preferredConversation(contact.id, "homestory");
      const channel: Channel = real?.channel ?? (contact.phone ? "whatsapp" : "email");
      if (!(await channelReady("homestory", channel))) {
        const task = await createAutoTask({
          refKey: `order:${o.id}:${stage}:msg`, title: `Написать ${contact.name}: заказ №${o.number} — ${ORDER_STAGE_LABEL[stage]}`,
          dueAt: now(), business: "homestory", contactId: contact.id, orderId: o.id, draft: text, channel,
        });
        sent = { ok: false, manual: true, text, taskId: task?.id ?? null, error: `${channel === "email" ? "Почта" : "WhatsApp"} не подключён: текст сохранён в «К отправке», отправьте его вручную` };
      } else {
        const conv = real ?? (await ensureConversation(contact, "homestory", channel));
        if (!conv) sent = { ok: false, error: "У клиента нет телефона или почты для отправки" };
        else {
          const r = await sendMessage(conv.id, text, { actor: opts.actor });
          sent = { ok: r.message.delivery !== "failed", error: r.message.error };
        }
      }
    }
  }
  await emit("order_stage", { orderId: o.id, contactId: o.contactId, from: cur.stage, to: stage, actor: opts.actor });
  await kickEngine();
  await (await import("../orders/deal-sync")).syncDealWithOrder(o.id, opts.actor); // сделка следует за заказом
  return { order: o, sent };
}
export type OrderSend = { ok: boolean; error?: string | null; manual?: boolean; text?: string; taskId?: string | null };

// ------------------------------------------------------------------ tasks

export async function createTask(p: typeof schema.tasks.$inferInsert) {
  if (p.contactId) await requireContact(p.contactId);
  const [t] = await db().insert(schema.tasks).values({ ...p, kind: p.kind ?? (p.draft ? "outbox" : "normal") }).returning();
  if (t.contactId) await logActivity(t.contactId, "task", `${t.draft ? "К отправке" : "Задача"}: ${t.title}`, { business: t.business, ref: `task:${t.id}` });
  return t;
}

/** Legacy boolean toggle: done ↔ todo, through setTaskStatus(). */
export async function setTaskDone(id: string, done: boolean, actor: Actor = SYSTEM) {
  const t = await withTx((tx) => setTaskStatus(tx, id, done ? "done" : "todo", actor));
  if (!t) throw new NotFound("Задача не найдена: возможно, её уже удалили.");
  return t;
}

// ------------------------------------------------------------------ segments & campaigns

const CONSENT_KEY: Partial<Record<Channel, "email" | "whatsapp" | "sms" | "telegram">> = { email: "email", whatsapp: "whatsapp", sms: "sms", telegram: "telegram" };

/** Contacts of a business matching the segment. Marketing requires consent for the channel. */
export async function segmentContacts(business: Business, seg: Segment, channel?: Channel, limit = 5000) {
  const c = schema.contacts;
  const conds = [sql`${c.businesses} @> ${JSON.stringify([business])}::jsonb`];
  if (seg.tags?.length) conds.push(sql`${c.tags} ?| string_to_array(${seg.tags.join("\u001f")}, ${"\u001f"})`);
  if (seg.inactiveDays) conds.push(or(isNull(c.lastVisitAt), lt(c.lastVisitAt, new Date(Date.now() - seg.inactiveDays * 86_400_000)))!);
  if (seg.minVisits) conds.push(gte(c.visits, seg.minVisits));
  if (seg.language) conds.push(eq(c.language, seg.language));
  if (seg.hasOrderKind) conds.push(sql`exists (select 1 from orders o where o.contact_id = ${c.id} and o.kind = ${seg.hasOrderKind})`);
  const key = channel ? CONSENT_KEY[channel] : undefined;
  if (key) conds.push(sql`${c.consent} ? ${key}`);
  return db().select().from(c).where(and(...conds)).orderBy(c.name).limit(limit);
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
  // No connected channel: nothing is sent, no failed dialogs are created, the mailing is prepared for manual sending.
  if (!(await channelReady(camp.business, camp.channel))) {
    const [prep] = await db().update(schema.campaigns).set({ status: "prepared", stats: { ...camp.stats, recipients: people.length, delivered: 0 } }).where(eq(schema.campaigns.id, id)).returning();
    return prep;
  }
  let delivered = 0, firstError: string | null = null;
  for (const p of people) {
    const conv = await ensureConversation(p, camp.business, camp.channel);
    if (!conv) continue;
    const key = `campaign:${camp.id}:${p.id}`;
    if (!(await claim(key))) continue; // already sent to this person (retry after a crash)
    const r = await sendMessage(conv.id, fillTemplate(camp.text, { имя: p.name.split(" ")[0] }), { actor });
    if (r.message.delivery === "failed") { await unclaim(key); firstError ??= r.message.error ?? "ошибка доставки"; continue; } // can be retried later
    delivered++;
    await logActivity(p.id, "campaign", `Рассылка «${camp.name}»`, { business: camp.business, ref: `campaign:${camp.id}`, actor });
  }
  const failed = !delivered && people.length > 0;
  const [done] = await db().update(schema.campaigns).set({
    status: failed ? "failed" : "sent", sentAt: now(),
    stats: { ...camp.stats, recipients: people.length, delivered, ...(failed && firstError ? { error: firstError } : {}) } as typeof camp.stats,
  }).where(eq(schema.campaigns.id, id)).returning();
  return done;
}

// ------------------------------------------------------------------ search

export type SearchResult = Awaited<ReturnType<typeof search>>;

/** Global search (⌘K). Diacritics and case are ignored («Berz» finds «Bērziņa»); `%` and `_` are plain characters. */
export async function search(q: string, businesses: Business[]) {
  const text = q.trim();
  const empty = { contacts: [], deals: [], orders: [], tasks: [], bookings: [] };
  if (text.length < 2) return empty;
  const c = schema.contacts;
  const digits = text.replace(/^№/, "");
  const num = /^\d{1,7}$/.test(digits) ? Number(digits) : 0;
  const bizList = sql.join(businesses.map((b) => sql`${b}`), sql`, `);
  const [contacts, deals, orders, tasks, bookings] = await Promise.all([
    db().select({ id: c.id, name: c.name, phone: c.phone, igUsername: c.igUsername, businesses: c.businesses }).from(c)
      .where(and(foldWords([c.name, c.email, c.igUsername, c.phone], text, (w) => {
        const d = /^[\d+()-]+$/.test(w) ? digitsOnly(w) : "";
        return d.length >= 3 ? sql`regexp_replace(coalesce(${c.phone}, ''), '\D', '', 'g') like ${`%${d}%`}` : undefined;
      }),
        sql`${c.businesses} ?| string_to_array(${businesses.join(",")}, ',')`)).orderBy(desc(c.lastActivityAt)).limit(6),
    db().select({ id: schema.deals.id, title: schema.deals.title, business: schema.deals.business }).from(schema.deals)
      .where(and(foldWords([schema.deals.title], text), inArray(schema.deals.business, businesses))).limit(5),
    businesses.includes("homestory") && num
      ? db().select({ id: schema.orders.id, number: schema.orders.number, address: schema.orders.address }).from(schema.orders).where(eq(schema.orders.number, num)).limit(3)
      : Promise.resolve([]),
    db().select({ id: schema.tasks.id, title: schema.tasks.title, dueAt: schema.tasks.dueAt, done: schema.tasks.done, business: schema.tasks.business, draft: schema.tasks.draft }).from(schema.tasks)
      .where(and(foldWords([schema.tasks.title, schema.tasks.draft], text), sql`(${schema.tasks.business} is null or ${schema.tasks.business} in (${bizList}))`))
      .orderBy(schema.tasks.done, sql`${schema.tasks.dueAt} asc nulls last`).limit(4),
    businesses.includes("polar")
      ? db().select({ id: schema.bookings.id, startsAt: schema.bookings.startsAt, serviceTitle: schema.bookings.serviceTitle, name: c.name }).from(schema.bookings)
        .leftJoin(c, eq(c.id, schema.bookings.contactId))
        .where(foldWords([schema.bookings.serviceTitle, c.name], text)).orderBy(desc(schema.bookings.startsAt)).limit(4)
      : Promise.resolve([]),
  ]);
  return { contacts, deals, orders, tasks, bookings };
}
