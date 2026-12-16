import { env } from "../env";
import { setChannelsFetch } from "../channels/http";
import type { Business, Contact, Conversation } from "../db/schema";

/**
 * Outbound adapters for the unified inbox. Each returns the provider message id,
 * or throws ChannelError. A channel that is not configured throws `notConfigured`.
 */
export class ChannelError extends Error {
  constructor(message: string, public notConfigured = false, public windowClosed = false) { super(message); }
}

type FetchLike = typeof fetch;
let fetchImpl: FetchLike = (...a) => fetch(...a);
/** Tests: one fake for every outgoing provider call (also the WhatsApp / Messenger adapters of `lib/channels`). */
export function setChannelFetch(f: FetchLike) { fetchImpl = f; setChannelsFetch(f); }

const up = (b: Business) => (b === "polar" ? "POLAR" : "HOMESTORY") as "POLAR" | "HOMESTORY";

async function call(url: string, init: RequestInit) {
  const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(20_000) });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown> & { error?: { message?: string; code?: number } };
  if (!res.ok || data.error) {
    const code = data.error?.code;
    // 131047 (WA) / 10 (IG): outside the 24h customer-service window
    throw new ChannelError(data.error?.message ?? `HTTP ${res.status}`, false, code === 131047 || code === 10);
  }
  return data;
}

export async function sendOut(conv: Pick<Conversation, "business" | "channel" | "externalId"> & { windowEndsAt?: Date | null }, contact: Pick<Contact, "email" | "name">, text: string): Promise<string> {
  const e = env();
  const B = up(conv.business);
  const v = e.META_GRAPH_VERSION;
  switch (conv.channel) {
    case "whatsapp": {
      // 0056: the number of the business in «Каналы» (Meta Cloud API or 360dialog), env as before
      const { whatsappSendText } = await import("../channels/outbound");
      return whatsappSendText(conv.business, conv.externalId, text);
    }
    case "messenger": {
      const { messengerSendText } = await import("../channels/outbound");
      return messengerSendText(conv, text);
    }
    case "instagram": {
      // 0056: an Instagram account picked in «Каналы» after «Войти через Meta» answers with its Page token
      const { instagramSendViaPage } = await import("../channels/outbound");
      const viaPage = await instagramSendViaPage(conv.business, conv.externalId, { text });
      if (viaPage !== null) return viaPage;
      const token = e[`IG_INBOX_TOKEN_${B}`];
      const igId = e[`IG_INBOX_ID_${B}`] ?? "me";
      if (!token) throw new ChannelError("Instagram Direct не подключён", true);
      const d = await call(`https://graph.instagram.com/${v}/${igId}/messages`, {
        method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ recipient: { id: conv.externalId }, message: { text } }),
      }) as { message_id?: string };
      return d.message_id ?? "";
    }
    case "telegram": {
      const token = e[`TG_CLIENT_BOT_${B}`];
      if (!token) throw new ChannelError("Telegram-бот для клиентов не подключён", true);
      const d = await call(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: conv.externalId, text }),
      }) as { result?: { message_id: number } };
      return String(d.result?.message_id ?? "");
    }
    case "email": {
      // a connected box of the business (Gmail / Google Workspace, SMTP) goes first; without one — Postmark as before
      const { sendViaMailbox, MailSendError } = await import("../mail/outbound");
      try {
        const id = await sendViaMailbox(conv, contact, text);
        if (id !== null) return id;
      } catch (err) {
        if (err instanceof MailSendError) throw new ChannelError(err.message);
        throw err;
      }
      const from = e[`EMAIL_FROM_${B}`];
      if (!e.POSTMARK_TOKEN || !from) throw new ChannelError("Почта не подключена", true);
      if (!contact.email) throw new ChannelError("У клиента нет email");
      const d = await call("https://api.postmarkapp.com/email", {
        method: "POST", headers: { "X-Postmark-Server-Token": e.POSTMARK_TOKEN, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ From: from, To: contact.email, Subject: conv.business === "polar" ? "Polar Recovery Club" : "HomeStory", TextBody: text, MessageStream: "outbound" }),
      }) as { MessageID?: string };
      return d.MessageID ?? "";
    }
    default:
      throw new ChannelError("Этот канал только для чтения", true);
  }
}

