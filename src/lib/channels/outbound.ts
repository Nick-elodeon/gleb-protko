/**
 * Outgoing through the channels (16.12): text of WhatsApp (any provider) and Facebook Messenger for `sendOut`, files from the composer
 * (photos, PDF, documents, voice) to WhatsApp, Instagram, Messenger, Telegram and e-mail, and WhatsApp templates when the 24-hour
 * window is closed. Only a person's action calls these (the composer); nothing here writes to a client by itself.
 */
import { and, eq, lt } from "drizzle-orm";
import { db, schema } from "../db";
import { env } from "../env";
import type { Business, Contact, Conversation, MessageAttachment } from "../db/schema";
import { ChannelError } from "../crm/channels";
import { UserError, NotFound } from "../crm/errors";
import { accountFor, accountToken } from "./accounts";
import { waConnFor, waSendMedia, waSendTemplate, waSendText, templateText, templateVars } from "./whatsapp";
import { callJson, ProviderError } from "./http";
import { storeDialogFile, mediaPreview, type StoredFile } from "./media";

const graph = () => `https://graph.facebook.com/${env().META_GRAPH_VERSION}`;
const DAY = 24 * 3600_000;

const asChannelError = (e: unknown) => (e instanceof ProviderError ? new ChannelError(e.message, false, e.windowClosed) : e);

// ------------------------------------------------------------------ WhatsApp text (sendOut)

export async function whatsappSendText(business: Business, to: string, text: string): Promise<string> {
  const c = await waConnFor(business);
  if (!c) throw new ChannelError("WhatsApp не подключён", true);
  try { return await waSendText(c, to, text); } catch (e) { throw asChannelError(e); }
}

// ------------------------------------------------------------------ Messenger

type MsgrConv = Pick<Conversation, "business" | "externalId"> & { windowEndsAt?: Date | null };

/**
 * How a Messenger reply may go: inside 24 h after the client's last message — a normal reply; up to 7 days — only with the
 * HUMAN_AGENT tag, and only if the page has that permission (`meta.humanAgent`); later — refused.
 */
export function messengerMode(windowEndsAt: Date | null | undefined, humanAgent: boolean, now = Date.now()): { messaging_type: "RESPONSE" } | { messaging_type: "MESSAGE_TAG"; tag: "HUMAN_AGENT" } | null {
  if (!windowEndsAt || windowEndsAt.getTime() > now) return { messaging_type: "RESPONSE" };
  if (humanAgent && windowEndsAt.getTime() + 6 * DAY > now) return { messaging_type: "MESSAGE_TAG", tag: "HUMAN_AGENT" };
  return null;
}

async function messengerAccount(business: Business) {
  const a = await accountFor(business, "messenger");
  const token = a ? await accountToken(a) : null;
  if (!a || !token) throw new ChannelError("Messenger не подключён", true);
  return { a, token };
}

export async function messengerSendText(conv: MsgrConv, text: string): Promise<string> {
  const { a, token } = await messengerAccount(conv.business);
  const mode = messengerMode(conv.windowEndsAt, Boolean(a.meta?.humanAgent));
  if (!mode) throw new ChannelError("Прошло больше 7 дней с последнего сообщения клиента: Messenger не даёт ответить. Напишите клиенту другим способом.", false, true);
  try {
    const d = await callJson<{ message_id?: string }>(`${graph()}/me/messages`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, secrets: [token],
      body: JSON.stringify({ recipient: { id: conv.externalId }, ...mode, message: { text } }),
    });
    return d.message_id ?? "";
  } catch (e) { throw asChannelError(e); }
}

/** Instagram Direct through a Page connected with «Войти через Meta» (page token, Messenger platform). Null — no such account. */
export async function instagramSendViaPage(business: Business, recipient: string, message: Record<string, unknown>): Promise<string | null> {
  const a = await accountFor(business, "instagram");
  if (!a?.connectionId) return null;
  const token = await accountToken(a);
  if (!token) return null;
  try {
    const d = await callJson<{ message_id?: string }>(`${graph()}/me/messages`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, secrets: [token],
      body: JSON.stringify({ recipient: { id: recipient }, message }),
    });
    return d.message_id ?? "";
  } catch (e) { throw asChannelError(e); }
}

