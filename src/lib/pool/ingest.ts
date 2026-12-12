/**
 * `ingestMaterial` — the single intake of the pool for files that arrive as a LOCAL FILE (Telegram, M1-6/M1-7). Idempotent and streaming:
 *
 *  - duplicates are recognised before anything is stored: by `file_unique_id` (stable between bots and time) and by the SHA-256 of the
 *    received bytes → the existing material is returned, nothing is created (13: «дубли по file_unique_id/sha256»);
 *  - photos (≤ 50 MB): HEIC → JPEG, EXIF date read before the re-encode, JPEG ≤ 4096 px + preview (`normalizeImage`);
 *  - video / voice: NEVER read into memory: ffprobe and the poster work on the file, the upload is a stream copy / S3 multipart
 *    (`putObjectFile`); the stored object is verified (size + SHA-256) so the caller can delete the source on the Bot API server;
 *  - one transaction: `assets` + `material_items` + the source-file row + the shoot (collection) membership and its defaults.
 *
 * Replaces `ingestBuffer` for Telegram video (a Buffer of 1.4 GB would kill the worker); `ingestBuffer` stays for small web uploads.
 */
import { and, eq, isNull, ne } from "drizzle-orm";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { MaterialAuthorKind, MaterialRights, PeopleState } from "../db/schema/pool";
import { textHasSpecialCategory } from "../ai/classes";
import { deleteObject, putObject, putObjectFile, verifyObject } from "../storage";
import { poolKey, poolThumbKey } from "../files/keys";
import { mutate, userActor, withTx } from "../mutate";
import { extractFrame, probe } from "../video";
import { kindFromMime } from "../assets";
import { makePoolThumb } from "./media";
import { normalizeImage, orientationOf } from "./normalize";
import { addQuickMarkRow, refreshReadiness } from "./consent";
import { BUFFER_DOWNLOAD_LIMIT } from "../telegram";
import { assertKind, sniffFile } from "./sniff";

export type IngestMaterialInput = {
  /** Telegram `file_unique_id`; absent for a file uploaded from the device (duplicates then go by SHA-256 only). */
  externalId?: string | null;
  /** Where the file came from (default `telegram`; `web` = upload from the device, M1 fix). */
  source?: "telegram" | "web";
  sourceFileId?: string | null;
  /** The file on this machine and what is known about it (hashed while it was fetched). */
  filePath: string;
  sha256: string;
  size: number;
  mime: string;
  name: string;
  business?: Business | null;
  userId?: string | null;
  /** Used when the file has no EXIF date: the Telegram message time. */
  capturedAtFallback?: Date | null;
  note?: string | null;
  rights?: MaterialRights;
  authorKind?: MaterialAuthorKind;
  authorLabel?: string | null;
  /** Set by a person (the bot keyboard of the batch): `none` or `present`. */
  peopleState?: Extract<PeopleState, "none" | "present"> | null;
  collectionId?: string | null;
};

export type IngestMaterialResult =
  | { status: "duplicate"; materialId: string; reason: "file_unique_id" | "sha256" }
  | { status: "created"; materialId: string; assetId: string; kind: "photo" | "video" | "voice"; key: string; bytes: number; verified: boolean; heic: boolean; durationSec: number | null };

const MATERIAL_KIND = { image: "photo", video: "video", audio: "voice" } as const;

async function existingByExternal(externalId: string, exceptSourceFileId?: string | null): Promise<string | null> {
  const S = schema.materialSourceFiles;
  const rows = await db().select({ id: S.id, materialId: S.materialId, state: S.state }).from(S)
    .where(and(eq(S.sourceKind, "telegram"), eq(S.externalId, externalId), isNull(S.sourceId)));
  const hit = rows.find((r) => r.materialId && r.id !== exceptSourceFileId && (r.state === "live" || r.state === "duplicate"));
  if (!hit?.materialId) return null;
  const [m] = await db().select({ id: schema.materialItems.id }).from(schema.materialItems).where(and(eq(schema.materialItems.id, hit.materialId), isNull(schema.materialItems.deletedAt)));
  return m?.id ?? null;
}

