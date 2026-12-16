import { createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "../db";
import { env } from "../env";
import type { Business } from "../db/schema";
import { ingestInbound, findOrCreateContact, createDeal, createTask } from "./service";
import { onNewLead } from "./automations";
import { newLeadStage } from "./pipelines";
import { onMetaLead, onTelegramStart, saveMetaLead, type LeadAdsIds } from "../tracking/messaging";
import { handleWhatsAppChange, handleInstagramEntry, handleMessengerEntry, telegramMedia, emailMedia, type TgMessage } from "../channels/inbound";
import { attachInboundMedia, pendingOf, type MediaSource } from "../channels/media";
import { redact } from "../integrations/redact";
import { resolveBusinessForAccount } from "./routing";
import { setChannelsFetch } from "../channels/http";

export function verifyMetaSignature(raw: string, header: string | null) {
  const secret = env().META_APP_SECRET;
  if (!secret || !header?.startsWith("sha256=")) return false;
  const expected = createHmac("sha256", secret).update(raw).digest();
  const got = Buffer.from(header.slice(7), "hex");
  return got.length === expected.length && timingSafeEqual(got, expected);
}

export function keyOk(given: string | null) {
  const k = env().WEBHOOK_KEY;
  if (!k || !given) return false;
  const a = Buffer.from(given), b = Buffer.from(k);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Store raw event once (dedupe by provider key). Returns false if already seen. */
export async function storeEvent(provider: string, dedupeKey: string, payload: Record<string, unknown>) {
  const [row] = await db().insert(schema.webhookEvents).values({ provider, dedupeKey, payload }).onConflictDoNothing().returning({ id: schema.webhookEvents.id });
  return row?.id ?? null;
}

/** Бот сотрудников: повторная доставка того же update_id (ретрай Telegram) не должна создавать вторую задачу/вложение. true = первая доставка. */
export async function claimTelegramUpdate(updateId: number | undefined | null): Promise<boolean> {
  if (typeof updateId !== "number") return true;
  return (await storeEvent("tg-bot", String(updateId), { update_id: updateId })) !== null;
}

export async function releaseEvent(id: string) {
  await db().delete(schema.webhookEvents).where(eq(schema.webhookEvents.id, id));
}

export async function markEvent(id: string, error?: string) {
  await db().update(schema.webhookEvents).set({ processedAt: new Date(), error: error ?? null }).where(eq(schema.webhookEvents.id, id));
}

const e = () => env();
const warned = new Set<string>();
const warnOnce = (key: string, msg: string) => { if (!warned.has(key)) { warned.add(key); console.warn(`[webhooks] ${msg}`); } };

/**
 * Critic P1-6: the business of a Meta page by its configured id. When META_PAGE_ID_POLAR is set and the page matches neither
 * business, it is unknown (null, «Не распределено»), never «polar». When META_PAGE_ID_POLAR is NOT set the system has a single
 * possible receiver besides HomeStory, so the previous behaviour stays (Polar) with a warning: nothing existing breaks.
 */
export const bizByPage = (id: string | undefined): Business | null => {
  if (id && id === e().META_PAGE_ID_HOMESTORY) return "homestory";
  if (!e().META_PAGE_ID_POLAR) {
    warnOnce("meta_page_polar", "META_PAGE_ID_POLAR не задан: лиды с любой страницы, кроме HomeStory, идут в Polar (как раньше). Задайте META_PAGE_ID_POLAR.");
    return "polar";
  }
  return id === e().META_PAGE_ID_POLAR ? "polar" : null;
};

/**
 * «Не распределено»: an inbound lead whose business is unknown goes to the owners only (a personal notification, important
 * kind). The raw payload stays in `webhook_events`. Nothing is created in either business, so no manager sees the personal data.
 */
async function unroutedLead(key: string, title: string, lines: string[]) {
  const { ownerIds, notifyNow } = await import("../engine/consumers");
  const owners = await ownerIds();
  console.warn(`[webhooks] unrouted lead ${key}: owners=${owners.length}`);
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
  const label = m.channel === "whatsapp" ? "WhatsApp" : m.channel === "instagram" ? "Instagram" : m.channel;
  // Текст клиента в уведомление не кладём: бизнес неизвестен (может быть Polar), в Telegram он не уходит. Всё — в очереди панели.
  await unroutedLead(`${m.channel}:${m.accountId}:${m.threadId}`, `${label}: сообщение на непривязанный номер или аккаунт`, [
    `Канал: ${label}, аккаунт ${m.accountId || "не указан"}.`, "Сообщение ждёт во «Входящих» → «Не распределено»: выберите бизнес одним нажатием.",
  ]);
  return true;
}
/** `changes[].field` of a WhatsApp Business Account webhook handled by `lib/channels/inbound` (0056: coexistence fields). */
const WA_FIELDS = new Set(["messages", "smb_message_echoes", "history", "smb_app_state_sync"]);

type MetaPayload = { object?: string; entry?: { id: string; time?: number; changes?: { field: string; value: Record<string, unknown> }[]; messaging?: Record<string, unknown>[] }[] };

/** WhatsApp Cloud API, Instagram messaging and Lead Ads all arrive on the same Meta app webhook. */
export async function handleMeta(p: MetaPayload) {
  let handled = 0;
  for (const entry of p.entry ?? []) {
    // WhatsApp (Meta Cloud API / 360dialog): messages with files, statuses, coexistence echoes, history, contacts of the phone app
    for (const ch of entry.changes ?? []) {
      if (p.object === "whatsapp_business_account" && WA_FIELDS.has(ch.field)) {
        handled += await handleWhatsAppChange(ch.field, ch.value as never);
      }
      // Lead Ads
      if (ch.field === "leadgen") {
        const v = ch.value as { leadgen_id: string; page_id?: string; form_id?: string; ad_id?: string };
        await handleLead(v, entry.id);
        handled++;
      }
    }
    // Instagram Direct (files are downloaded at once: the CDN links expire)
    if (p.object === "instagram") handled += await handleInstagramEntry(entry);
    // Facebook Messenger (object=page, messaging)
    if (p.object === "page" && entry.messaging?.length) handled += await handleMessengerEntry(entry);
  }
  return handled;
}

type FetchLike = typeof fetch;
let fetchImpl: FetchLike = (...a) => fetch(...a);
/** Tests: the fake also serves the media downloads of `lib/channels` (inbound files). */
export function setWebhookFetch(f: FetchLike) { fetchImpl = f; setChannelsFetch(f); }

/**
 * Token that may read a lead: the Page token of the bound Page connection (system user, never expires), then the stored Meta Ads
 * system user token, then the legacy env tokens. Reading a lead needs `leads_retrieval` on that token.
 */
export async function leadToken(pageId: string): Promise<string | null> {
  try {
    const [row] = await db().select().from(schema.socialConnections)
      .where(and(eq(schema.socialConnections.channel, "facebook"), eq(schema.socialConnections.externalId, pageId), eq(schema.socialConnections.status, "active")));
    if (row?.tokenCipher) { const { tokenOf } = await import("../content/publish/connections"); return tokenOf(row); }
  } catch { /* fall through */ }
  try {
    const { activeCredential, readSecret } = await import("../integrations/credentials");
    const c = await activeCredential("meta_ads");
    if (c) return await readSecret(c.id);
  } catch { /* fall through */ }
  return e().META_ADS_ACCESS_TOKEN ?? e().IG_ACCESS_TOKEN ?? null;
}

export type LeadOpts = { historic?: boolean };

export async function handleLead(v: { leadgen_id: string; page_id?: string; form_id?: string; ad_id?: string }, pageId: string, opts: LeadOpts = {}) {
  const token = await leadToken(v.page_id ?? pageId);
  const page = v.page_id ?? pageId;
  const business = bizByPage(page);
  let fields: Record<string, string> = {};
  let campaign: string | undefined;
  let ids: LeadAdsIds = { leadgenId: v.leadgen_id, pageId: page, formId: v.form_id ?? null, adId: v.ad_id ?? null };
  let enriched = false;
  if (token) {
    // M0-6 / M6: all ids of the lead (ad, ad set, campaign, form, time), not only the campaign name
    const r = await fetchImpl(`https://graph.facebook.com/${e().META_GRAPH_VERSION}/${encodeURIComponent(v.leadgen_id)}?fields=field_data,campaign_name,ad_name,ad_id,adset_id,adset_name,campaign_id,form_id,created_time`, {
      headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000),
    });
    const j = (await r.json().catch(() => ({}))) as { field_data?: { name: string; values: string[] }[]; campaign_name?: string; ad_name?: string; ad_id?: string; adset_id?: string; adset_name?: string; campaign_id?: string; form_id?: string; created_time?: string; error?: { message: string } };
    if (!r.ok || j.error) throw new Error(`Lead ${v.leadgen_id}: ${redact(j.error?.message ?? String(r.status), [token])}`); // webhook answers 500 → Meta retries
    fields = Object.fromEntries((j.field_data ?? []).map((f) => [f.name, f.values?.[0] ?? ""]));
    campaign = j.campaign_name;
    ids = { ...ids, adId: j.ad_id ?? ids.adId, adsetId: j.adset_id ?? null, campaignId: j.campaign_id ?? null, formId: j.form_id ?? ids.formId, adName: j.ad_name ?? null, adsetName: j.adset_name ?? null, campaignName: j.campaign_name ?? null, createdTime: j.created_time ?? null, fieldNames: (j.field_data ?? []).map((f) => f.name) };
    enriched = true;
  }
  await saveMetaLead(business, ids, enriched).catch((err) => console.error("[webhooks] meta_leads", (err as Error).name));
  const name = fields.full_name || [fields.first_name, fields.last_name].filter(Boolean).join(" ") || "Лид из рекламы";
  if (!business) {
    // Critic P0-2 / P1-6: an unknown page is not Polar. The lead waits for the owner (managers of either business do not see it).
    await unroutedLead(`meta_lead:${v.leadgen_id}`, `Заявка из рекламы с неизвестной страницы ${page}`, [
      `Имя: ${name}`, fields.phone_number ? `Телефон: ${fields.phone_number}` : "", fields.email ? `Почта: ${fields.email}` : "",
      campaign ? `Кампания: ${campaign}` : "", v.form_id ? `Форма: ${v.form_id}` : "",
      "META_PAGE_ID_POLAR задан и не совпал со страницей, она не HomeStory: проверьте META_PAGE_ID_POLAR / META_PAGE_ID_HOMESTORY и заведите контакт вручную в нужном бизнесе.",
    ]);
    return;
  }
  const contact = await findOrCreateContact(business, "meta_lead", { name, phone: fields.phone_number, email: fields.email });
  const deal = await createDeal({
    business, contactId: contact.id, title: `${name}: заявка из рекламы`, stage: await newLeadStage(business),
    source: "meta_lead",
  });
  if (campaign) await db().update(schema.deals).set({ campaign }).where(eq(schema.deals.id, deal.id));
  // A lead loaded later (backfill / 15-min pull) keeps the day it was sent: the marketing overview counts deals by creation day.
  if (ids.createdTime) {
    const at = new Date(ids.createdTime);
    if (!Number.isNaN(at.getTime()) && Date.now() - at.getTime() > 60 * 60_000) await db().update(schema.deals).set({ createdAt: at }).where(eq(schema.deals.id, deal.id));
  }
  await onMetaLead({ business, contactId: contact.id, dealId: deal.id, ids, at: ids.createdTime ? new Date(ids.createdTime) : new Date() }).catch((err) => console.error("[webhooks] lead attribution", (err as Error).name));
  // An old lead loaded by the backfill gets no «call in 15 minutes» task and no new-lead alert: it is history, not a fresh request.
  if (opts.historic) return;
  await createTask({ business, title: `Позвонить: ${name}${fields.phone_number ? `, ${fields.phone_number}` : ""}`, dueAt: new Date(Date.now() + 15 * 60_000), contactId: contact.id, dealId: deal.id });
  await onNewLead(business, contact).catch(() => false);
}

/** Telegram bot used by clients of one business (not Gleb's approval bot). */
export async function handleTelegramClient(business: Business, u: { update_id: number; message?: { message_id: number; date: number; chat: { id: number }; from?: { id: number; first_name?: string; last_name?: string; username?: string }; text?: string; caption?: string } & TgMessage }) {
  const m = u.message;
  if (!m || !m.from) return 0;
  if (m.text === "/start") return 0;
  // 0056: photos, documents, voice notes of the client are stored in the dialog (bot getFile → private storage)
  const media = telegramMedia(business, m);
  const r = await ingestInbound({
    business, channel: "telegram", threadId: String(m.chat.id),
    contact: { telegramId: String(m.from.id), telegramUsername: m.from.username, name: [m.from.first_name, m.from.last_name].filter(Boolean).join(" ") || undefined },
    text: m.text ?? m.caption ?? (media.length ? "" : "[вложение]"), externalMessageId: `tg:${business}:${m.chat.id}:${m.message_id}`, at: new Date(m.date * 1000),
    attachments: pendingOf(media),
  });
  if (!r.duplicate && media.length && r.message) await attachInboundMedia({ messageId: r.message.id, conversationId: r.conversation.id, business, items: media, caption: m.caption });
  // M6-1: deep link `/start <code>` of a site button
  if (!r.duplicate && m.text?.startsWith("/start ")) await onTelegramStart({ business, contactId: r.contact.id, conversationId: r.conversation.id, text: m.text, at: new Date(m.date * 1000) }).catch((e) => console.error("[webhooks] tg attribution", (e as Error).name));
  return 1;
}

/** Postmark inbound JSON. */
export async function handleEmail(p: { MessageID: string; FromFull?: { Email: string; Name?: string }; From?: string; FromName?: string; To?: string; ToFull?: { Email: string }[]; Subject?: string; StrippedTextReply?: string; TextBody?: string; Date?: string; Headers?: { Name: string; Value: string }[]; Attachments?: { Name?: string; Content?: string; ContentType?: string; ContentID?: string }[] }) {
  const to = (p.ToFull?.map((t) => t.Email).join(",") ?? p.To ?? "").toLowerCase();
  const addr = (v: string | undefined) => v?.toLowerCase().match(/[^<\s]+@[^>\s]+/)?.[0];
  const hs = addr(e().EMAIL_FROM_HOMESTORY), polar = addr(e().EMAIL_FROM_POLAR);
  // EMAIL_FROM_POLAR not set → the old behaviour (Polar) with a warning; set and not matched → «Не распределено».
  if (!polar) warnOnce("email_polar", "EMAIL_FROM_POLAR не задан: письма на любой адрес, кроме HomeStory, идут в Polar (как раньше). Задайте EMAIL_FROM_POLAR.");
  const business: Business | null = hs && to.includes(hs) ? "homestory" : !polar ? "polar" : to.includes(polar) ? "polar" : null;
  const from = p.FromFull?.Email ?? p.From ?? "";
  const text = [p.Subject ? `Тема: ${p.Subject}` : "", p.StrippedTextReply || p.TextBody || ""].filter(Boolean).join("\n\n");
  if (!business) {
    // Critic P1-6: a letter to an address of neither business is not Polar by default.
    await unroutedLead(`email:${p.MessageID}`, `Письмо на неизвестный адрес ${to.slice(0, 120)}`, [
      `От: ${from}`, p.Subject ? `Тема: ${p.Subject}` : "", (p.StrippedTextReply || p.TextBody || "").slice(0, 600),
      "Адрес не совпал ни с EMAIL_FROM_POLAR, ни с EMAIL_FROM_HOMESTORY: письмо не попало во «Входящие» бизнеса.",
    ]);
    return 0;
  }
  const files = emailMedia((p.Attachments ?? []).filter((a) => a.Content).map((a) => ({ name: a.Name, mime: a.ContentType, content: a.Content!, inline: Boolean(a.ContentID) && /^image\//.test(a.ContentType ?? "") })));
  const r = await ingestEmail({ business, from, fromName: p.FromFull?.Name ?? p.FromName, text, messageId: p.MessageID, at: p.Date ? new Date(p.Date) : undefined, kind: mailKind({ from, headers: p.Headers }), files });
  return r.stored || r.duplicate ? 1 : 0;
}

/**
 * What a letter is, from its sender and headers (conservative):
 *  - `skip`: a robot address (noreply, mailer-daemon, postmaster, bounces) or one of our own boxes: never stored;
 *  - `bulk`: a newsletter or an automatic reply (List-Unsubscribe / List-Id, Precedence bulk|list|junk, Auto-Submitted): stored quietly
 *    in the dialog of a client we already know, never creates a client or a request;
 *  - `normal`: a person wrote.
 */
export type MailKind = "normal" | "bulk" | "skip";
export function mailKind(p: { from: string; headers?: { Name: string; Value: string }[] | Map<string, unknown> | null; own?: Set<string> }): MailKind {
  const from = (p.from.toLowerCase().match(/[^<\s]+@[^>\s]+/)?.[0] ?? "").trim();
  if (!from) return "skip";
  if (p.own?.has(from)) return "skip";
  const local = from.split("@")[0];
  if (/^(no[-_.]?reply|do[-_.]?not[-_.]?reply|mailer[-_.]?daemon|postmaster|bounces?)([-+._].*)?$/.test(local)) return "skip";
  const get = (name: string): string => {
    const h = p.headers;
    if (!h) return "";
    if (h instanceof Map) { const v = h.get(name); return v == null ? "" : typeof v === "string" ? v : JSON.stringify(v); }
    return h.find((x) => x.Name.toLowerCase() === name)?.Value ?? "";
  };
  if (get("list-unsubscribe") || get("list-id")) return "bulk";
  if (/^(bulk|list|junk|auto_reply)$/i.test(get("precedence").trim())) return "bulk";
  const auto = get("auto-submitted").trim().toLowerCase();
  if (auto && auto !== "no" && auto !== "\"no\"") return "bulk";
  if (get("x-autoreply") || get("x-autorespond")) return "bulk";
  return "normal";
}

/**
 * One inbound letter into «Переписка» of the client (by the sender address). Shared by Postmark (`handleEmail`) and the connected
 * mailboxes (`lib/mail/inbound`). Dedupe by the message id (`em:<id>`). `quiet`: history, nothing reacts (see `ingestInbound`).
 */
export async function ingestEmail(p: {
  business: Business; from: string; fromName?: string | null; text: string; messageId: string; at?: Date; kind?: MailKind; quiet?: boolean;
  /** 0056: files of the letter (stored in the dialog after the letter itself). */
  files?: MediaSource[];
}): Promise<{ stored: boolean; duplicate?: boolean; reason?: "skip" | "bulk_unknown"; conversationId?: string; contactId?: string }> {
  const kind = p.kind ?? "normal";
  if (kind === "skip") return { stored: false, reason: "skip" };
  const email = (p.from.toLowerCase().match(/[^<\s]+@[^>\s]+/)?.[0] ?? p.from).trim().toLowerCase();
  let quiet = Boolean(p.quiet);
  if (kind === "bulk") {
    // a newsletter never creates a client: only into the dialog of someone already known
    const [known] = await db().select({ id: schema.contacts.id }).from(schema.contacts).where(and(eq(schema.contacts.email, email), sql`not (${schema.contacts.tags} ? 'demo')`)).limit(1);
    if (!known) return { stored: false, reason: "bulk_unknown" };
    quiet = true;
  }
  const r = await ingestInbound({
    business: p.business, channel: "email", threadId: email, contact: { email, name: p.fromName || undefined },
    text: p.text.slice(0, 8000), externalMessageId: `em:${p.messageId}`, at: p.at && !Number.isNaN(p.at.getTime()) ? p.at : undefined, quiet,
    attachments: pendingOf(p.files ?? []),
  });
  if (r.duplicate) return { stored: false, duplicate: true };
  if (p.files?.length && r.message) await attachInboundMedia({ messageId: r.message.id, conversationId: r.conversation.id, business: p.business, items: p.files, caption: p.text, transcribe: !quiet });
  return { stored: true, conversationId: r.conversation.id, contactId: r.contact.id };
}
