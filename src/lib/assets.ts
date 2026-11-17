import sharp from "sharp";
import { createHash } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { db, schema } from "./db";
import { putObject, getObject } from "./storage";
import { probeBuffer } from "./video";
import { env } from "./env";
import { withTx } from "./mutate";
import { poolKey, poolThumbKey } from "./files/keys";
import { exifCapturedAt } from "./pool/exif";
import { makePoolThumb } from "./pool/media";
import type { Asset, Business } from "./db/schema";

export type IngestInput = {
  buf: Buffer;
  mime: string;
  name?: string;
  source?: "web" | "telegram" | "render" | "system";
  userId?: string | null;
  /** M0-1: business of the new pool material (null = «Общее»). */
  business?: Business | null;
  /** Fallback shooting time when the file has no EXIF date (Telegram message date). */
  capturedAt?: Date | null;
};

const IMAGE_RE = /^image\//;
const VIDEO_RE = /^video\//;
const AUDIO_RE = /^audio\//;

export function kindFromMime(mime: string, name = ""): Asset["kind"] {
  if (IMAGE_RE.test(mime) || /\.(jpe?g|png|webp|heic|heif)$/i.test(name)) return "image";
  if (VIDEO_RE.test(mime) || /\.(mp4|mov|m4v|webm)$/i.test(name)) return "video";
  if (AUDIO_RE.test(mime) || /\.(ogg|oga|mp3|m4a|wav)$/i.test(name)) return "audio";
  throw new Error(`Неподдерживаемый тип файла: ${mime || name}`);
}

export type IngestedAsset = Asset & { materialId: string };

const MATERIAL_KIND = { image: "photo", video: "video", audio: "voice" } as const;

/**
 * Store an upload as a PRIVATE pool material (M0-1, MARKETING-PLAN A.0-2): key `pool/<yyyy>/<mm>/<uuid>.<ext>`,
 * `visibility=private`, `data_class=C2`, a `material_items` row (`people_state=unknown`, no AI). Served only by
 * `/api/pool/[id]/(thumb|preview|original)` with a session and can(pool.read); a public copy appears only when a post is
 * rendered (`out/…`). Images: the EXIF shooting date is read BEFORE re-encoding (which strips EXIF/GPS), then JPEG ≤ 4096 px
 * and a small preview (`….t.jpg`). `sha256` = hash of the received bytes (duplicate detection).
 */
export async function ingestBuffer(input: IngestInput): Promise<IngestedAsset> {
  const kind = kindFromMime(input.mime, input.name);
  const sha256 = createHash("sha256").update(input.buf).digest("hex");
  let buf = input.buf;
  let mime = input.mime;
  let width: number | null = null, height: number | null = null, durationSec: number | null = null;
  let ext = (input.name?.split(".").pop() ?? "bin").toLowerCase();
  let capturedAt: Date | null = null;
  let thumb: Buffer | null = null;

  if (kind === "image") {
    try {
      capturedAt = exifCapturedAt((await sharp(input.buf, { failOn: "none" }).metadata()).exif, env().TZ_BUSINESS);
    } catch { capturedAt = null; }
    try {
      buf = await sharp(input.buf).rotate().resize(4096, 4096, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 92 }).toBuffer();
    } catch {
      throw new Error("Не удалось прочитать изображение. Пришлите JPG/PNG (HEIC с iPhone — отправьте в Telegram как «фото», а не «файл»).");
    }
    const meta = await sharp(buf).metadata();
    width = meta.width ?? null; height = meta.height ?? null;
    mime = "image/jpeg"; ext = "jpg";
    thumb = await makePoolThumb(buf);
  } else if (kind === "video") {
    const p = await probeBuffer(buf);
    width = p.width; height = p.height; durationSec = p.duration;
    if (!/^(mp4|mov|m4v|webm)$/.test(ext)) ext = "mp4";
  } else {
    if (!/^(ogg|oga|mp3|m4a|wav|webm)$/.test(ext)) ext = "ogg";
  }

  const key = poolKey(ext);
  const thumbKey = thumb ? poolThumbKey(key) : null;
  await putObject(key, buf, mime);
  if (thumb && thumbKey) await putObject(thumbKey, thumb, "image/jpeg");
  const source = input.source ?? "web";
  return withTx(async (tx) => {
    const [row] = await tx.insert(schema.assets).values({
      kind, storageKey: key, mime, bytes: buf.length, width, height, durationSec,
      source, originalName: input.name ?? null, createdBy: input.userId ?? null,
      visibility: "private", dataClass: "C2", sha256, thumbKey,
    }).returning();
    const [m] = await tx.insert(schema.materialItems).values({
      business: input.business ?? null, kind: MATERIAL_KIND[kind as keyof typeof MATERIAL_KIND] ?? "photo", assetId: row.id,
      capturedAt: capturedAt ?? input.capturedAt ?? new Date(), sourceKind: source === "telegram" ? "telegram" : "web",
      createdBy: input.userId ?? null,
    }).returning({ id: schema.materialItems.id });
    return { ...row, materialId: m.id };
  });
}

export async function getAssets(ids: string[]): Promise<Asset[]> {
  if (!ids.length) return [];
  const rows = await db().select().from(schema.assets).where(inArray(schema.assets.id, ids));
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter((a): a is Asset => Boolean(a));
}

export async function getAsset(id: string) {
  const [a] = await db().select().from(schema.assets).where(eq(schema.assets.id, id));
  return a ?? null;
}

export async function assetBuffer(a: Pick<Asset, "storageKey">) {
  return getObject(a.storageKey);
}
