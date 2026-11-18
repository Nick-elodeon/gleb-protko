/**
 * What the bytes really are (M1 review: a Telegram document carries a MIME type and a name chosen by the SENDER). Before any decoder
 * (sharp, heif-convert, ImageMagick, ffprobe/ffmpeg) sees a file, its first bytes must match the kind it claims; a ZIP, an HTML page,
 * an HLS playlist (ffmpeg would follow its URLs), an SVG/MVG (ImageMagick delegates) or a PDF renamed to «.jpg/.mp4» is refused.
 * Polyglots that start with a real image header are re-encoded by sharp (the tail is dropped); videos are stored as-is but served
 * with `nosniff` and a sandbox CSP (serve.ts).
 */
import { open } from "node:fs/promises";

export type SniffedKind = "image" | "video" | "audio";
export type Sniffed = { kind: SniffedKind; format: string } | null;

const HEIF = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1", "avif", "avis"]);
const AUDIO_BRANDS = new Set(["m4a ", "m4b ", "m4p "]);

/** Pure: the kind by the first bytes (≥ 16 bytes are enough). */
export function sniffBytes(b: Buffer): Sniffed {
  if (b.length < 4) return null;
  const s = (from: number, to: number) => b.subarray(from, to).toString("latin1");
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { kind: "image", format: "jpeg" };
  if (b[0] === 0x89 && s(1, 4) === "PNG") return { kind: "image", format: "png" };
  if (s(0, 4) === "GIF8") return { kind: "image", format: "gif" };
  if (s(0, 4) === "RIFF" && b.length >= 12) {
    const t = s(8, 12);
    if (t === "WEBP") return { kind: "image", format: "webp" };
    if (t === "WAVE") return { kind: "audio", format: "wav" };
    if (t === "AVI ") return { kind: "video", format: "avi" };
    return null;
  }
  if ((s(0, 4) === "II*\u0000") || (s(0, 4) === "MM\u0000*")) return { kind: "image", format: "tiff" };
  if (b.length >= 12 && s(4, 8) === "ftyp") {
    const brand = s(8, 12).toLowerCase();
    if (HEIF.has(brand)) return { kind: "image", format: brand === "avif" || brand === "avis" ? "avif" : "heif" };
    if (AUDIO_BRANDS.has(brand)) return { kind: "audio", format: "m4a" };
    return { kind: "video", format: brand.trim() || "mp4" };
  }
  // QuickTime without ftyp: `moov` / `mdat` / `wide` / `free` atom first
  if (b.length >= 8 && ["moov", "mdat", "wide", "free", "skip", "pnot"].includes(s(4, 8))) return { kind: "video", format: "mov" };
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return { kind: "video", format: "webm" };
  if (s(0, 4) === "OggS") return { kind: "audio", format: "ogg" };
  if (s(0, 3) === "ID3" || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return { kind: "audio", format: "mp3" };
  if (s(0, 4) === "fLaC") return { kind: "audio", format: "flac" };
  if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return { kind: "audio", format: "aac" };
  return null;
}

export async function sniffFile(filePath: string): Promise<Sniffed> {
  const fh = await open(filePath, "r");
  try {
    const buf = Buffer.alloc(64);
    const { bytesRead } = await fh.read(buf, 0, 64, 0);
    return sniffBytes(buf.subarray(0, bytesRead));
  } finally {
    await fh.close();
  }
}

export class MediaMismatchError extends Error {
  readonly userMessage: string;
  constructor(message: string) { super(message); this.name = "MediaMismatchError"; this.userMessage = message; }
}

/**
 * The declared kind must be what the bytes say. Voice notes may be stored under a video container (Telegram `audio/mp4`, `video/webm`
 * for a voice): audio ⇄ video of an ISO/WebM container is accepted for the audio kind.
 */
export function assertKind(declared: SniffedKind, got: Sniffed): void {
  if (!got) throw new MediaMismatchError("Файл не похож на фото, видео или аудио: не сохранён. Пришлите обычное фото или видео.");
  if (got.kind === declared) return;
  if (declared === "audio" && got.kind === "video" && (got.format === "webm" || got.format.length <= 4)) return;
  if (declared === "video" && got.kind === "audio" && got.format === "m4a") return;
  throw new MediaMismatchError(`Тип файла не совпадает с содержимым (заявлено: ${declared}, по содержимому: ${got.kind}): не сохранён.`);
}
