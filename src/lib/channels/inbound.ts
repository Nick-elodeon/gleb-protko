/**
 * Inbound of the channels with files (16.12): WhatsApp (Meta Cloud API and 360dialog — the same payload), the WhatsApp Business app
 * «coexistence» webhooks, Instagram Direct, Facebook Messenger, Telegram files.
 *
 * WhatsApp coexistence (the number stays in the WhatsApp Business app on the phone AND is connected here):
 *  - `smb_message_echoes` — a message the team sent from the phone app: stored as outgoing «с телефона» (`messages.from_phone`); it is a
 *    human answer, so «ждёт ответа» and the new-lead call-back task are cleared;
 *  - `history` — the chats of the phone (up to 6 months) after onboarding: imported quietly (no «ждёт ответа», no tasks, no AI, no
 *    notifications), files of the history are not downloaded (a line says so);
 *  - `smb_app_state_sync` — the contacts of the phone app: added to the clients of the business (never deleted).
 * Business of a message: the account it came to — `resolveBusinessForAccount` (lib/crm/routing: `channel_accounts`, env as fallback);
 * unknown → the message waits in «Не распределено» (`unrouted_messages`, owner picks the business; files are not downloaded there).
 */
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "../db";
import { env } from "../env";
import type { Business, MessageAttachment } from "../db/schema";
import { ingestInbound, findOrCreateContact } from "../crm/service";
import { onInstagram, onWhatsApp, type IgReferral, type WaReferral } from "../tracking/messaging";
import { getAccount, touchInbound } from "./accounts";
import { resolveBusinessForAccount } from "../crm/routing";
import { queueUnrouted } from "../crm/unrouted";
import { waConnForPhone, waDownload, type WaConn } from "./whatsapp";
import { attachInboundMedia, downloadUrl, mediaPreview, pendingOf, MEDIA_LIMIT, MEDIA_LIMIT_VIDEO, type MediaSource } from "./media";
import { callJson } from "./http";

type WaMedia = { id: string; mime_type?: string; caption?: string; filename?: string; voice?: boolean };
export type WaMessage = {
  from: string; to?: string; id: string; timestamp: string; type: string;
  text?: { body: string }; button?: { text: string }; interactive?: { button_reply?: { title: string }; list_reply?: { title: string } };
  image?: WaMedia; audio?: WaMedia; voice?: WaMedia; video?: WaMedia; document?: WaMedia; sticker?: WaMedia;
  location?: { latitude: number; longitude: number; name?: string; address?: string };
  reaction?: { emoji?: string }; referral?: WaReferral;
};
type WaValue = {
  metadata?: { phone_number_id: string; display_phone_number?: string };
  contacts?: { wa_id: string; profile?: { name?: string } }[];
  messages?: WaMessage[];
  statuses?: { id: string; status: string }[];
  message_echoes?: WaMessage[];
  history?: { metadata?: { phase?: number }; threads?: { id: string; messages?: (WaMessage & { history_context?: { status?: string } })[] }[] }[];
  state_sync?: { type: string; action?: string; contact?: { full_name?: string; first_name?: string; phone_number?: string } }[];
};

/** The text of a WhatsApp message; files are separate. Null — nothing to store (reactions). */
export function waText(m: WaMessage): string | null {
  if (m.type === "reaction") return null;
  if (m.text?.body) return m.text.body;
  if (m.button?.text) return m.button.text;
  if (m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title) return (m.interactive.button_reply?.title ?? m.interactive.list_reply?.title)!;
  const media = m.image ?? m.video ?? m.document;
  if (media) return media.caption ?? "";
  if (m.audio || m.voice || m.sticker) return "";
  if (m.location) return `Местоположение: ${[m.location.name, m.location.address].filter(Boolean).join(", ")}${m.location.name || m.location.address ? " · " : ""}${m.location.latitude}, ${m.location.longitude}`;
  return `[${m.type}]`;
}

