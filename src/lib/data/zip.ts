/**
 * STORE-only ZIP with folders for the client export. Entry names are checked as paths (zip-slip): no absolute paths, no `..`,
 * no backslashes, no drive letters, no empty or dotted segments; a duplicate name is an error. Reader `listZip` is for tests and
 * for verifying our own archives.
 */
import { crc32 } from "node:zlib";

export const ZIP_MAX_ENTRIES = 5000;
export const ZIP_MAX_TOTAL = 200 * 1024 * 1024;
export type ZipFile = { name: string; bytes: Uint8Array };

export class ZipNameError extends Error {}

/** Throws for anything that could leave the extraction folder. */
export function assertSafeZipPath(name: string): string {
  if (!name || name.length > 200) throw new ZipNameError(`Недопустимое имя в архиве: «${name.slice(0, 40)}»`);
  if (name.startsWith("/") || name.includes("\\") || name.includes("\0") || /^[a-zA-Z]:/.test(name)) throw new ZipNameError(`Недопустимое имя в архиве: «${name.slice(0, 40)}»`);
  for (const seg of name.split("/")) {
    if (!seg || seg === "." || seg === ".." || seg.startsWith(".") || !/^[\p{L}\p{N}._ -]+$/u.test(seg)) throw new ZipNameError(`Недопустимое имя в архиве: «${name.slice(0, 40)}»`);
  }
  return name;
}

/** Make a safe file name out of anything (a client's file name may be `../../x` or contain a path). */
export function safeFileName(raw: string | null | undefined, fallback = "file"): string {
  const base = (raw ?? "").split(/[\\/]/).pop() ?? "";
  let n = base.normalize("NFKC").replace(/[^\p{L}\p{N}._ -]+/gu, "_").replace(/^[.\s_-]+/, "").trim().slice(0, 80);
  if (!n || n.includes("..")) n = n.replace(/\.{2,}/g, ".");
  return n || fallback;
}

export function createZip(files: readonly ZipFile[]): Buffer {
  if (files.length < 1 || files.length > ZIP_MAX_ENTRIES) throw new ZipNameError("В архиве должно быть от 1 до 5000 файлов.");
  const enc = new TextEncoder();
  const seen = new Set<string>();
  let total = 0;
  const recs = files.map((f) => {
    assertSafeZipPath(f.name);
    const key = f.name.toLowerCase();
    if (seen.has(key)) throw new ZipNameError(`Повторное имя в архиве: ${f.name}`);
    seen.add(key);
    total += f.bytes.byteLength;
    if (total > ZIP_MAX_TOTAL) throw new ZipNameError("Файлы весят больше 200 МБ вместе.");
    return { name: enc.encode(f.name), bytes: f.bytes, crc: crc32(f.bytes) >>> 0, offset: 0 };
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

/** Read a STORE zip made by `createZip`: names and bytes (CRC checked). */
export function readZip(buf: Buffer): ZipFile[] {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error("Не zip");
  const n = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out: ZipFile[] = [];
  for (let i = 0; i < n; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("Повреждённый zip");
    const crc = buf.readUInt32LE(p + 16), size = buf.readUInt32LE(p + 20), nl = buf.readUInt16LE(p + 28), off = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nl).toString("utf8");
    const ln = buf.readUInt16LE(off + 26), le = buf.readUInt16LE(off + 28);
    const bytes = buf.subarray(off + 30 + ln + le, off + 30 + ln + le + size);
    if ((crc32(bytes) >>> 0) !== crc) throw new Error(`CRC не сходится: ${name}`);
    out.push({ name, bytes });
    p += 46 + nl;
  }
  return out;
}
