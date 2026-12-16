/**
 * WhatsApp provider abstraction (owner 16.12: «провайдер подключаемый»). Both providers speak the Cloud API message shape; only the
 * base URL and the auth header differ:
 *   - meta:      https://graph.facebook.com/{ver}/{phone_number_id}/messages · Authorization: Bearer <token>
 *   - 360dialog: https://waba-v2.360dialog.io/messages                       · D360-API-KEY: <key>
 * Media: upload (`/media`), info by id, download (360dialog serves Meta's lookaside URL through its own host with the same key).
 * Templates: Meta `/{waba_id}/message_templates`, 360dialog `/v1/configs/templates`. Nothing here decides to write to a client.
 */
import { env } from "../env";
import type { Business } from "../db/schema";
import { accountFor, accountToken, getAccount, type AccountRef, type WaProvider } from "./accounts";
import { callJson, channelsFetch, ProviderError } from "./http";

export const D360_BASE = "https://waba-v2.360dialog.io";
const graph = () => `https://graph.facebook.com/${env().META_GRAPH_VERSION}`;

export type WaConn = { provider: WaProvider; phoneId: string; token: string; wabaId: string | null; accountId: string | null; business: Business };

export async function waConnOf(a: AccountRef | null): Promise<WaConn | null> {
  if (!a || a.channel !== "whatsapp" || a.status === "off") return null;
  const token = await accountToken(a);
  if (!token) return null;
  return { provider: a.provider ?? "meta", phoneId: a.externalId, token, wabaId: a.meta?.wabaId ?? null, accountId: a.id, business: a.business };
}
export const waConnFor = async (business: Business) => waConnOf(await accountFor(business, "whatsapp"));
export const waConnForPhone = async (phoneId: string) => waConnOf(await getAccount("whatsapp", phoneId));

export function waHeaders(c: Pick<WaConn, "provider" | "token">): Record<string, string> {
  return c.provider === "360dialog" ? { "D360-API-KEY": c.token } : { Authorization: `Bearer ${c.token}` };
}
const messagesUrl = (c: WaConn) => (c.provider === "360dialog" ? `${D360_BASE}/messages` : `${graph()}/${encodeURIComponent(c.phoneId)}/messages`);
const mediaUrl = (c: WaConn) => (c.provider === "360dialog" ? `${D360_BASE}/media` : `${graph()}/${encodeURIComponent(c.phoneId)}/media`);

/** One message (any Cloud API body: text, image, document, audio, video, template). Returns the wamid. */
export async function waSend(c: WaConn, to: string, body: Record<string, unknown>): Promise<string> {
  const d = await callJson<{ messages?: { id: string }[] }>(messagesUrl(c), {
    method: "POST", headers: { ...waHeaders(c), "Content-Type": "application/json" }, secrets: [c.token],
    body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to, ...body }),
  });
  return d.messages?.[0]?.id ?? "";
}
export const waSendText = (c: WaConn, to: string, text: string) => waSend(c, to, { type: "text", text: { body: text, preview_url: false } });

export type WaMediaType = "image" | "document" | "audio" | "video";
/** The Cloud API type of a file: images jpeg/png, audio ogg/mp4/mpeg/aac/amr, video mp4, everything else a document. */
export function waTypeOf(mime: string): WaMediaType {
  if (mime === "image/jpeg" || mime === "image/png") return "image";
  if (/^audio\/(ogg|mp4|mpeg|aac|amr)$/.test(mime)) return "audio";
  if (mime === "video/mp4") return "video";
  return "document";
}

/** Upload bytes to the provider, returns the media id to send with. */
export async function waUpload(c: WaConn, buf: Buffer, mime: string, name: string): Promise<string> {
  const form = new FormData();
  form.append("messaging_product", "whatsapp");
  form.append("type", mime);
  form.append("file", new Blob([new Uint8Array(buf)], { type: mime }), name);
  const d = await callJson<{ id?: string }>(mediaUrl(c), { method: "POST", headers: waHeaders(c), body: form, secrets: [c.token], timeoutMs: 60_000 });
  if (!d.id) throw new ProviderError("WhatsApp не вернул id файла");
  return d.id;
}

export async function waSendMedia(c: WaConn, to: string, f: { buf: Buffer; mime: string; name: string; caption?: string }): Promise<string> {
  const type = waTypeOf(f.mime);
  const id = await waUpload(c, f.buf, f.mime, f.name);
  const media: Record<string, unknown> = { id };
  if (f.caption && type !== "audio") media.caption = f.caption.slice(0, 1024);
  if (type === "document") media.filename = f.name;
  return waSend(c, to, { type, [type]: media });
}