/** Is sending possible on a channel (accounts in the table first, env as before). */
export async function channelAccountReady(business: Business, channel: "whatsapp" | "messenger" | "instagram"): Promise<boolean> {
  const a = await accountFor(business, channel);
  if (!a) return false;
  if (a.credentialId || a.connectionId) return true;
  // an env account sends with the env token (the old setup): ready only when that token is set
  return Boolean(await accountToken(a).catch(() => null));
}

// ------------------------------------------------------------------ files from the composer

export type OutFile = { buf: Buffer; name: string; mime?: string | null };
const MAX_FILES = 10;

/** Send one file through the channel; returns the provider message id. */
async function sendFileVia(conv: Conversation, contact: Contact, f: StoredFile & { buf: Buffer; storageKey: string }, caption: string | undefined): Promise<string> {
  switch (conv.channel) {
    case "whatsapp": {
      const c = await waConnFor(conv.business);
      if (!c) throw new ChannelError("WhatsApp не подключён", true);
      try { return await waSendMedia(c, conv.externalId, { buf: f.buf, mime: f.mime, name: f.name, caption }); } catch (e) { throw asChannelError(e); }
    }
    case "messenger": {
      const { a, token } = await messengerAccount(conv.business);
      const mode = messengerMode(conv.windowEndsAt, Boolean(a.meta?.humanAgent));
      if (!mode) throw new ChannelError("Прошло больше 7 дней с последнего сообщения клиента: Messenger не даёт ответить.", false, true);
      const type = f.kind === "image" ? "image" : f.kind === "audio" ? "audio" : f.kind === "video" ? "video" : "file";
      const form = new FormData();
      form.append("recipient", JSON.stringify({ id: conv.externalId }));
      form.append("messaging_type", mode.messaging_type);
      if ("tag" in mode) form.append("tag", mode.tag);
      form.append("message", JSON.stringify({ attachment: { type, payload: { is_reusable: false } } }));
      form.append("filedata", new Blob([new Uint8Array(f.buf)], { type: f.mime }), f.name);
      try {
        const d = await callJson<{ message_id?: string }>(`${graph()}/me/messages`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form, secrets: [token], timeoutMs: 60_000 });
        if (caption) await messengerSendText(conv, caption);
        return d.message_id ?? "";
      } catch (e) { throw asChannelError(e); }
    }
    case "instagram": {
      // Instagram takes files only by a link: a short presigned link of the private storage (5 minutes)
      if (env().STORAGE_DRIVER !== "s3") throw new ChannelError("Instagram принимает файлы только по ссылке: нужно облачное хранилище (S3). Отправьте файл из приложения Instagram.");
      const { signedGetUrl } = await import("../storage");
      const url = await signedGetUrl(f.storageKey, { seconds: 300, contentType: f.mime });
      const type = f.kind === "image" ? "image" : f.kind === "audio" ? "audio" : f.kind === "video" ? "video" : "file";
      const message = { attachment: { type, payload: { url } } };
      const viaPage = await instagramSendViaPage(conv.business, conv.externalId, message);
      if (viaPage !== null) { if (caption) await instagramSendViaPage(conv.business, conv.externalId, { text: caption }); return viaPage; }
      const B = conv.business === "polar" ? "POLAR" : "HOMESTORY";
      const token = env()[`IG_INBOX_TOKEN_${B}`];
      if (!token) throw new ChannelError("Instagram Direct не подключён", true);
      const igId = env()[`IG_INBOX_ID_${B}`] ?? "me";
      try {
        const d = await callJson<{ message_id?: string }>(`https://graph.instagram.com/${env().META_GRAPH_VERSION}/${igId}/messages`, {
          method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, secrets: [token],
          body: JSON.stringify({ recipient: { id: conv.externalId }, message }),
        });
        if (caption) await callJson(`https://graph.instagram.com/${env().META_GRAPH_VERSION}/${igId}/messages`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, secrets: [token], body: JSON.stringify({ recipient: { id: conv.externalId }, message: { text: caption } }) });
        return d.message_id ?? "";
      } catch (e) { throw asChannelError(e); }
    }
    case "telegram": {
      const token = env()[conv.business === "polar" ? "TG_CLIENT_BOT_POLAR" : "TG_CLIENT_BOT_HOMESTORY"];
      if (!token) throw new ChannelError("Telegram-бот для клиентов не подключён", true);
      const [method, field] = f.kind === "image" && f.mime !== "image/gif" ? ["sendPhoto", "photo"] : f.mime === "audio/ogg" ? ["sendVoice", "voice"] : f.kind === "audio" ? ["sendAudio", "audio"] : f.mime === "video/mp4" ? ["sendVideo", "video"] : ["sendDocument", "document"];
      const form = new FormData();
      form.append("chat_id", conv.externalId);
      if (caption) form.append("caption", caption.slice(0, 1024));
      form.append(field, new Blob([new Uint8Array(f.buf)], { type: f.mime }), f.name);
      try {
        const d = await callJson<{ result?: { message_id: number } }>(`https://api.telegram.org/bot${token}/${method}`, { method: "POST", body: form, secrets: [token], timeoutMs: 60_000 });
        return String(d.result?.message_id ?? "");
      } catch (e) { throw asChannelError(e); }
    }
    default:
      throw new ChannelError("В этот канал файлы не отправляются", true);
  }
}

