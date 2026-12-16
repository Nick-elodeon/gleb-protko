/**
 * Files of client messages (photos, voice notes, PDF, documents) in every channel. The bytes go to the existing private storage
 * (`assets`, visibility private, key `att/…`) and are linked to the conversation (`attachments`, entity `conversation`): served only
 * by `/api/attachments/<id>` after login and can(), with `nosniff`, a sandbox CSP and «download» for everything but jpeg/png/webp —
 * nothing a client sends ever runs in the panel.
 *
 *  - allow-list by the file's own bytes (`validateUpload`) plus audio formats of messengers (mp3, aac, amr) kept as download-only;
 *  - size: 25 MB (video 100 MB) — bigger files are refused and the message says so;
 *  - dedupe: the same bytes in the same dialog are stored once (sha256);
 *  - provider URLs (Instagram, Messenger) expire: they are downloaded at once, only from Meta's CDN hosts, https only;
 *  - voice notes get a transcript through the existing speech-to-text helper (`lib/stt.ts`), when it is configured; otherwise
 *    `assets.transcript` stays null (no new vendor).
 */
import { createHash } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business, MessageAttachment } from "../db/schema";
import { putObject } from "../storage";
import { attachmentKey } from "../files/keys";
import { sniff, MB, type Detected } from "../files/validate";
import { emit, mutate, withTx, type Actor } from "../mutate";
import { channelsFetch } from "./http";

export const MEDIA_LIMIT = 25 * MB;
export const MEDIA_LIMIT_VIDEO = 100 * MB;