/** Bytes of an inbound media id (voice, photo, document): info → URL → bytes, with the same credentials. */
export async function waDownload(c: WaConn, mediaId: string, maxBytes: number): Promise<{ buf: Buffer; mime: string }> {
  const infoUrl = c.provider === "360dialog" ? `${D360_BASE}/${encodeURIComponent(mediaId)}` : `${graph()}/${encodeURIComponent(mediaId)}`;
  const info = await callJson<{ url?: string; mime_type?: string; file_size?: number }>(infoUrl, { headers: waHeaders(c), secrets: [c.token] });
  if (!info.url) throw new ProviderError("WhatsApp не дал ссылку на файл");
  if (info.file_size && info.file_size > maxBytes) throw new ProviderError("too_large");
  let url = info.url;
  // 360dialog: the lookaside URL is fetched through its own host with D360-API-KEY (their documented proxy)
  if (c.provider === "360dialog") url = url.replace(/^https:\/\/lookaside\.fbsbx\.com/, D360_BASE);
  const host = new URL(url).hostname;
  if (!/(^|\.)fbsbx\.com$|(^|\.)fbcdn\.net$|(^|\.)facebook\.com$|(^|\.)whatsapp\.net$|^waba-v2\.360dialog\.io$/.test(host)) throw new ProviderError("Чужой адрес файла WhatsApp");
  const res = await channelsFetch(url, { headers: waHeaders(c), signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new ProviderError(`HTTP ${res.status}`, res.status);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) throw new ProviderError("too_large");
  return { buf, mime: info.mime_type ?? res.headers.get("content-type") ?? "application/octet-stream" };
}

export type ProviderTemplate = { name: string; language: string; status: string; category: string; components: { type: string; format?: string; text?: string; buttons?: { type: string; text: string }[] }[] };

/** Templates of the number's WABA, as the provider has them (all statuses). */
export async function waListTemplates(c: WaConn): Promise<ProviderTemplate[]> {
  if (c.provider === "360dialog") {
    const d = await callJson<{ waba_templates?: ProviderTemplate[] }>(`${D360_BASE}/v1/configs/templates?limit=500`, { headers: waHeaders(c), secrets: [c.token] });
    return (d.waba_templates ?? []).map(normTemplate);
  }
  if (!c.wabaId) throw new ProviderError("Не указан WhatsApp Business Account ID: без него шаблоны Meta не получить");
  const out: ProviderTemplate[] = [];
  let url: string | null = `${graph()}/${encodeURIComponent(c.wabaId)}/message_templates?fields=name,language,status,category,components&limit=200`;
  for (let page = 0; url && page < 10; page++) {
    const d: { data?: ProviderTemplate[]; paging?: { next?: string } } = await callJson(url, { headers: waHeaders(c), secrets: [c.token] });
    out.push(...(d.data ?? []).map(normTemplate));
    url = d.paging?.next && d.paging.next.startsWith("https://graph.facebook.com/") ? d.paging.next : null;
  }
  return out;
}
const normTemplate = (t: ProviderTemplate): ProviderTemplate => ({ name: t.name, language: t.language, status: String(t.status ?? "").toUpperCase(), category: String(t.category ?? ""), components: t.components ?? [] });

/** Number of `{{n}}` variables in the BODY of a template. */
export function templateVars(components: ProviderTemplate["components"]): number {
  const body = components.find((x) => x.type.toUpperCase() === "BODY")?.text ?? "";
  const nums = [...body.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => Number(m[1]));
  return nums.length ? Math.max(...nums) : 0;
}
/** The body text with the variables filled (what the client will read). */
export function templateText(components: ProviderTemplate["components"], params: string[]): string {
  const body = components.find((x) => x.type.toUpperCase() === "BODY")?.text ?? "";
  return body.replace(/\{\{\s*(\d+)\s*\}\}/g, (m, n: string) => params[Number(n) - 1] ?? m);
}

export async function waSendTemplate(c: WaConn, to: string, t: { name: string; language: string; params: string[] }): Promise<string> {
  const components = t.params.length ? [{ type: "body", parameters: t.params.map((text) => ({ type: "text", text })) }] : [];
  return waSend(c, to, { type: "template", template: { name: t.name, language: { code: t.language }, ...(components.length ? { components } : {}) } });
}

export type WaCheck = { ok: boolean; display?: string | null; verifiedName?: string | null; qualityRating?: string | null; webhookOk: boolean | null; problem?: string };

/**
 * «Тест»: read calls only, nothing is sent to anybody. Meta: the number (display phone, name, quality) and whether the app is
 * subscribed to the WABA webhooks. 360dialog: the webhook URL configured for the key must be ours.
 */
export async function waCheck(c: WaConn, expectedWebhook: string): Promise<WaCheck> {
  try {
    if (c.provider === "360dialog") {
      const d = await callJson<{ url?: string }>(`${D360_BASE}/v1/configs/webhook`, { headers: waHeaders(c), secrets: [c.token] });
      const webhookOk = Boolean(d.url && d.url.split("?")[0] === expectedWebhook.split("?")[0]);
      return { ok: webhookOk, webhookOk, ...(webhookOk ? {} : { problem: "webhook" }) };
    }
    const n = await callJson<{ display_phone_number?: string; verified_name?: string; quality_rating?: string }>(
      `${graph()}/${encodeURIComponent(c.phoneId)}?fields=display_phone_number,verified_name,quality_rating`, { headers: waHeaders(c), secrets: [c.token] });
    let webhookOk: boolean | null = null;
    if (c.wabaId) {
      const s = await callJson<{ data?: unknown[] }>(`${graph()}/${encodeURIComponent(c.wabaId)}/subscribed_apps`, { headers: waHeaders(c), secrets: [c.token] });
      webhookOk = (s.data ?? []).length > 0;
    }
    return { ok: webhookOk !== false, display: n.display_phone_number ?? null, verifiedName: n.verified_name ?? null, qualityRating: n.quality_rating ?? null, webhookOk, ...(webhookOk === false ? { problem: "webhook" } : {}) };
  } catch (e) {
    return { ok: false, webhookOk: null, problem: e instanceof ProviderError && (e.status === 401 || e.status === 403 || e.code === 190) ? "token" : (e as Error).message.slice(0, 200) };
  }
}