/** Files of a WhatsApp message (fetched later, with the number's credentials). */
export function waMedia(m: WaMessage, conn: WaConn | null): MediaSource[] {
  const pick: [MediaSource["kind"], WaMedia | undefined][] = [
    ["image", m.image], ["video", m.video], ["document", m.document], ["sticker", m.sticker],
    [m.audio?.voice || m.voice || m.audio?.mime_type?.includes("opus") ? "voice" : "audio", m.audio ?? m.voice],
  ];
  return pick.filter(([, x]) => x?.id).map(([kind, x]) => ({
    kind, mime: x!.mime_type?.split(";")[0], name: x!.filename,
    fetch: async () => {
      if (!conn) throw new Error("WhatsApp не подключён: файл не скачать");
      const r = await waDownload(conn, x!.id, kind === "video" ? MEDIA_LIMIT_VIDEO : MEDIA_LIMIT);
      return { buf: r.buf, mime: r.mime, name: x!.filename ?? null };
    },
  }));
}

/** One `changes[]` item of a `whatsapp_business_account` webhook. Returns how many messages were stored. */
export async function handleWhatsAppChange(field: string, value: WaValue): Promise<number> {
  const phoneId = value.metadata?.phone_number_id ?? "";
  const business = (await resolveBusinessForAccount("whatsapp", phoneId)) ?? (await learnPhoneId(phoneId, value.metadata?.display_phone_number));
  if (!business) {
    // a number no business owns: the client's messages wait for the owner (echoes / history / phone contacts of it are not kept)
    let q = 0;
    if (field === "messages") for (const m of value.messages ?? []) {
      const text = waText(m);
      if (text === null) continue;
      const files = waMedia(m, null).length;
      const name = value.contacts?.find((c) => c.wa_id === m.from)?.profile?.name;
      if (await queueUnrouted({ channel: "whatsapp", accountId: phoneId, threadId: m.from, contact: { name, phone: `+${m.from}` }, text: unroutedText(text, files), externalMessageId: `wa:${m.id}`, at: new Date(Number(m.timestamp) * 1000) })) q++;
    }
    return q;
  }
  const conn = await waConnForPhone(phoneId).catch(() => null);
  let n = 0;
  if (field === "messages") {
    for (const m of value.messages ?? []) {
      const text = waText(m);
      if (text === null) continue;
      const media = waMedia(m, conn);
      const at = new Date(Number(m.timestamp) * 1000);
      const name = value.contacts?.find((c) => c.wa_id === m.from)?.profile?.name;
      const r = await ingestInbound({ business, channel: "whatsapp", threadId: m.from, contact: { name, phone: `+${m.from}` }, text, externalMessageId: `wa:${m.id}`, at, attachments: pendingOf(media) });
      if (r.duplicate) continue;
      n++;
      // M0-6 / M6: keep the ad ids of Click-to-WhatsApp (`referral`) and our `[ref:…]` code; never fails the message itself
      await onWhatsApp({ business, contactId: r.contact.id, conversationId: r.conversation.id, messageId: m.id, text, at, referral: m.referral ?? null }).catch((e) => console.error("[channels] wa attribution", (e as Error).name));
      if (media.length && r.message) await attachInboundMedia({ messageId: r.message.id, conversationId: r.conversation.id, business, items: media, caption: text });
    }
    for (const st of value.statuses ?? []) {
      // statuses can arrive out of order: only move forward sent → delivered → read
      const lower = st.status === "read" ? ["queued", "sent", "delivered"] : st.status === "delivered" ? ["queued", "sent"] : st.status === "failed" ? ["queued", "sent"] : [];
      if (lower.length) await db().update(schema.messages).set({ delivery: st.status }).where(and(eq(schema.messages.externalId, st.id), sql`${schema.messages.delivery} = any(${`{${lower.join(",")}}`}::text[])`));
    }
    if (n) await touchInbound("whatsapp", phoneId);
  } else if (field === "smb_message_echoes") {
    for (const m of value.message_echoes ?? []) if (await recordPhoneMessage(business, m.to ?? "", m, conn, { quiet: false })) n++;
  } else if (field === "history") {
    for (const chunk of value.history ?? []) {
      for (const th of chunk.threads ?? []) {
        for (const m of th.messages ?? []) {
          if (m.from === th.id) {
            const text = waText(m);
            if (text === null) continue;
            const media = waMedia(m, null);
            const r = await ingestInbound({ business, channel: "whatsapp", threadId: th.id, contact: { phone: `+${th.id}`, name: value.contacts?.find((c) => c.wa_id === th.id)?.profile?.name }, text, externalMessageId: `wa:${m.id}`, at: new Date(Number(m.timestamp) * 1000), attachments: historyFiles(media), quiet: true });
            if (!r.duplicate) n++;
          } else if (await recordPhoneMessage(business, th.id, m, null, { quiet: true })) n++;
        }
      }
    }
  } else if (field === "smb_app_state_sync") {
    for (const s of value.state_sync ?? []) {
      if (s.type !== "contact" || s.action === "remove" || !s.contact?.phone_number) continue;
      await findOrCreateContact(business, "whatsapp", { phone: s.contact.phone_number, name: s.contact.full_name || s.contact.first_name || undefined });
      n++;
    }
  }
  return n;
}

