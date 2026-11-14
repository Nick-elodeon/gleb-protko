import sharp from "sharp";
import { eq, inArray } from "drizzle-orm";
import { db, schema } from "./db";
import { newKey, putObject, getObject } from "./storage";
import { probeBuffer } from "./video";
import type { Asset } from "./db/schema";

export type IngestInput = {
  buf: Buffer;
  mime: string;
  name?: string;
  source?: "web" | "telegram" | "render" | "system";
  userId?: string | null;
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

/** Store an upload. Images are normalised to JPEG (orientation fixed, ≤ 4096 px). */
export async function ingestBuffer(input: IngestInput): Promise<Asset> {
  const kind = kindFromMime(input.mime, input.name);
  let buf = input.buf;
  let mime = input.mime;
  let width: number | null = null, height: number | null = null, durationSec: number | null = null;
  let ext = (input.name?.split(".").pop() ?? "bin").toLowerCase();

  if (kind === "image") {
    try {
      buf = await sharp(input.buf).rotate().resize(4096, 4096, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 92 }).toBuffer();
    } catch {
      throw new Error("Не удалось прочитать изображение. Пришлите JPG/PNG (HEIC с iPhone — отправьте в Telegram как «фото», а не «файл»).");
    }
    const meta = await sharp(buf).metadata();
    width = meta.width ?? null; height = meta.height ?? null;
    mime = "image/jpeg"; ext = "jpg";
  } else if (kind === "video") {
    const p = await probeBuffer(buf);
    width = p.width; height = p.height; durationSec = p.duration;
    if (!/^(mp4|mov|m4v|webm)$/.test(ext)) ext = "mp4";
  } else {
    if (!/^(ogg|oga|mp3|m4a|wav|webm)$/.test(ext)) ext = "ogg";
  }

  const key = newKey(kind === "image" ? "img" : kind === "video" ? "vid" : "aud", ext);
  await putObject(key, buf, mime);
  const [row] = await db().insert(schema.assets).values({
    kind, storageKey: key, mime, bytes: buf.length, width, height, durationSec,
    source: input.source ?? "web", originalName: input.name ?? null, createdBy: input.userId ?? null,
  }).returning();
  return row;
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