/**
 * Is the channel ready to send for the business. E-mail: a working connected box of the business, or Postmark. Every caller uses this
 * one (the sync `channelConfigured` sees only the server settings and is kept for code that already knows the boxes).
 */
export async function channelReady(business: Business, channel: Conversation["channel"]): Promise<boolean> {
  if (channel === "email") {
    const { mailboxReady } = await import("../mail/creds");
    if (await mailboxReady(business)) return true;
  }
  if (channel === "whatsapp" || channel === "messenger" || channel === "instagram") {
    const { channelAccountReady } = await import("../channels/outbound");
    if (await channelAccountReady(business, channel).catch(() => false)) return true;
  }
  return channelConfigured(business, channel);
}

/** The businesses with a working connected box (for the sync check below inside a loop). */
export async function mailboxBusinesses(): Promise<Partial<Record<Business, boolean>>> {
  const { mailboxReady } = await import("../mail/creds");
  const [polar, homestory] = await Promise.all([mailboxReady("polar"), mailboxReady("homestory")]);
  return { polar, homestory };
}

/** Server settings only, plus `mail` — the result of `mailboxBusinesses()` when the caller has it. Prefer `channelReady`. */
export function channelConfigured(business: Business, channel: Conversation["channel"], mail?: Partial<Record<Business, boolean>>) {
  if (channel === "email" && mail?.[business]) return true;
  const e = env();
  const B = up(business);
  switch (channel) {
    case "whatsapp": return Boolean(e.WHATSAPP_TOKEN && e[`WHATSAPP_PHONE_ID_${B}`]);
    case "instagram": return Boolean(e[`IG_INBOX_TOKEN_${B}`]);
    case "telegram": return Boolean(e[`TG_CLIENT_BOT_${B}`]);
    case "email": return Boolean(e.POSTMARK_TOKEN && e[`EMAIL_FROM_${B}`]);
    default: return false;
  }
}

/**
 * Send an approved WhatsApp template from the business number to any phone (no dialog, no 24-hour window): the system messages of the
 * panel itself, e.g. the team invitation (`team_invite`, lib/team/invite-send). Uses the number of «Каналы» (Meta Cloud API or
 * 360dialog, `lib/channels/whatsapp`). Throws ChannelError when the number is not connected, the template is not approved by Meta
 * (the caller falls back to a wa.me link) or a variable is empty. Returns the provider message id.
 */
export async function sendWhatsAppTemplate(business: Business, to: string, templateName: string, vars: string[], opts: { language?: string } = {}): Promise<string> {
  const { approvedTemplates } = await import("../channels/outbound");
  const { waConnFor, waSendTemplate } = await import("../channels/whatsapp");
  const phone = to.replace(/[^\d]/g, "");
  if (phone.length < 8) throw new ChannelError("Неверный номер WhatsApp");
  const c = await waConnFor(business);
  if (!c) throw new ChannelError("WhatsApp не подключён в «Каналах»", true);
  const { templates } = await approvedTemplates(business);
  const same = templates.filter((t) => t.name === templateName);
  const tpl = same.find((t) => opts.language && t.language.toLowerCase().startsWith(opts.language.toLowerCase())) ?? same[0];
  if (!tpl) throw new ChannelError(`Шаблон «${templateName}» ещё не одобрен Meta`, true);
  const params = vars.slice(0, tpl.vars).map((v) => v.trim());
  if (params.length < tpl.vars || params.some((v) => !v)) throw new ChannelError(`Шаблон «${templateName}»: заполните все поля (${tpl.vars})`);
  return waSendTemplate(c, phone, { name: tpl.name, language: tpl.language, params });
}