async function existingBySha(sha256: string): Promise<string | null> {
  const [r] = await db().select({ id: schema.materialItems.id }).from(schema.materialItems)
    .innerJoin(schema.assets, eq(schema.assets.id, schema.materialItems.assetId))
    .where(and(eq(schema.assets.sha256, sha256), isNull(schema.assets.deletedAt), isNull(schema.materialItems.deletedAt), ne(schema.materialItems.state, "trashed"))).limit(1);
  return r?.id ?? null;
}

/** Quick duplicate check without storing anything (the intake uses it before queueing a download). */
export async function findDuplicate(externalId: string, sha256?: string | null): Promise<{ materialId: string; reason: "file_unique_id" | "sha256" } | null> {
  const a = await existingByExternal(externalId);
  if (a) return { materialId: a, reason: "file_unique_id" };
  if (sha256) { const b = await existingBySha(sha256); if (b) return { materialId: b, reason: "sha256" }; }
  return null;
}

export async function ingestMaterial(input: IngestMaterialInput): Promise<IngestMaterialResult> {
  const source = input.source ?? "telegram";
  const dupId = input.externalId ? await existingByExternal(input.externalId, input.sourceFileId) : null;
  // owner 12.12: «пришлите заново» must work — the same file sent again for a material whose original was lost is not thrown away as a
  // duplicate: its bytes go back into that material's stored file (verified), the «lost» mark is cleared
  const restore = async (materialId: string) => { await (await import("./originals")).restoreFromDuplicate(materialId, { path: input.filePath, sha256: input.sha256, size: input.size }).catch(() => false); };
  if (dupId) { await restore(dupId); return { status: "duplicate", materialId: dupId, reason: "file_unique_id" }; }
  const shaDup = await existingBySha(input.sha256);
  if (shaDup) { await restore(shaDup); return { status: "duplicate", materialId: shaDup, reason: "sha256" }; }

  const kind = kindFromMime(input.mime, input.name);
  // M1 review: the sender chose the MIME type and the name; the bytes decide before any decoder (sharp / heif / ffmpeg) runs.
  assertKind(kind as "image" | "video" | "audio", await sniffFile(input.filePath));
  let key: string;
  let thumbKey: string | null = null;
  let mime = input.mime;
  let width: number | null = null, height: number | null = null, durationSec: number | null = null;
  let capturedAt: Date | null = null;
  let heic = false;
  let orientation: string | null = null;
  let storedBytes = input.size;
  let verified = false;
  const stored: string[] = [];
  try {
    if (kind === "image") {
      if (input.size > BUFFER_DOWNLOAD_LIMIT) throw new Error("Фото больше 50 МБ: такой файл не принимается.");
      const n = await normalizeImage(await readFile(input.filePath), { mime: input.mime, name: input.name });
      key = poolKey("jpg"); mime = "image/jpeg"; heic = n.heic;
      width = n.width; height = n.height; capturedAt = n.capturedAt; orientation = n.orientation; storedBytes = n.buf.length;
      await putObject(key, n.buf, mime); stored.push(key);
      if (n.thumb) { thumbKey = poolThumbKey(key); await putObject(thumbKey, n.thumb, "image/jpeg"); stored.push(thumbKey); }
      verified = await verifyObject(key, { bytes: n.buf.length, sha256: createHash("sha256").update(n.buf).digest("hex") });
    } else if (kind === "video") {
      const p = await probe(input.filePath);
      width = p.width; height = p.height; durationSec = p.duration; orientation = orientationOf(p.width, p.height);
      const ext = /\.(mp4|mov|m4v|webm)$/i.exec(input.name)?.[1]?.toLowerCase() ?? "mp4";
      key = poolKey(ext);
      await putObjectFile(key, input.filePath, mime, { sha256: input.sha256 }); stored.push(key);
      verified = await verifyObject(key, { bytes: input.size, sha256: input.sha256 });
      // The poster is the preview of the grid (a frame from the middle of the first seconds); a video without a decodable frame still lands.
      const poster = await extractFrame(input.filePath, Math.min(1, Math.max(0, p.duration / 2))).then((f) => makePoolThumb(f)).catch(() => null);
      if (poster) { thumbKey = poolThumbKey(key); await putObject(thumbKey, poster, "image/jpeg"); stored.push(thumbKey); }
    } else {
      const ext = /\.(ogg|oga|mp3|m4a|wav|webm)$/i.exec(input.name)?.[1]?.toLowerCase() ?? "ogg";
      key = poolKey(ext);
      await putObjectFile(key, input.filePath, mime, { sha256: input.sha256 }); stored.push(key);
      verified = await verifyObject(key, { bytes: input.size, sha256: input.sha256 });
    }

    const note = input.note?.trim() || null;
    const res = await withTx(async (tx) => {
      const [a] = await tx.insert(schema.assets).values({
        kind, storageKey: key, mime, bytes: storedBytes, width, height, durationSec, source, originalName: input.name,
        createdBy: input.userId ?? null, visibility: "private", dataClass: "C2", sha256: input.sha256, thumbKey,
      }).returning();
      const [m] = await tx.insert(schema.materialItems).values({
        business: input.business ?? null, kind: MATERIAL_KIND[kind as keyof typeof MATERIAL_KIND] ?? "photo", assetId: a.id, note,
        sensitive: note ? textHasSpecialCategory(note) : false,
        capturedAt: capturedAt ?? input.capturedAtFallback ?? new Date(), sourceKind: source, orientation,
        rights: input.rights ?? "own", authorKind: input.authorKind ?? "owner", authorLabel: input.authorLabel ?? null,
        // Personal CRM (owner 19.11): no people check in the pool — a new material is «без людей» unless the uploader said otherwise.
        peopleState: input.peopleState ?? "none", peopleSource: "human" as const, peopleSetBy: input.userId ?? null, peopleSetAt: new Date(),
        createdBy: input.userId ?? null, ingestState: "done",
      }).returning({ id: schema.materialItems.id });
      if (input.sourceFileId) {
        await tx.update(schema.materialSourceFiles).set({ state: "live", materialId: m.id, lastSeenAt: new Date() }).where(eq(schema.materialSourceFiles.id, input.sourceFileId));
      }
      if (input.collectionId) {
        const [c] = await tx.select().from(schema.materialCollections).where(eq(schema.materialCollections.id, input.collectionId));
        if (c) {
          await tx.insert(schema.materialCollectionItems).values({ collectionId: c.id, materialId: m.id }).onConflictDoNothing();
          if (c.peopleOk) await addQuickMarkRow(tx, m.id, c.id, userActor(c.peopleOkBy));
        }
      }
      await refreshReadiness(tx, [m.id]);
      await mutate(tx, { entityType: "material", entityId: m.id, action: "create", actor: userActor(input.userId), changes: { source: [null, source], kind: [null, kind] } });
      return { materialId: m.id, assetId: a.id };
    });
    // a big video: its montage proxy is made now in the background (low priority), so a build later decodes no 4K
    if (kind === "video") await (await import("@/lib/video-editor/proxy-prewarm")).queueProxyPrewarm({ id: res.assetId, kind, width, height });
    return { status: "created", ...res, kind: MATERIAL_KIND[kind as keyof typeof MATERIAL_KIND] ?? "photo", key, bytes: storedBytes, verified, heic, durationSec };
  } catch (e) {
    // Nothing is left in the storage when the row could not be written (or the file could not be processed).
    for (const k of stored) await deleteObject(k).catch(() => undefined);
    throw e;
  }
}
