/**
 * Image normalisation for the pool: HEIC (iPhone) → JPEG via a system decoder, EXIF shooting date read BEFORE re-encoding (which
 * strips EXIF/GPS), JPEG ≤ 4096 px, small preview. Shared by `ingestBuffer` (web / legacy) and `ingestMaterial` (Telegram).
 */
import sharp from "sharp";
import { env } from "../env";
import { exifCapturedAt } from "./exif";
import { makePoolThumb } from "./media";
import { HEIC_HINT, HeicUnsupportedError, convertHeicToJpeg, isoBrand, looksLikeHeif } from "./heic";

export type NormalizedImage = {
  buf: Buffer; width: number | null; height: number | null; capturedAt: Date | null; thumb: Buffer | null;
  /** The original was HEIC/HEIF (converted). */
  heic: boolean;
  orientation: Orientation | null;
};
export type Orientation = "vertical" | "portrait" | "square" | "landscape";

/** 9:16-ish → vertical; 4:5-ish → portrait; ~1:1 → square; wider than tall → landscape. */
export function orientationOf(w: number | null | undefined, h: number | null | undefined): Orientation | null {
  if (!w || !h) return null;
  const r = w / h;
  if (r > 1.05) return "landscape";
  if (r >= 0.95) return "square";
  return r <= 0.6 ? "vertical" : "portrait";
}

// Brands that are HEVC for sure: sharp's bundled libheif cannot decode them. `mif1`/`msf1` may also be AV1: try sharp first.
const HEVC_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs"]);

export async function normalizeImage(input: Buffer, opts: { mime?: string; name?: string } = {}): Promise<NormalizedImage> {
  let src = input;
  let heic = false;
  const brand = isoBrand(input);
  // by the BYTES only (M1 review): a JPEG named «.heic» is a JPEG, and a non-HEIF file is never handed to an external decoder
  if (brand && looksLikeHeif(input, opts.mime, opts.name)) {
    heic = true;
    if (!brand || HEVC_BRANDS.has(brand)) src = await convertHeicToJpeg(input);
    else {
      // mif1/msf1: sharp may decode (AV1); otherwise the system decoder.
      try { await sharp(input, { failOn: "none" }).metadata(); await sharp(input).rotate().resize(8, 8).jpeg().toBuffer(); } catch { src = await convertHeicToJpeg(input); }
    }
  }
  let capturedAt: Date | null = null;
  try { capturedAt = exifCapturedAt((await sharp(src, { failOn: "none" }).metadata()).exif, env().TZ_BUSINESS); } catch { capturedAt = null; }
  let buf: Buffer;
  try {
    buf = await sharp(src).rotate().resize(4096, 4096, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 92 }).toBuffer();
  } catch {
    if (heic) throw new HeicUnsupportedError(HEIC_HINT);
    throw new Error("Не удалось прочитать изображение. Пришлите JPG или PNG.");
  }
  const meta = await sharp(buf).metadata();
  const width = meta.width ?? null, height = meta.height ?? null;
  return { buf, width, height, capturedAt, thumb: await makePoolThumb(buf), heic, orientation: orientationOf(width, height) };
}
