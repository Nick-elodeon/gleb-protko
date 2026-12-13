/**
 * Library video cards (owner 13.12): a poster frame instead of a text-only card.
 * The poster is one frame of the exported MP4 (a Reels post's video output, or the montage export), made once on first request
 * and kept as the asset's `thumb_key` (later requests read the stored JPEG: the cards stay fast). Without an MP4 yet,
 * the montage source's pool thumbnail is used (its own access rules in `/api/pool/<id>/thumb`).
 */
import sharp from "sharp";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Session } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { getObject, newKey, putObject } from "@/lib/storage";
import { attachmentKey, isAttachmentKey, isPublicMediaKey } from "@/lib/files/keys";
import { frameFromBuffer } from "@/lib/video";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A bigger file is not read whole into memory for a poster: the card keeps its icon. */
const MAX_BYTES = 400 * 1024 * 1024;

export type PosterTarget = { kind: "post" | "project"; id: string };
export type PosterResult = { jpeg: Buffer } | { redirect: string } | null;

const inflight = new Map<string, Promise<Buffer | null>>();

/** The poster of the video asset: the stored one, else made now (one at a time per asset). */
async function posterOf(assetId: string): Promise<Buffer | null> {
  const A = schema.assets;
  const [a] = await db().select().from(A).where(and(eq(A.id, assetId), isNull(A.deletedAt)));
  if (!a || a.kind !== "video") return null;
  if (a.thumbKey && (isPublicMediaKey(a.thumbKey) || isAttachmentKey(a.thumbKey))) {
    try { return await getObject(a.thumbKey); } catch { /* lost: made again below */ }
  }
  if ((a.bytes ?? 0) > MAX_BYTES) return null;
  const running = inflight.get(a.id);
  if (running) return running;
  const job = (async () => {
    try {
      const frame = await frameFromBuffer(await getObject(a.storageKey), 1);
      if (frame.length < 500) return null;
      const jpeg = await sharp(frame).resize({ width: 360, withoutEnlargement: true }).jpeg({ quality: 78 }).toBuffer();
      // a public video gets a public poster (same class as the file); a private one keeps its poster private
      const key = isPublicMediaKey(a.storageKey) ? newKey("img", "jpg") : attachmentKey("jpg");
      await putObject(key, jpeg, "image/jpeg");
      await db().update(A).set({ thumbKey: key }).where(eq(A.id, a.id));
      return jpeg;
    } catch { return null; } finally { inflight.delete(a.id); }
  })();
  inflight.set(a.id, job);
  return job;
}

/** Poster of a Library card the person may see (business scope); null = none (the card shows its icon). */
export async function libraryPoster(s: Session, target: PosterTarget): Promise<PosterResult> {
  if (!UUID.test(target.id)) return null;
  const V = schema.videoProjects;
  let assetId: string | null = null;
  let project: typeof V.$inferSelect | null = null;
  if (target.kind === "post") {
    const [p] = await db().select({ business: schema.posts.business, out: schema.posts.outputAssetIds, deletedAt: schema.posts.deletedAt }).from(schema.posts).where(eq(schema.posts.id, target.id));
    if (!p || p.deletedAt || !s.businesses.includes(p.business)) return null;
    const outs = p.out ?? [];
    if (outs.length) {
      const vids = await db().select({ id: schema.assets.id, kind: schema.assets.kind }).from(schema.assets).where(and(inArray(schema.assets.id, outs), isNull(schema.assets.deletedAt), eq(schema.assets.kind, "video")));
      assetId = outs.find((id) => vids.some((v) => v.id === id)) ?? null;
    }
    if (!assetId) [project] = await db().select().from(V).where(and(eq(V.postId, target.id), isNull(V.deletedAt))).limit(1);
  } else {
    [project] = await db().select().from(V).where(and(eq(V.id, target.id), isNull(V.deletedAt)));
    if (!project || !s.businesses.includes(project.business) || !can(s, "nav.marketing")) return null;
  }
  if (!assetId && project?.exportAssetId) assetId = project.exportAssetId;
  if (assetId) { const jpeg = await posterOf(assetId); if (jpeg) return { jpeg }; }
  if (project) {
    const [v] = await db().select({ doc: schema.videoVersions.doc }).from(schema.videoVersions).where(and(eq(schema.videoVersions.projectId, project.id), eq(schema.videoVersions.version, project.currentVersion)));
    const src = (v?.doc as { sourceAssetId?: unknown } | undefined)?.sourceAssetId;
    if (typeof src === "string" && UUID.test(src)) return { redirect: `/api/pool/${src}/thumb` };
  }
  return null;
}