/** A number connected by its phone only (360dialog, `pending:<digits>`): the first webhook tells its Phone number ID. */
async function learnPhoneId(phoneId: string, display: string | undefined): Promise<Business | null> {
  const digits = (display ?? "").replace(/\D/g, "");
  if (!phoneId || digits.length < 8) return null;
  const A = schema.channelAccounts;
  const [row] = await db().update(A).set({ externalId: phoneId, updatedAt: new Date() })
    .where(and(eq(A.channel, "whatsapp"), eq(A.externalId, `pending:${digits}`))).returning({ business: A.business });
  return row?.business ?? null;
}

/** Files of the history are not downloaded (months of chats): the line says what it was. */
const historyFiles = (media: MediaSource[]): MessageAttachment[] => pendingOf(media).map((a) => ({ ...a, pending: false, failed: "из истории телефона, файл не загружен" }));

/**
 * A message the team sent from the WhatsApp Business app (echo) or found in the history: outgoing, «с телефона». A live echo is a
 * human answer (clears «ждёт ответа» and the call-back task); history changes nothing but the dialog's text.
 */
async function recordPhoneMessage(business: Business, customer: string, m: WaMessage, conn: WaConn | null, o: { quiet: boolean }): Promise<boolean> {
  if (!customer) return false;
  const text = waText(m);
  if (text === null) return false;
  const externalId = `wa:${m.id}`;
  // a message sent from the panel is stored with the bare wamid: never a second copy of it
  const [dup] = await db().select({ id: schema.messages.id }).from(schema.messages).where(sql`${schema.messages.externalId} in (${externalId}, ${m.id})`);
  if (dup) return false;
  const at = new Date(Number(m.timestamp) * 1000);
  const media = o.quiet ? [] : waMedia(m, conn);
  const files = o.quiet ? historyFiles(waMedia(m, null)) : pendingOf(media);
  const contact = await findOrCreateContact(business, "whatsapp", { phone: `+${customer}` });
  const preview = `Вы (с телефона): ${(text || mediaPreview(files)).slice(0, 110)}`;
  const cv = schema.conversations;
  const iso = at.toISOString();
  const [conv] = await db().insert(cv).values({
    business, channel: "whatsapp", externalId: customer, contactId: contact.id, status: o.quiet ? "closed" : "open", unread: 0, lastMessageAt: at, lastPreview: preview,
  }).onConflictDoUpdate({
    target: [cv.channel, cv.externalId, cv.business],
    set: o.quiet
      ? { lastMessageAt: sql`greatest(${cv.lastMessageAt}, ${iso}::timestamptz)`, lastPreview: sql`case when ${cv.lastMessageAt} <= ${iso}::timestamptz then ${preview} else ${cv.lastPreview} end` }
      : { lastMessageAt: sql`greatest(${cv.lastMessageAt}, ${iso}::timestamptz)`, lastPreview: preview, unread: 0, slaDueAt: null },
  }).returning();
  const [msg] = await db().insert(schema.messages).values({
    conversationId: conv.id, direction: "out", text, attachments: files, externalId, createdAt: at, delivery: "sent", fromPhone: true,
  }).onConflictDoNothing().returning();
  if (!msg) return false;
  if (!o.quiet) {
    const { completeByRefKey } = await import("../crm/tasks");
    await completeByRefKey(`rule:new_lead:${conv.id}`).catch(() => false);
    if (media.length) await attachInboundMedia({ messageId: msg.id, conversationId: conv.id, business, items: media, caption: text, transcribe: false });
  }
  return true;
}

