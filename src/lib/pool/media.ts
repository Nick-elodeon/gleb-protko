/**
 * Derivatives of pool materials (M0-1): the small preview stored next to the original (`….t.jpg`, private like the original)
 * and the larger «preview» rendered on request. Local only (sharp / ffmpeg) — nothing leaves the server.
 */
import sharp from "sharp";

/** Longest side of the stored grid preview (studio tiles are ~200 css px, 2× for retina). */
export const THUMB_PX = 400;
/** Longest side of the on-request preview (the material panel). */
export const PREVIEW_PX = 1600;

export async function makePoolThumb(img: Buffer): Promise<Buffer | null> {
  try {
    return await sharp(img, { failOn: "none", animated: false }).rotate()
      .resize(THUMB_PX, THUMB_PX, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 78 }).toBuffer();
  } catch {
    return null;
  }
}

export async function makePoolPreview(img: Buffer): Promise<Buffer> {
  return sharp(img, { failOn: "none", animated: false }).rotate()
    .resize(PREVIEW_PX, PREVIEW_PX, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
}
