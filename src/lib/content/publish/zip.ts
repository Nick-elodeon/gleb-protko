/** STORE-only ZIP (JPEG/MP4 are already compressed), bounded. Port of the SA `stored-zip`, with node:zlib for CRC32. */
import { crc32 } from "node:zlib";

export const ZIP_MAX_ENTRIES = 100;
export const ZIP_MAX_FILE = 20 * 1024 * 1024 * 6; // a short video may be larger than a picture; the archive cap below still holds
export const ZIP_MAX_ARCHIVE = 120 * 1024 * 1024;
export type ZipEntry = { name: string; bytes: Uint8Array };

const validName = (n: string) => /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(n) && !n.includes("..");

export function createStoredZip(entries: readonly ZipEntry[]): Buffer {
  if (entries.length < 1 || entries.length > ZIP_MAX_ENTRIES) throw new Error("В архиве должно быть от 1 до 100 файлов.");
  const names = new Set<string>();
  let total = 0;
  const enc = new TextEncoder();
  const recs = entries.map((e) => {
    if (!validName(e.name) || names.has(e.name)) throw new Error(`Недопустимое имя файла в архиве: ${e.name}`);
    names.add(e.name);
    total += e.bytes.byteLength;
    if (total > ZIP_MAX_ARCHIVE) throw new Error("Файлы весят больше 120 МБ вместе: выгрузите частями.");
    return { name: enc.encode(e.name), bytes: e.bytes, crc: crc32(e.bytes) >>> 0, offset: 0 };
  });
  const local = recs.reduce((s, r) => s + 30 + r.name.length + r.bytes.byteLength, 0);
  const central = recs.reduce((s, r) => s + 46 + r.name.length, 0);
  const out = Buffer.alloc(local + central + 22);
  let c = 0;
  for (const r of recs) {
    r.offset = c;
    out.writeUInt32LE(0x04034b50, c); out.writeUInt16LE(20, c + 4); out.writeUInt16LE(0x0800, c + 6); out.writeUInt16LE(0, c + 8);
    out.writeUInt16LE(0, c + 10); out.writeUInt16LE(0x0021, c + 12); out.writeUInt32LE(r.crc, c + 14);
    out.writeUInt32LE(r.bytes.byteLength, c + 18); out.writeUInt32LE(r.bytes.byteLength, c + 22);
    out.writeUInt16LE(r.name.length, c + 26); out.writeUInt16LE(0, c + 28);
    out.set(r.name, c + 30); out.set(r.bytes, c + 30 + r.name.length);
    c += 30 + r.name.length + r.bytes.byteLength;
  }
  const centralAt = c;
  for (const r of recs) {
    out.writeUInt32LE(0x02014b50, c); out.writeUInt16LE(20, c + 4); out.writeUInt16LE(20, c + 6); out.writeUInt16LE(0x0800, c + 8);
    out.writeUInt16LE(0, c + 10); out.writeUInt16LE(0, c + 12); out.writeUInt16LE(0x0021, c + 14); out.writeUInt32LE(r.crc, c + 16);
    out.writeUInt32LE(r.bytes.byteLength, c + 20); out.writeUInt32LE(r.bytes.byteLength, c + 24); out.writeUInt16LE(r.name.length, c + 28);
    out.writeUInt16LE(0, c + 30); out.writeUInt16LE(0, c + 32); out.writeUInt16LE(0, c + 34); out.writeUInt16LE(0, c + 36);
    out.writeUInt32LE(0, c + 38); out.writeUInt32LE(r.offset, c + 42);
    out.set(r.name, c + 46);
    c += 46 + r.name.length;
  }
  out.writeUInt32LE(0x06054b50, c); out.writeUInt16LE(0, c + 4); out.writeUInt16LE(0, c + 6);
  out.writeUInt16LE(recs.length, c + 8); out.writeUInt16LE(recs.length, c + 10);
  out.writeUInt32LE(central, c + 12); out.writeUInt32LE(centralAt, c + 16); out.writeUInt16LE(0, c + 20);
  return out;
}