// ------------------------------------------------------------------ Instagram Direct / Facebook Messenger

type MsgrEvent = { sender: { id: string }; recipient: { id: string }; timestamp: number; message?: { mid: string; text?: string; is_echo?: boolean; attachments?: { type: string; payload?: { url?: string; title?: string } }[]; referral?: IgReferral }; referral?: IgReferral };

/** Files of an IG / Messenger message: the CDN URL expires, so it is downloaded right away (only from Meta's hosts). */
export function metaMedia(atts: NonNullable<MsgrEvent["message"]>["attachments"]): MediaSource[] {
  return (atts ?? []).filter((a) => a.payload?.url && ["image", "audio", "video", "file", "ig_reel", "reel", "story_mention", "animated_image"].includes(a.type)).map((a) => {
    const kind: MediaSource["kind"] = a.type === "audio" ? "voice" : a.type === "video" || a.type === "ig_reel" || a.type === "reel" ? "video" : a.type === "file" ? "document" : "image";
    return { kind, name: a.payload?.title, fetch: async () => { const r = await downloadUrl(a.payload!.url!, { maxBytes: kind === "video" ? MEDIA_LIMIT_VIDEO : MEDIA_LIMIT }); return { buf: r.buf, mime: r.mime }; } };
  });
}
/** Links (shares, posts) stay links in the text: they are public pages, not client files. */
const metaLinks = (atts: NonNullable<MsgrEvent["message"]>["attachments"]) =>
  (atts ?? []).filter((a) => a.payload?.url && (a.type === "share" || a.type === "fallback" || a.type === "template")).map((a) => a.payload!.url!);

/** Instagram Direct (object=instagram): the business by the IG account the message came to. */
export async function handleInstagramEntry(entry: { id: string; messaging?: Record<string, unknown>[] }): Promise<number> {
  const business = await resolveBusinessForAccount("instagram", entry.id);
  if (!business) return queueMetaUnrouted("instagram", entry, (m) => ({ igUserId: m.sender.id }), "ig");
  let n = 0;
  for (const ev of entry.messaging ?? []) {
    const m = ev as MsgrEvent;
    if (!m.message || m.message.is_echo) continue;
    const media = metaMedia(m.message.attachments);
    const text = [m.message.text ?? "", ...metaLinks(m.message.attachments)].filter(Boolean).join("\n");
    const r = await ingestInbound({
      business, channel: "instagram", threadId: m.sender.id, contact: { igUserId: m.sender.id },
      text, externalMessageId: `ig:${m.message.mid}`, at: new Date(m.timestamp), attachments: pendingOf(media),
    });
    if (r.duplicate) continue;
    n++;
    // M0-6 / M6: `referral.ad_id` of Click-to-Instagram-Direct (the ad title is untrusted text and is not stored)
    await onInstagram({ business, contactId: r.contact.id, conversationId: r.conversation.id, messageId: m.message.mid, senderId: m.sender.id, at: new Date(m.timestamp), referral: m.message.referral ?? m.referral ?? null }).catch((e) => console.error("[channels] ig attribution", (e as Error).name));
    if (media.length && r.message) await attachInboundMedia({ messageId: r.message.id, conversationId: r.conversation.id, business, items: media, caption: m.message.text });
  }
  if (n) await touchInbound("instagram", entry.id);
  return n;
}