/** E-mail: all files in one letter (a connected box first, then Postmark). */
async function sendFilesByEmail(conv: Conversation, contact: Contact, files: (StoredFile & { buf: Buffer })[], caption: string): Promise<string> {
  const { sendViaMailbox, MailSendError } = await import("../mail/outbound");
  const list = files.map((f) => ({ name: f.name, buf: f.buf, mime: f.mime }));
  try {
    const id = await sendViaMailbox(conv, contact, caption || "Файлы во вложении.", list);
    if (id !== null) return id;
  } catch (e) {
    if (e instanceof MailSendError) throw new ChannelError(e.message);
    throw e;
  }
  const e = env();
  const from = e[conv.business === "polar" ? "EMAIL_FROM_POLAR" : "EMAIL_FROM_HOMESTORY"];
  if (!e.POSTMARK_TOKEN || !from) throw new ChannelError("Почта не подключена", true);
  if (!contact.email) throw new ChannelError("У клиента нет email");
  try {
    const d = await callJson<{ MessageID?: string }>("https://api.postmarkapp.com/email", {
      method: "POST", headers: { "X-Postmark-Server-Token": e.POSTMARK_TOKEN, "Content-Type": "application/json", Accept: "application/json" }, secrets: [e.POSTMARK_TOKEN],
      body: JSON.stringify({
        From: from, To: contact.email, Subject: conv.business === "polar" ? "Polar Recovery Club" : "HomeStory", TextBody: caption || "Файлы во вложении.", MessageStream: "outbound",
        Attachments: list.map((f) => ({ Name: f.name, Content: f.buf.toString("base64"), ContentType: f.mime })),
      }),
    });
    return d.MessageID ?? "";
  } catch (err) { throw asChannelError(err); }
}

async function convAndContact(conversationId: string) {
  const [conv] = await db().select().from(schema.conversations).where(eq(schema.conversations.id, conversationId));
  if (!conv) throw new NotFound("Диалог не найден");
  const [contact] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, conv.contactId));
  if (!contact) throw new NotFound("Клиент этого диалога удалён");
  return { conv, contact };
}

async function assertCanSend(conv: Conversation) {
  const { isManualConversation } = await import("../crm/service");
  const { channelReady } = await import("../crm/channels");
  if (isManualConversation(conv)) throw new UserError("Это ручной диалог: файлы через него не отправить. Отправьте их сами (WhatsApp, почта).", 409, { manualRequired: true });
  if (!(await channelReady(conv.business, conv.channel))) throw new UserError("Канал не подключён: отправьте файл сами из приложения.", 409, { manualRequired: true });
}

