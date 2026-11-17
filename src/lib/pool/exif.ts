/**
 * Shooting date from EXIF, read BEFORE the upload is re-encoded (re-encoding strips EXIF and GPS — wanted for privacy, but
 * the pool needs «свежесть» and season: 06-material-pool G7). Only DateTimeOriginal / DateTimeDigitized / DateTime and the
 * offset tags are read; GPS and everything else is ignored. Pure: a Buffer in, a Date (or null) out.
 */
import { fromZonedTime } from "date-fns-tz";

const TAG_EXIF_IFD = 0x8769;
const TAG_DATETIME = 0x0132;
const TAG_DATETIME_ORIGINAL = 0x9003;
const TAG_DATETIME_DIGITIZED = 0x9004;
const TAG_OFFSET_ORIGINAL = 0x9011;

type Entry = { type: number; count: number; valueOffset: number; entryPos: number };

function readIfd(buf: Buffer, tiff: number, off: number, le: boolean): Map<number, Entry> {
  const out = new Map<number, Entry>();
  const u16 = (p: number) => (le ? buf.readUInt16LE(p) : buf.readUInt16BE(p));
  const u32 = (p: number) => (le ? buf.readUInt32LE(p) : buf.readUInt32BE(p));
  const start = tiff + off;
  if (start + 2 > buf.length) return out;
  const n = u16(start);
  for (let i = 0; i < n && i < 512; i++) {
    const p = start + 2 + i * 12;
    if (p + 12 > buf.length) break;
    out.set(u16(p), { type: u16(p + 2), count: u32(p + 4), valueOffset: u32(p + 8), entryPos: p + 8 });
  }
  return out;
}

function ascii(buf: Buffer, tiff: number, e: Entry | undefined): string | null {
  if (!e || e.type !== 2 || e.count === 0 || e.count > 64) return null;
  const at = e.count <= 4 ? e.entryPos : tiff + e.valueOffset;
  if (at + e.count > buf.length) return null;
  return buf.subarray(at, at + e.count).toString("latin1").replace(/\0+$/u, "").trim() || null;
}

/** «2026:11:18 09:41:07» + optional «+02:00» → Date. Without an offset the time is the business time zone (camera clock). */
export function parseExifDate(s: string | null, offset: string | null, tz = "Europe/Riga"): Date | null {
  const m = s ? /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/u.exec(s) : null;
  if (!m || m[1] === "0000") return null;
  const local = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`;
  const off = offset && /^[+-]\d{2}:\d{2}$/u.test(offset) ? offset : null;
  const d = off ? new Date(`${local}${off}`) : fromZonedTime(local, tz);
  if (Number.isNaN(d.getTime())) return null;
  // Cameras with an unset clock write 1970/2000; future dates are clock errors too.
  if (d.getUTCFullYear() < 1990 || d.getTime() > Date.now() + 2 * 86_400_000) return null;
  return d;
}

/** EXIF block as sharp returns it (`metadata().exif`, starts with «Exif\0\0») or a bare TIFF block. */
export function exifCapturedAt(exif: Buffer | undefined | null, tz?: string): Date | null {
  if (!exif || exif.length < 14) return null;
  try {
    const tiff = exif.subarray(0, 6).toString("latin1") === "Exif\0\0" ? 6 : 0;
    const order = exif.subarray(tiff, tiff + 2).toString("latin1");
    if (order !== "II" && order !== "MM") return null;
    const le = order === "II";
    const ifd0Off = le ? exif.readUInt32LE(tiff + 4) : exif.readUInt32BE(tiff + 4);
    const ifd0 = readIfd(exif, tiff, ifd0Off, le);
    const exifPtr = ifd0.get(TAG_EXIF_IFD);
    const sub = exifPtr ? readIfd(exif, tiff, exifPtr.valueOffset, le) : new Map<number, Entry>();
    const offset = ascii(exif, tiff, sub.get(TAG_OFFSET_ORIGINAL));
    return parseExifDate(ascii(exif, tiff, sub.get(TAG_DATETIME_ORIGINAL)), offset, tz)
      ?? parseExifDate(ascii(exif, tiff, sub.get(TAG_DATETIME_DIGITIZED)), offset, tz)
      ?? parseExifDate(ascii(exif, tiff, ifd0.get(TAG_DATETIME)), null, tz);
  } catch {
    return null;
  }
}