/** The business of a Facebook Page: its Messenger account, else the page known for lead ads (same page). */
export async function businessOfPage(pageId: string): Promise<Business | null> {
  return resolveBusinessForAccount("messenger", pageId);
}

/** Text of a message kept in «Не распределено»: its files are not downloaded there (no business = no storage), a line says so. */
const unroutedText = (text: string, files: number) => [text, files ? `[файлов: ${files} — не сохранены, номер не привязан к бизнесу]` : ""].filter(Boolean).join("\n");

/** IG / Messenger messages to an account no business owns → «Не распределено» (echoes skipped). */
async function queueMetaUnrouted(channel: "instagram" | "messenger", entry: { id: string; messaging?: Record<string, unknown>[] }, contact: (m: MsgrEvent) => Record<string, string>, prefix: string): Promise<number> {
  let q = 0;
  for (const ev of entry.messaging ?? []) {
    const m = ev as MsgrEvent;
    if (!m.message || m.message.is_echo || m.sender.id === entry.id) continue;
    const text = [m.message.text ?? "", ...metaLinks(m.message.attachments)].filter(Boolean).join("\n");
    if (await queueUnrouted({ channel, accountId: entry.id, threadId: m.sender.id, contact: contact(m), text: unroutedText(text, metaMedia(m.message.attachments).length), externalMessageId: `${prefix}:${m.message.mid}`, at: new Date(m.timestamp) })) q++;
  }
  return q;
}

/**
 * Facebook Messenger (object=page, field messages): one dialog per person (PSID) and page's business. Echoes of the page's own
 * messages are skipped (our sends are already stored; Meta Business Suite replies come back as echoes too — not stored yet).
 */
export async function handleMessengerEntry(entry: { id: string; messaging?: Record<string, unknown>[] }): Promise<number> {
  const business = await businessOfPage(entry.id);
  if (!business) return queueMetaUnrouted("messenger", entry, () => ({}), "fb");
  let n = 0;
  for (const ev of entry.messaging ?? []) {
    const m = ev as MsgrEvent;
    if (!m.message || m.message.is_echo || m.sender.id === entry.id) continue;
    const media = metaMedia(m.message.attachments);
    const text = [m.message.text ?? "", ...metaLinks(m.message.attachments)].filter(Boolean).join("\n");
    // a PSID is not a field of a client: the person of this thread is the client of its dialog (else a new client)
    const cv = schema.conversations;
    const [known] = await db().select({ contactId: cv.contactId }).from(cv).where(and(eq(cv.channel, "messenger"), eq(cv.externalId, m.sender.id), eq(cv.business, business)));
    const r = await ingestInbound({
      business, channel: "messenger", threadId: m.sender.id, contact: {}, contactId: known?.contactId,
      text, externalMessageId: `fb:${m.message.mid}`, at: new Date(m.timestamp), attachments: pendingOf(media),
    });
    if (r.duplicate) continue;
    n++;
    if (media.length && r.message) await attachInboundMedia({ messageId: r.message.id, conversationId: r.conversation.id, business, items: media, caption: m.message.text });
    // the name of a new person (one read call with the page token; a failure leaves «Новый клиент»)
    if (r.contact.name === "Новый клиент") await messengerName(entry.id, m.sender.id).then(async (name) => {
      if (name) await db().update(schema.contacts).set({ name }).where(eq(schema.contacts.id, r.contact.id));
    }).catch(() => undefined);
  }
  if (n) await touchInbound("messenger", entry.id);
  return n;
}