const windowClosed = (conv: Conversation) => Boolean(conv.windowEndsAt && conv.windowEndsAt.getTime() < Date.now() && (conv.channel === "whatsapp" || conv.channel === "instagram"));

/** Finish an outgoing message: delivery, the dialog line, «ждёт ответа» cleared only by a delivered human reply. */
async function settle(conv: Conversation, msgId: string, r: { delivery: string; error: string | null; externalId: string | null }, preview: string, human: boolean) {
  const [saved] = await db().update(schema.messages).set(r).where(eq(schema.messages.id, msgId)).returning();
  const answered = human && r.delivery !== "failed";
  await db().update(schema.conversations).set({ lastMessageAt: new Date(), lastPreview: `Вы: ${preview.slice(0, 120)}`, ...(answered ? { unread: 0, slaDueAt: null } : {}) }).where(eq(schema.conversations.id, conv.id));
  if (answered) { const { completeByRefKey } = await import("../crm/tasks"); await completeByRefKey(`rule:new_lead:${conv.id}`).catch(() => false); }
  return saved;
}

/**
 * Files from the composer (attach button / drag-drop): stored in the dialog first (the message keeps them even if delivery fails),
 * then sent one by one; the caption goes with the first file (e-mail: one letter with all files).
 */
export async function sendFiles(conversationId: string, files: OutFile[], caption: string, opts: { authorId: string }) {
  if (!files.length) throw new UserError("Выберите файл", 422);
  if (files.length > MAX_FILES) throw new UserError(`Не больше ${MAX_FILES} файлов за раз`, 422);
  const { conv, contact } = await convAndContact(conversationId);
  await assertCanSend(conv);
  const actor = { kind: "user" as const, id: opts.authorId };
  const stored: (StoredFile & { buf: Buffer; storageKey: string })[] = [];
  for (const f of files) {
    let s: StoredFile;
    try { s = await storeDialogFile({ buf: f.buf, name: f.name, conversationId, business: conv.business, actor, source: "web" }); }
    catch (e) { throw new UserError(`${f.name}: ${(e as Error).message}`, 422); }
    const [asset] = await db().select({ key: schema.assets.storageKey }).from(schema.assets).where(eq(schema.assets.id, s.assetId));
    stored.push({ ...s, buf: f.buf, storageKey: asset.key });
  }
  const attachments: MessageAttachment[] = stored.map((s) => ({ url: `/api/attachments/${s.attachmentId}`, mime: s.mime, name: s.name, attachmentId: s.attachmentId, assetId: s.assetId, kind: s.kind === "image" ? "image" : s.kind === "audio" ? "audio" : s.kind === "video" ? "video" : "document", bytes: s.bytes }));
  const text = caption.trim().slice(0, 1024);
  const [msg] = await db().insert(schema.messages).values({ conversationId, direction: "out", text, attachments, authorId: opts.authorId, delivery: "queued" }).returning();
  let delivery = "sent", error: string | null = null, externalId: string | null = null;
  try {
    if (windowClosed(conv)) throw new ChannelError("Окно 24 часа закрыто: нужен утверждённый шаблон WhatsApp или ответ клиента", false, true);
    if (conv.channel === "email") externalId = (await sendFilesByEmail(conv, contact, stored, text)) || null;
    else for (const [i, f] of stored.entries()) externalId = (await sendFileVia(conv, contact, f, i === 0 ? text || undefined : undefined)) || externalId;
  } catch (e) {
    delivery = "failed";
    error = (e as Error).message;
  }
  const message = await settle(conv, msg.id, { delivery, error, externalId }, text || mediaPreview(attachments), true);
  return { message };
}

// ------------------------------------------------------------------ WhatsApp templates

