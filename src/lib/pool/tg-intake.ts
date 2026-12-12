/**
 * Bot intake of the pool (M1-6). Registers what a Telegram message brings and starts the fetch:
 *  - photo / video / video note / image-video-audio document → one `material_source_files` row each (idempotent by `file_unique_id`), grouped in a batch;
 *  - caption → note of the material (and of the shoot); album → shoot (13: keyboard bound to the batch);
 *  - a forward → `rights=third_party`, author = the source channel / person (the owner confirms the rights later);
 *  - voice / text with `#материал`, `#заметка`, `#идея` → a voice / text material.
 * Small files (≤ 20 MB) are processed inline, large ones go to the queue (the own Bot API server, up to 2 GB).
 */
import { eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { TgFile, TgMessage } from "../tgpult/types";
import { enqueue, Q } from "../queue";
import * as tgm from "../telegram";
import { textHasSpecialCategory } from "../ai/classes";
import { mutate, userActor, withTx } from "../mutate";
import { BATCH_PROMPT, claimPrompt, defaultBusinessFor, resolveCollection, setCollectionNote, setPromptMessage } from "./collections";
import { processSourceFile, type TgFileMeta } from "./tg-fetch";
import { HEIC_HINT } from "./heic";

/** Over the cloud limit but within the own server's: the worker fetches it. Over the real limit: refused inline (cheap, no download). */
const isBig = (size?: number) => (size ?? 0) > tgm.CLOUD_DOWNLOAD_LIMIT && (size ?? 0) <= tgm.maxDownloadBytes();

export type IntakeUser = { id: string | null; businesses?: readonly Business[] | null } | null;
// `\b` does not work for Cyrillic without the `u` flag: an explicit boundary instead.
export const MATERIAL_TAG = /^\s*#(материал|заметка|идея|material|note)(?=$|[\s:.,-])[:\s.,-]*/iu;

type Item = { file: TgFile; mime: string; name: string; compressed: boolean };

export function forwardOf(m: TgMessage): { label: string } | null {
  const o = m.forward_origin;
  if (o) {
    const label = o.sender_chat?.title ?? o.chat?.title ?? o.sender_user_name
      ?? [o.sender_user?.first_name, o.sender_user?.last_name].filter(Boolean).join(" ") ?? "";
    return { label: label || o.sender_user?.username || "пересланное" };
  }
  if (m.forward_date || m.forward_from || m.forward_from_chat || m.forward_sender_name) {
    return { label: m.forward_from_chat?.title ?? m.forward_sender_name ?? [m.forward_from?.first_name, m.forward_from?.last_name].filter(Boolean).join(" ") ?? "пересланное" };
  }
  return null;
}

export function poolItems(m: TgMessage): Item[] {
  const out: Item[] = [];
  if (m.photo?.length) out.push({ file: m.photo[m.photo.length - 1], mime: "image/jpeg", name: "photo.jpg", compressed: true });
  if (m.video) out.push({ file: m.video, mime: m.video.mime_type ?? "video/mp4", name: m.video.file_name ?? "video.mp4", compressed: false });
  if (m.video_note) out.push({ file: m.video_note, mime: "video/mp4", name: "note.mp4", compressed: false });
  const d = m.document;
  // A voice note / audio with `#материал` in the caption is a voice material (otherwise a voice is a command to Jarvis).
  const v = m.voice ?? m.audio;
  if (v && MATERIAL_TAG.test(m.caption ?? "")) out.push({ file: v, mime: v.mime_type ?? "audio/ogg", name: v.file_name ?? "voice.ogg", compressed: false });
  if (d && /^(image|video|audio)\//.test(d.mime_type ?? "")) out.push({ file: d, mime: d.mime_type!, name: d.file_name ?? "file", compressed: false });
  return out;
}

/** True when the message carries something the pool takes (files of the pool kinds). */
export const hasPoolMedia = (m: TgMessage) => poolItems(m).length > 0;

export type IntakeResult = { handled: boolean; collectionId?: string; duplicates?: number };

/** The team group (tg-groups.ts): the brand is known or asked with buttons, replies go to the same topic as a reply. */
export type GroupIntake = { business: Business | null; reply: Record<string, unknown>; who: string };

export async function intakeMedia(m: TgMessage, chatId: string, user: IntakeUser, group?: GroupIntake): Promise<IntakeResult> {
  const items = poolItems(m);
  if (!items.length) return { handled: false };
  const fwd = forwardOf(m);
  const caption = (m.caption ?? "").replace(MATERIAL_TAG, "").trim() || null;
  const coll = await resolveCollection({ chatId, messageId: m.message_id, mediaGroupId: m.media_group_id ?? null, userId: user?.id ?? null });
  await setCollectionNote(coll.id, caption);
  const business = group ? group.business : await defaultBusinessFor(user?.businesses);
  const S = schema.materialSourceFiles;
  let dups = 0;
  const ids: { id: string; big: boolean }[] = [];
  for (const it of items) {
    const externalId = it.file.file_unique_id ?? `fid:${it.file.file_id}`;
    const meta: TgFileMeta = {
      caption, date: m.date ?? null, userId: user?.id ?? null, business, mime: it.mime, name: it.name,
      ...(fwd ? { rights: "third_party" as const, authorKind: "external" as const, authorLabel: fwd.label } : { rights: "own" as const, authorKind: "owner" as const }),
    };
    const [row] = await db().insert(S).values({
      sourceKind: "telegram", externalId, name: it.name, mime: it.mime, size: it.file.file_size ?? null, chatId, messageId: m.message_id,
      collectionId: coll.id, fileId: it.file.file_id, compressed: it.compressed, meta: meta as Record<string, unknown>,
    }).onConflictDoNothing().returning();
    if (!row) {
      // Seen before: a finished one is a duplicate; a failed one gets one more try (a new file_id, the same file).
      const [ex] = await db().select().from(S).where(eq(S.externalId, externalId));
      // … and a finished one whose stored original was lost (owner 12.12, «пришлите заново») is fetched again: ingest puts the bytes back
      const lost = !!ex?.materialId && (ex.state === "live" || ex.state === "duplicate") && await (await import("./originals")).needsRestore(ex.materialId).catch(() => false);
      if (ex && (ex.state === "failed" || ex.state === "skipped" || lost)) {
        await db().update(S).set({ state: "queued", fileId: it.file.file_id, collectionId: coll.id, chatId, meta: meta as Record<string, unknown>, attempts: 0, skipReason: null }).where(eq(S.id, ex.id));
        ids.push({ id: ex.id, big: isBig(it.file.file_size) });
      } else dups++;
      continue;
    }
    ids.push({ id: row.id, big: isBig(it.file.file_size) });
  }
  if (group) {
    if (await claimPrompt(coll.id)) {
      const { brandButtons, BRAND_LABEL } = await import("./tg-groups");
      const text = business
        ? `✅ ${tgm.escapeHtml(group.who)}: в материалы <b>${BRAND_LABEL[business]}</b>.`
        : `✅ ${tgm.escapeHtml(group.who)}: получил. Для какого бренда?`;
      const sent = await tgm.sendText(chatId, text, business ? undefined : brandButtons(coll.id), group.reply).catch((e) => { console.error("[intake:group]", (e as Error).message); return null; }) as { message_id?: number } | null;
      if (sent?.message_id) await setPromptMessage(coll.id, sent.message_id);
    }
  } else if (await claimPrompt(coll.id)) {
    const hint = items.some((i) => i.compressed) ? "\n<i>Фото «как файл» сохранят исходное качество.</i>" : "";
    // No buttons: whose it is, people in frame and the format are decided in the panel (Контент → Пул).
    const sent = await tgm.sendText(chatId, `${BATCH_PROMPT}${fwd ? `\n<i>Пересылка: ${tgm.escapeHtml(fwd.label)}. Права не подтверждены, решит владелец.</i>` : ""}${hint}`).catch(() => null) as { message_id?: number } | null;
    if (sent?.message_id) await setPromptMessage(coll.id, sent.message_id);
  }
  for (const r of ids) {
    if (r.big) await enqueue(Q.tgFetch, { sourceFileId: r.id }).catch((e) => console.error("[intake] enqueue", e));
    else await processSourceFile(r.id).catch((e) => console.error("[intake] fetch", (e as Error).message));
  }
  return { handled: true, collectionId: coll.id, duplicates: dups };
}

/** A text material: `#материал текст`, `#заметка …`, or a forwarded text. Returns the id or null when the message is not one. */
export async function intakeText(m: TgMessage, chatId: string, user: IntakeUser, group?: GroupIntake): Promise<string | null> {
  const raw = m.text?.trim() ?? "";
  const fwd = forwardOf(m);
  const tagged = MATERIAL_TAG.test(raw);
  if (!raw || (!tagged && !fwd) || raw.startsWith("/")) return null;
  const body = raw.replace(MATERIAL_TAG, "").trim();
  if (!body) return null;
  const business = group ? group.business : await defaultBusinessFor(user?.businesses);
  const id = await withTx(async (tx) => {
    const [x] = await tx.insert(schema.materialItems).values({
      kind: "text", business, body, note: null, title: body.split("\n")[0].slice(0, 80), sourceKind: "telegram",
      sensitive: textHasSpecialCategory(body), capturedAt: m.date ? new Date(m.date * 1000) : new Date(), peopleState: "none",
      rights: fwd ? "third_party" : "own", authorKind: fwd ? "external" : "owner", authorLabel: fwd?.label ?? null, createdBy: user?.id ?? null,
    }).returning({ id: schema.materialItems.id });
    await mutate(tx, { entityType: "material", entityId: x.id, action: "create", actor: userActor(user?.id), changes: { source: [null, "telegram"], kind: [null, "text"] } });
    return x.id;
  });
  await tgm.sendText(chatId, "Записал в материалы ✅", undefined, group?.reply ?? {});
  return id;
}

export { HEIC_HINT };