async function messengerName(pageId: string, psid: string): Promise<string | null> {
  const { accountToken } = await import("./accounts");
  const acc = await getAccount("messenger", pageId);
  const token = acc ? await accountToken(acc) : null;
  if (!token) return null;
  const d = await callJson<{ first_name?: string; last_name?: string; name?: string }>(`https://graph.facebook.com/${env().META_GRAPH_VERSION}/${encodeURIComponent(psid)}?fields=first_name,last_name`, { headers: { Authorization: `Bearer ${token}` }, secrets: [token] });
  return (d.name ?? [d.first_name, d.last_name].filter(Boolean).join(" ")) || null;
}

// ------------------------------------------------------------------ Telegram files

type TgFile = { file_id: string; file_size?: number; mime_type?: string; file_name?: string; duration?: number };
export type TgMessage = { photo?: TgFile[]; document?: TgFile; voice?: TgFile; audio?: TgFile; video?: TgFile; video_note?: TgFile; sticker?: TgFile & { is_animated?: boolean; is_video?: boolean } };

/** Files of a client's Telegram message (bot API: getFile → file URL; bots can read files up to 20 MB). */
export function telegramMedia(business: Business, m: TgMessage): MediaSource[] {
  const token = env()[business === "polar" ? "TG_CLIENT_BOT_POLAR" : "TG_CLIENT_BOT_HOMESTORY"];
  const out: [MediaSource["kind"], TgFile | undefined][] = [
    ["image", m.photo?.length ? [...m.photo].sort((a, b) => (b.file_size ?? 0) - (a.file_size ?? 0))[0] : undefined],
    ["document", m.document], ["voice", m.voice], ["audio", m.audio], ["video", m.video ?? m.video_note],
    ["sticker", m.sticker && !m.sticker.is_animated && !m.sticker.is_video ? m.sticker : undefined],
  ];
  return out.filter(([, f]) => f?.file_id).map(([kind, f]) => ({
    kind, mime: f!.mime_type, name: f!.file_name, durationSec: f!.duration ?? null,
    fetch: async () => {
      if (!token) throw new Error("Telegram-бот не подключён");
      if ((f!.file_size ?? 0) > 20 * 1024 * 1024) throw new (await import("./media")).MediaRefused("больше 20 МБ (ограничение Telegram для ботов)");
      const d = await callJson<{ result?: { file_path?: string } }>(`https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(f!.file_id)}`, { secrets: [token] });
      if (!d.result?.file_path) throw new Error("Telegram не отдал файл");
      const r = await downloadUrl(`https://api.telegram.org/file/bot${token}/${d.result.file_path}`, { maxBytes: 20 * 1024 * 1024 });
      return { buf: r.buf, mime: f!.mime_type ?? r.mime, name: f!.file_name ?? null };
    },
  }));
}

// ------------------------------------------------------------------ e-mail files

/** Files of a letter (Postmark JSON or a parsed IMAP letter): already in memory, nothing to download. Inline pictures are skipped. */
export function emailMedia(files: { name?: string | null; mime?: string | null; content: Buffer | string; inline?: boolean }[]): MediaSource[] {
  return files.filter((f) => !f.inline).slice(0, 20).map((f) => {
    const mime = (f.mime ?? "").toLowerCase();
    const kind: MediaSource["kind"] = mime.startsWith("image/") ? "image" : mime.startsWith("audio/") ? "audio" : mime.startsWith("video/") ? "video" : "document";
    return { kind, mime: f.mime ?? undefined, name: f.name ?? undefined, fetch: async () => ({ buf: Buffer.isBuffer(f.content) ? f.content : Buffer.from(f.content, "base64"), mime: f.mime, name: f.name }) };
  });
}