/** Audio of messengers that the general allow-list does not know: stored privately, served only as a download. */
function sniffAudio(b: Buffer): Detected | null {
  // MP3: ID3 tag or an MPEG audio frame sync
  if ((b.length >= 3 && b.subarray(0, 3).toString("latin1") === "ID3") || (b.length >= 2 && b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && (b[1] & 0x06) !== 0)) {
    // ADTS AAC has layer bits 00 and the MPEG-4 flag
    if ((b[1] & 0x06) === 0) return { type: "aac", mime: "audio/aac", ext: "aac", kind: "audio", inline: false };
    return { type: "mp3", mime: "audio/mpeg", ext: "mp3", kind: "audio", inline: false };
  }
  if (b.length >= 2 && b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return { type: "aac", mime: "audio/aac", ext: "aac", kind: "audio", inline: false };
  if (b.length >= 6 && b.subarray(0, 6).toString("latin1") === "#!AMR\n") return { type: "amr", mime: "audio/amr", ext: "amr", kind: "audio", inline: false };
  return null;
}

const FORBIDDEN_NAME = /\.(svg|svgz|html?|xhtml|xml|xsl|js|mjs|php|exe|bat|cmd|sh|ps1|vbs|jar|msi|scr|apk|dmg)$/i;

/** What a file of a client really is, or the reason it is refused (text for the person). Never trusts the name or the given type. */
export function detectMedia(buf: Buffer, name = ""): { ok: true; d: Detected } | { ok: false; reason: string } {
  if (!buf.length) return { ok: false, reason: "пустой файл" };
  if (FORBIDDEN_NAME.test(name)) return { ok: false, reason: "такие файлы не принимаются (скрипты, разметка)" };
  const d = sniff(buf, name) ?? sniffAudio(buf);
  if (!d) return { ok: false, reason: "формат не поддерживается" };
  const limit = d.kind === "video" ? MEDIA_LIMIT_VIDEO : MEDIA_LIMIT;
  if (buf.length > limit) return { ok: false, reason: `больше ${Math.round(limit / MB)} МБ` };
  return { ok: true, d };
}

export type StoredFile = { attachmentId: string; assetId: string; mime: string; kind: Detected["kind"]; bytes: number; name: string; duplicate: boolean };

/**
 * Store one file of a dialog. The same bytes already in this dialog → the existing attachment (no second copy). Throws an Error with a
 * text for the person when the file is refused.
 */
export async function storeDialogFile(p: { buf: Buffer; name?: string | null; conversationId: string; business: Business; actor: Actor; source?: string }): Promise<StoredFile> {
  const det = detectMedia(p.buf, p.name ?? "");
  if (!det.ok) throw new MediaRefused(det.reason);
  const d = det.d;
  const sha256 = createHash("sha256").update(p.buf).digest("hex");
  const name = (p.name?.trim() || `file.${d.ext}`).slice(0, 200);
  const [dup] = await db().select({ att: schema.attachments.id, asset: schema.assets.id }).from(schema.attachments)
    .innerJoin(schema.assets, eq(schema.assets.id, schema.attachments.assetId))
    .where(and(eq(schema.attachments.entityType, "conversation"), eq(schema.attachments.entityId, p.conversationId), eq(schema.assets.sha256, sha256), isNull(schema.attachments.deletedAt), isNull(schema.assets.deletedAt)))
    .limit(1);
  if (dup) return { attachmentId: dup.att, assetId: dup.asset, mime: d.mime, kind: d.kind, bytes: p.buf.length, name, duplicate: true };
  const key = attachmentKey(d.ext);
  await putObject(key, p.buf, d.mime);
  return withTx(async (tx) => {
    const [asset] = await tx.insert(schema.assets).values({
      kind: d.kind, storageKey: key, mime: d.mime, bytes: p.buf.length, source: p.source ?? "channel", originalName: name,
      createdBy: p.actor.kind === "user" ? p.actor.id ?? null : null, visibility: "private", sha256, dataClass: "C2",
    }).returning();
    const [att] = await tx.insert(schema.attachments).values({
      assetId: asset.id, entityType: "conversation", entityId: p.conversationId, tag: "chat", label: name,
      createdBy: p.actor.kind === "user" ? p.actor.id ?? null : null,
    }).returning();
    await mutate(tx, { entityType: "attachment", entityId: att.id, action: "create", actor: p.actor, changes: { assetId: [null, asset.id] } });
    await emit(tx, "attachment.added", { data: { attachmentId: att.id, tag: "chat" }, entity: { type: "conversation", id: p.conversationId }, business: p.business, actor: p.actor });
    return { attachmentId: att.id, assetId: asset.id, mime: d.mime, kind: d.kind, bytes: p.buf.length, name, duplicate: false };
  });
}

export class MediaRefused extends Error { constructor(m: string) { super(m); this.name = "MediaRefused"; } }

/** Hosts a provider file URL may come from (Instagram / Messenger CDN). Anything else is not fetched. */
const MEDIA_HOSTS = /(^|\.)(fbcdn\.net|fbsbx\.com|cdninstagram\.com|instagram\.com|facebook\.com|telegram\.org)$/i;

/** Download a provider URL right away (they expire), bounded by size and time. */
export async function downloadUrl(url: string, opts: { headers?: Record<string, string>; maxBytes?: number; allowHosts?: RegExp } = {}): Promise<{ buf: Buffer; mime: string | null }> {
  const u = new URL(url);
  if (u.protocol !== "https:") throw new Error("только https");
  if (!(opts.allowHosts ?? MEDIA_HOSTS).test(u.hostname)) throw new Error("чужой адрес файла");
  const res = await channelsFetch(u.toString(), { headers: opts.headers, redirect: "follow", signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const max = opts.maxBytes ?? MEDIA_LIMIT_VIDEO;
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > max) throw new MediaRefused(`больше ${Math.round(max / MB)} МБ`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > max) throw new MediaRefused(`больше ${Math.round(max / MB)} МБ`);
  return { buf, mime: res.headers.get("content-type") };
}

/** One file of an inbound message, fetched lazily (after the message itself is safely stored). */
export type MediaSource = {
  kind: NonNullable<MessageAttachment["kind"]>; mime?: string; name?: string; durationSec?: number | null;
  fetch: () => Promise<{ buf: Buffer; mime?: string | null; name?: string | null }>;
};

/** Placeholders stored with the message before the files arrive (the preview reads «Вложение»). */
export const pendingOf = (items: MediaSource[]): MessageAttachment[] =>
  items.map((m) => ({ url: "", mime: m.mime ?? "", name: m.name, kind: m.kind, durationSec: m.durationSec ?? null, pending: true }));

const KIND_PREVIEW: Record<NonNullable<MessageAttachment["kind"]>, string> = { image: "Фото", sticker: "Стикер", voice: "Голосовое", audio: "Аудио", video: "Видео", document: "Файл" };
export function mediaPreview(list: MessageAttachment[]): string {
  if (!list.length) return "";
  const first = list[0];
  const label = KIND_PREVIEW[first.kind ?? "document"];
  if (first.kind === "voice" && first.durationSec) return `${label} · ${Math.floor(first.durationSec / 60)}:${String(Math.round(first.durationSec % 60)).padStart(2, "0")}`;
  if (list.length > 1 && list.every((x) => x.kind === "image")) return `${list.length} фото`;
  return first.kind === "document" && first.name ? `${label}: ${first.name}` : label;
}

/**
 * Download and store the files of a stored inbound message; the message keeps a line per file (stored, or `failed` with the reason).
 * Voice notes are transcribed after (not awaited by the webhook). Never throws: the message is already safe.
 */
export async function attachInboundMedia(p: { messageId: string; conversationId: string; business: Business; items: MediaSource[]; caption?: string; transcribe?: boolean }): Promise<MessageAttachment[]> {
  const out: MessageAttachment[] = [];
  const voices: string[] = [];
  for (const it of p.items) {
    try {
      const f = await it.fetch();
      const s = await storeDialogFile({ buf: f.buf, name: f.name ?? it.name ?? null, conversationId: p.conversationId, business: p.business, actor: { kind: "integration" } });
      const kind = it.kind === "voice" || it.kind === "sticker" ? it.kind : s.kind === "image" ? "image" : s.kind === "audio" ? "audio" : s.kind === "video" ? "video" : "document";
      out.push({ url: `/api/attachments/${s.attachmentId}`, mime: s.mime, name: s.name, attachmentId: s.attachmentId, assetId: s.assetId, kind, bytes: s.bytes, durationSec: it.durationSec ?? null });
      if (kind === "voice" || kind === "audio") voices.push(s.assetId);
    } catch (e) {
      const reason = e instanceof MediaRefused ? e.message : "не удалось скачать";
      if (!(e instanceof MediaRefused)) console.error("[channels] media", (e as Error).message?.slice(0, 200));
      out.push({ url: "", mime: it.mime ?? "", name: it.name, kind: it.kind, durationSec: it.durationSec ?? null, failed: reason });
    }
  }
  await db().update(schema.messages).set({ attachments: out }).where(eq(schema.messages.id, p.messageId));
  const preview = (p.caption?.trim() || mediaPreview(out)).slice(0, 140);
  // the dialog line says what came («Голосовое · 0:42», «2 фото»), unless a newer message already moved it
  const [m] = await db().select({ at: schema.messages.createdAt }).from(schema.messages).where(eq(schema.messages.id, p.messageId));
  if (m && preview) await db().update(schema.conversations).set({ lastPreview: preview }).where(and(eq(schema.conversations.id, p.conversationId), eq(schema.conversations.lastMessageAt, m.at)));
  if (p.transcribe !== false) for (const id of voices) void transcribeAsset(id, p.business).catch((e) => console.error("[channels] transcript", (e as Error).message?.slice(0, 200)));
  return out;
}

/**
 * Transcript of a voice note into `assets.transcript` with the existing speech-to-text (`lib/stt.ts`): none configured, or Polar audio
 * not allowed to the cloud → stays null (the thread shows the player only). No new vendor here.
 */
export async function transcribeAsset(assetId: string, business: Business): Promise<string | null> {
  const [a] = await db().select().from(schema.assets).where(eq(schema.assets.id, assetId));
  if (!a || a.transcript) return a?.transcript ?? null;
  const { getObject } = await import("../storage");
  const { transcribe } = await import("../stt");
  const buf = await getObject(a.storageKey);
  const text = await transcribe(buf, a.originalName ?? `voice.${a.storageKey.split(".").pop()}`, a.mime, { business, seconds: a.durationSec ?? null });
  if (text?.trim()) await db().update(schema.assets).set({ transcript: text.trim().slice(0, 8000) }).where(eq(schema.assets.id, assetId));
  return text?.trim() || null;
}

/** Media of messages for the thread: the stored attachments with the transcript of voice notes. */
export type MediaView = { url: string | null; mime: string; name: string | null; kind: NonNullable<MessageAttachment["kind"]>; bytes: number | null; durationSec: number | null; transcript: string | null; failed: string | null; pending: boolean };

export async function mediaViews(rows: { id: string; attachments: MessageAttachment[] }[]): Promise<Record<string, MediaView[]>> {
  const ids = [...new Set(rows.flatMap((r) => r.attachments.map((a) => a.assetId).filter((x): x is string => Boolean(x))))];
  const tr = new Map<string, string | null>();
  if (ids.length) {
    const { inArray } = await import("drizzle-orm");
    for (const a of await db().select({ id: schema.assets.id, t: schema.assets.transcript }).from(schema.assets).where(inArray(schema.assets.id, ids))) tr.set(a.id, a.t);
  }
  const out: Record<string, MediaView[]> = {};
  for (const r of rows) {
    if (!r.attachments?.length) continue;
    out[r.id] = r.attachments.map((a) => ({
      url: a.url || null, mime: a.mime, name: a.name ?? null,
      kind: a.kind ?? (a.mime.startsWith("image") ? "image" : a.mime.startsWith("audio") ? "audio" : a.mime.startsWith("video") ? "video" : "document"),
      bytes: a.bytes ?? null, durationSec: a.durationSec ?? null, transcript: a.assetId ? tr.get(a.assetId) ?? null : null,
      failed: a.failed ?? null, pending: Boolean(a.pending),
    }));
  }
  return out;
}