/** Templates of the business's WhatsApp number, cached in `wa_templates` (synced when older than 6 hours or on demand). */
export async function syncTemplates(accountId: string): Promise<number> {
  const { getAccountById } = await import("./accounts");
  const { waConnOf, waListTemplates } = await import("./whatsapp");
  const a = await getAccountById(accountId);
  const c = await waConnOf(a);
  if (!a || !c) throw new UserError("WhatsApp этого номера не подключён в «Каналах».", 409);
  const list = await waListTemplates(c).catch((e) => { throw new UserError(`Шаблоны не получены: ${(e as Error).message}`, 409); });
  const T = schema.waTemplates;
  // upsert by (number, name, language): the ids stay the same, so a template being filled in the composer keeps working
  const now = new Date();
  await db().transaction(async (tx) => {
    for (const t of list) {
      await tx.insert(T).values({ accountId, name: t.name, language: t.language, status: t.status, category: t.category, components: t.components, syncedAt: now })
        .onConflictDoUpdate({ target: [T.accountId, T.name, T.language], set: { status: t.status, category: t.category, components: t.components, syncedAt: now } });
    }
    await tx.delete(T).where(and(eq(T.accountId, accountId), lt(T.syncedAt, now)));
  });
  return list.length;
}

export type TemplateView = { id: string; name: string; language: string; category: string; text: string; vars: number };

export async function approvedTemplates(business: Business, opts: { refresh?: boolean } = {}): Promise<{ accountId: string | null; templates: TemplateView[]; error?: string }> {
  const a = await accountFor(business, "whatsapp");
  if (!a?.id) return { accountId: null, templates: [], error: "Шаблоны доступны, когда номер WhatsApp подключён в «Каналах»." };
  const T = schema.waTemplates;
  let rows = await db().select().from(T).where(eq(T.accountId, a.id));
  const stale = !rows.length || rows.some((r) => Date.now() - r.syncedAt.getTime() > 6 * 3600_000);
  let error: string | undefined;
  if (opts.refresh || stale) {
    try { await syncTemplates(a.id); rows = await db().select().from(T).where(eq(T.accountId, a.id)); }
    catch (e) { error = (e as Error).message; }
  }
  return {
    accountId: a.id, error,
    templates: rows.filter((r) => r.status === "APPROVED").sort((x, y) => x.name.localeCompare(y.name))
      .map((r) => ({ id: r.id, name: r.name, language: r.language, category: r.category, text: templateText(r.components, []), vars: templateVars(r.components) })),
  };
}

/** Send an approved template (closed 24-hour window). The stored text is what the client reads (variables filled). */
export async function sendTemplate(conversationId: string, p: { templateId: string; params: string[] }, opts: { authorId: string }) {
  const { conv } = await convAndContact(conversationId);
  if (conv.channel !== "whatsapp") throw new UserError("Шаблоны — только для WhatsApp.", 422);
  await assertCanSend(conv);
  const a = await accountFor(conv.business, "whatsapp");
  const [t] = a?.id ? await db().select().from(schema.waTemplates).where(and(eq(schema.waTemplates.id, p.templateId), eq(schema.waTemplates.accountId, a.id))) : [];
  if (!t || t.status !== "APPROVED") throw new UserError("Шаблон не найден или ещё не одобрен Meta: обновите список.", 422);
  const need = templateVars(t.components);
  const params = p.params.slice(0, need).map((x) => x.trim());
  if (params.length < need || params.some((x) => !x)) throw new UserError(`Заполните все поля шаблона (${need}).`, 422);
  const text = templateText(t.components, params);
  const [msg] = await db().insert(schema.messages).values({ conversationId, direction: "out", text, authorId: opts.authorId, delivery: "queued" }).returning();
  let delivery = "sent", error: string | null = null, externalId: string | null = null;
  try {
    const c = await waConnFor(conv.business);
    if (!c) throw new ChannelError("WhatsApp не подключён", true);
    externalId = (await waSendTemplate(c, conv.externalId, { name: t.name, language: t.language, params })) || null;
  } catch (e) {
    delivery = "failed";
    error = e instanceof ProviderError ? e.message : (e as Error).message;
  }
  const message = await settle(conv, msg.id, { delivery, error, externalId }, `шаблон «${t.name}»`, true);
  return { message };
}
