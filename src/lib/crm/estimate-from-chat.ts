/**
 * «Сделать смету из переписки» (16.12): черновик сметы HomeStory из сообщений клиента — тот же разбор, что «Описание → смета»
 * (`parseToDoc`: ИИ, при недоступности — простой разбор), клиент и заявка привязаны, фото окна из переписки — фото сметы
 * (как «Прикрепить фото» помощника). Ничего не отправляется: человек проверяет смету в редакторе и сам отправляет.
 */
import { and, asc, eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { Session } from "../auth";
import { userActor } from "../mutate";
import { NotFound, UserError } from "./errors";
import { leadOfConversation } from "./leads";

/** Хосты, откуда приходят фото клиентов (Meta / WhatsApp CDN). Другие ссылки не скачиваются. */
const PHOTO_HOSTS = /(^|\.)(fbcdn\.net|cdninstagram\.com|fbsbx\.com|whatsapp\.net)$/i;
const MAX_PHOTOS = 5, MAX_BYTES = 8 * 1024 * 1024;

type Fetch = typeof fetch;
let fetchImpl: Fetch = (...a) => fetch(...a);
export function setChatPhotoFetch(f: Fetch | null) { fetchImpl = f ?? ((...a) => fetch(...a)); }

async function photoBytes(url: string): Promise<Buffer | null> {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== "https:" || !PHOTO_HOSTS.test(u.hostname)) return null;
  try {
    const r = await fetchImpl(u.toString(), { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    return buf.length && buf.length <= MAX_BYTES ? buf : null;
  } catch { return null; }
}

/** 0056: a photo the panel already stored (WhatsApp / IG / Messenger / Telegram / mail files → `assets`): bytes from the storage. */
async function storedPhoto(assetId: string): Promise<Buffer | null> {
  try {
    const [a] = await db().select({ key: schema.assets.storageKey, bytes: schema.assets.bytes }).from(schema.assets).where(eq(schema.assets.id, assetId));
    if (!a || (a.bytes ?? 0) > MAX_BYTES) return null;
    const { getObject } = await import("../storage");
    const buf = await getObject(a.key);
    return buf.length && buf.length <= MAX_BYTES ? buf : null;
  } catch { return null; }
}

export type ChatEstimate = { estimateId: string; positions: number; photos: number; mode: string | null };

export async function estimateFromConversation(conversationId: string, s: Session): Promise<ChatEstimate> {
  const [conv] = await db().select().from(schema.conversations).where(eq(schema.conversations.id, conversationId));
  if (!conv) throw new NotFound("Диалог не найден");
  if (conv.business !== "homestory") throw new UserError("Смета из переписки — только для HomeStory.", 422);
  const msgs = await db().select().from(schema.messages).where(and(eq(schema.messages.conversationId, conv.id), eq(schema.messages.direction, "in"))).orderBy(asc(schema.messages.createdAt)).limit(60);
  const text = msgs.map((m) => m.text.trim()).filter((x) => x && !/^\[[a-z_]+\]$/i.test(x)).join("\n").slice(-6000);
  const { calcContext, createEstimate } = await import("../estimates/service");
  const { parseToDoc } = await import("../estimates/parse");
  const { newDoc } = await import("../estimates/blank");
  const { rules, catalog } = await calcContext();
  let doc = newDoc({}, rules);
  let parse: Awaited<ReturnType<typeof parseToDoc>> | null = null;
  if (text.length >= 3) {
    parse = await parseToDoc(text, { rules, catalog, actor: userActor(s.userId) });
    doc = parse.doc;
  }
  const lead = await leadOfConversation(conv.id);
  const e = await createEstimate({ doc, source: text ? "text" : "manual", sourceText: text, contactId: conv.contactId, dealId: lead?.dealId ?? null }, { id: s.userId });
  if (parse && text) {
    const { captureDraft } = await import("../estimates/learn");
    await captureDraft(e.id, { sourceText: text, doc: e.doc, lessonIds: parse.lessonIds }).catch((err) => console.error("[estimate-learn] capture", (err as Error).message));
  }
  let photos = 0;
  const { storeEstimateImage } = await import("../estimates/assistant");
  for (const a of msgs.flatMap((m) => m.attachments).filter((x) => !x.failed && !x.pending && (/^image/i.test(x.mime) || x.mime === "image" || x.kind === "image"))) {
    if (photos >= MAX_PHOTOS) break;
    const buf = a.assetId ? await storedPhoto(a.assetId) : await photoBytes(a.url);
    if (!buf) continue;
    try { await storeEstimateImage(e.id, { buf, name: a.name ?? "photo.jpg", mime: a.mime.includes("/") ? a.mime : "image/jpeg" }, s.userId); photos++; } catch { /* not an image: skip */ }
  }
  return { estimateId: e.id, positions: parse?.positions ?? 0, photos, mode: parse?.mode ?? null };
}
