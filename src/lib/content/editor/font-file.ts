/**
 * Reading and validating a font file (package C, SOCIAL-ASSIST-PORT F09). Server side, no dependencies: our own sfnt reader
 * (name / cmap / head / OS/2) so a hostile file never reaches a parser we do not control. Accepted: TTF, OTF (CFF), WOFF.
 * Refused with a plain-Russian reason: WOFF2 (as in Social Assist: convert to TTF), collections, variable fonts, broken files.
 * The file is never executed or sent to a model; only the renamed copy is handed to the renderer.
 */
import { inflateSync } from "node:zlib";
import { createHash } from "node:crypto";
import { REQUIRED_CHARS, type Script } from "./fonts-catalog";

export const MAX_FONT_BYTES = 5 * 1024 * 1024;
export const MAX_FONTS_PER_BRAND = 12;

export class FontError extends Error { constructor(public userText: string) { super(userText); } }
function bad(t: string): never { throw new FontError(t); }

type Table = { tag: string; offset: number; length: number };
export type FontInfo = {
  format: "ttf" | "otf"; family: string; subfamily: string; weight: number; italic: boolean;
  glyphs: number; scripts: Script[]; missing: string; sha256: string;
  /** The file as a plain sfnt (a WOFF is unpacked). */
  sfnt: Buffer;
  covers: (cp: number) => boolean;
};

const u16 = (b: Buffer, o: number) => { if (o < 0 || o + 2 > b.length) bad("Файл шрифта повреждён (обрыв данных)."); return b.readUInt16BE(o); };
const u32 = (b: Buffer, o: number) => { if (o < 0 || o + 4 > b.length) bad("Файл шрифта повреждён (обрыв данных)."); return b.readUInt32BE(o); };

function readDirectory(b: Buffer): Table[] {
  const n = u16(b, 4);
  if (n < 1 || n > 80) bad("Файл шрифта повреждён (неверный список таблиц).");
  const tables: Table[] = [];
  for (let i = 0; i < n; i++) {
    const o = 12 + i * 16;
    const tag = b.toString("latin1", o, o + 4), offset = u32(b, o + 8), length = u32(b, o + 12);
    if (!/^[\x20-\x7e]{4}$/u.test(tag)) bad("Файл шрифта повреждён (неверное имя таблицы).");
    if (offset + length > b.length || offset < 12 + n * 16) bad("Файл шрифта повреждён (таблица выходит за файл).");
    tables.push({ tag, offset, length });
  }
  if (new Set(tables.map((t) => t.tag)).size !== tables.length) bad("Файл шрифта повреждён (повторяющиеся таблицы).");
  return tables;
}

/** WOFF 1.0 → plain sfnt. Every table is inflated with a hard cap on the output size (no zip bombs). */
function unwoff(b: Buffer): Buffer {
  if (b.length < 44) bad("Файл шрифта повреждён.");
  const flavor = u32(b, 4), n = u16(b, 12), total = u32(b, 16);
  if (n < 1 || n > 80 || total > MAX_FONT_BYTES * 4) bad("Файл WOFF повреждён или слишком большой.");
  const parts: { tag: string; data: Buffer; checksum: number }[] = [];
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const o = 44 + i * 20;
    const tag = b.toString("latin1", o, o + 4), off = u32(b, o + 4), comp = u32(b, o + 8), orig = u32(b, o + 12), checksum = u32(b, o + 16);
    if (off + comp > b.length || comp > orig) bad("Файл WOFF повреждён (таблица выходит за файл).");
    sum += orig;
    if (sum > MAX_FONT_BYTES * 4) bad("Файл WOFF распаковывается в слишком большой объём.");
    const raw = b.subarray(off, off + comp);
    let data: Buffer;
    try { data = comp === orig ? Buffer.from(raw) : inflateSync(raw, { maxOutputLength: orig + 1 }); } catch { return bad("Файл WOFF не удалось распаковать."); }
    if (data.length !== orig) bad("Файл WOFF повреждён (размер таблицы не совпал).");
    parts.push({ tag, data, checksum });
  }
  return buildSfnt(flavor, parts.map((p) => ({ tag: p.tag, data: p.data })), false);
}

const checksum = (d: Buffer) => { let s = 0; const len = d.length + ((4 - (d.length % 4)) % 4); const pad = Buffer.concat([d, Buffer.alloc(len - d.length)]); for (let i = 0; i < len; i += 4) s = (s + pad.readUInt32BE(i)) >>> 0; return s; };

/** Assemble an sfnt from tables (sorted by tag, 4-byte aligned, checksums and `head.checkSumAdjustment` recomputed). */
export function buildSfnt(flavor: number, tables: { tag: string; data: Buffer }[], _keep?: boolean): Buffer {
  const list = [...tables].sort((a, b) => (a.tag < b.tag ? -1 : 1));
  const n = list.length;
  let pow = 1, log = 0; while (pow * 2 <= n) { pow *= 2; log++; }
  const header = Buffer.alloc(12 + n * 16);
  header.writeUInt32BE(flavor, 0); header.writeUInt16BE(n, 4); header.writeUInt16BE(pow * 16, 6); header.writeUInt16BE(log, 8); header.writeUInt16BE(n * 16 - pow * 16, 10);
  let off = header.length;
  const bodies: Buffer[] = [];
  let headOffset = -1;
  list.forEach((t, i) => {
    const data = t.tag === "head" ? Buffer.from(t.data) : t.data;
    if (t.tag === "head" && data.length >= 12) { data.writeUInt32BE(0, 8); headOffset = off; }
    const pad = (4 - (data.length % 4)) % 4;
    const o = 12 + i * 16;
    header.write(t.tag, o, "latin1"); header.writeUInt32BE(checksum(data), o + 4); header.writeUInt32BE(off, o + 8); header.writeUInt32BE(data.length, o + 12);
    bodies.push(data, Buffer.alloc(pad));
    off += data.length + pad;
  });
  const out = Buffer.concat([header, ...bodies]);
  if (headOffset >= 0) out.writeUInt32BE((0xb1b0afba - checksum(out)) >>> 0, headOffset + 8);
  return out;
}

const utf16 = (b: Buffer) => { const s = Buffer.from(b); s.swap16(); return s.toString("utf16le"); };

function names(b: Buffer, t: Table): Map<number, string> {
  const out = new Map<number, string>();
  const count = u16(b, t.offset + 2), strings = t.offset + u16(b, t.offset + 4);
  for (let i = 0; i < Math.min(count, 400); i++) {
    const o = t.offset + 6 + i * 12;
    if (o + 12 > t.offset + t.length) break;
    const platform = u16(b, o), id = u16(b, o + 6), len = u16(b, o + 8), off = u16(b, o + 10);
    const s = strings + off;
    if (s + len > b.length) continue;
    const raw = b.subarray(s, s + len);
    const text = (platform === 3 || platform === 0) ? utf16(raw) : raw.toString("latin1");
    if (!out.has(id) || platform === 3) out.set(id, text.replace(/[\u0000-\u001f]/gu, "").trim());
  }
  return out;
}

/** A coverage test built from the Unicode `cmap` subtables (formats 4 and 12). */
function cmapCoverage(b: Buffer, t: Table): (cp: number) => boolean {
  const n = u16(b, t.offset + 2);
  const subs: { fmt: number; at: number }[] = [];
  for (let i = 0; i < Math.min(n, 40); i++) {
    const o = t.offset + 4 + i * 8;
    const platform = u16(b, o), enc = u16(b, o + 2), off = u32(b, o + 4);
    if (!((platform === 0) || (platform === 3 && (enc === 1 || enc === 10)))) continue;
    const at = t.offset + off;
    if (at + 4 > b.length) continue;
    const fmt = u16(b, at);
    if (fmt === 4 || fmt === 12) subs.push({ fmt, at });
  }
  if (!subs.length) bad("В шрифте нет таблицы символов Unicode: такой файл не подойдёт.");
  const has = (fmt: number, at: number, cp: number): boolean => {
    if (fmt === 4) {
      if (cp > 0xffff) return false;
      const segX2 = u16(b, at + 6), ends = at + 14, starts = ends + segX2 + 2, deltas = starts + segX2, ranges = deltas + segX2;
      for (let i = 0; i < segX2 / 2; i++) {
        if (cp > u16(b, ends + i * 2)) continue;
        if (cp < u16(b, starts + i * 2)) return false;
        const ro = u16(b, ranges + i * 2), delta = u16(b, deltas + i * 2);
        if (ro === 0) return ((cp + delta) & 0xffff) !== 0;
        const g = u16(b, ranges + i * 2 + ro + (cp - u16(b, starts + i * 2)) * 2);
        return g !== 0;
      }
      return false;
    }
    const groups = u32(b, at + 12);
    let lo = 0, hi = Math.min(groups, 100000) - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1, o = at + 16 + mid * 12;
      const s = u32(b, o), e = u32(b, o + 4);
      if (cp < s) hi = mid - 1; else if (cp > e) lo = mid + 1; else return true;
    }
    return false;
  };
  return (cp) => { try { return subs.some((s) => has(s.fmt, s.at, cp)); } catch { return false; } };
}

/** Parse and validate; throws `FontError` with a text a person can act on. */
export function parseFont(input: Buffer, fileName = ""): FontInfo {
  if (!input.length) bad("Файл пустой.");
  if (input.length > MAX_FONT_BYTES) bad(`Файл больше ${Math.round(MAX_FONT_BYTES / 1048576)} МБ — для слайдов такой шрифт не нужен.`);
  if (input.length < 64) bad("Файл слишком мал, чтобы быть шрифтом.");
  const magic = input.toString("latin1", 0, 4);
  let sfnt: Buffer;
  if (magic === "wOF2") bad("Формат WOFF2 не поддерживается: сохраните шрифт как TTF, OTF или WOFF.");
  else if (magic === "ttcf") bad("Это коллекция шрифтов (TTC): загрузите один файл TTF или OTF.");
  else if (magic === "wOFF") sfnt = unwoff(input);
  else if (input.readUInt32BE(0) === 0x00010000 || magic === "true" || magic === "OTTO") sfnt = Buffer.from(input);
  else return bad(`Файл «${fileName.slice(0, 60)}» не похож на шрифт: нужен TTF, OTF или WOFF.`);
  const flavor = sfnt.readUInt32BE(0);
  const tables = readDirectory(sfnt);
  const T = (tag: string) => tables.find((t) => t.tag === tag);
  if (T("fvar") || T("CFF2")) bad("Переменные шрифты не поддерживаются: возьмите обычный файл начертания (Regular, Bold).");
  for (const tag of ["head", "hhea", "maxp", "hmtx", "cmap", "name"]) if (!T(tag)) bad(`В шрифте нет обязательной таблицы «${tag}»: файл повреждён.`);
  const otf = flavor === 0x4f54544f;
  if (otf ? !T("CFF ") : !(T("glyf") && T("loca"))) bad("В шрифте нет контуров букв: файл повреждён.");
  const head = T("head")!, maxp = T("maxp")!;
  if (head.length < 54 || u32(sfnt, head.offset + 12) !== 0x5f0f3cf5) bad("Файл шрифта повреждён (неверная подпись таблицы head).");
  const upm = u16(sfnt, head.offset + 18);
  if (upm < 16 || upm > 16384) bad("Файл шрифта повреждён (неверный размер em).");
  const glyphs = u16(sfnt, maxp.offset + 4);
  if (glyphs < 3) bad("В шрифте почти нет символов.");
  const nm = names(sfnt, T("name")!);
  const family = (nm.get(16) || nm.get(1) || "").slice(0, 80);
  if (!family) bad("В файле не указано название шрифта.");
  const sub = (nm.get(17) || nm.get(2) || "Regular").slice(0, 40);
  const os2 = T("OS/2");
  const weight = os2 && os2.length >= 6 ? Math.min(900, Math.max(100, u16(sfnt, os2.offset + 4))) : (/bold/iu.test(sub) ? 700 : 400);
  const italic = os2 && os2.length >= 64 ? (u16(sfnt, os2.offset + 62) & 1) === 1 : /italic|oblique/iu.test(sub);
  const covers = cmapCoverage(sfnt, T("cmap")!);
  const scripts: Script[] = [];
  const all = (s: string) => [...s].every((c) => covers(c.codePointAt(0)!));
  const some = (s: string) => [...s].some((c) => covers(c.codePointAt(0)!));
  if (all(REQUIRED_CHARS.latin.slice(0, 52))) scripts.push("latin");
  if (all(REQUIRED_CHARS.latinExt)) scripts.push("latinExt");
  if (all(REQUIRED_CHARS.cyrillic)) scripts.push("cyrillic");
  if (!some(REQUIRED_CHARS.latin.slice(0, 52)) && !some(REQUIRED_CHARS.cyrillic)) bad("В шрифте нет ни латиницы, ни кириллицы: для текста слайдов он не подходит.");
  const need = REQUIRED_CHARS.latin.slice(0, 62) + REQUIRED_CHARS.latinExt + REQUIRED_CHARS.cyrillic;
  const missing = [...need].filter((c) => !covers(c.codePointAt(0)!)).join("");
  return { format: otf ? "otf" : "ttf", family, subfamily: sub, weight, italic, glyphs, scripts, missing, sha256: createHash("sha256").update(sfnt).digest("hex"), sfnt, covers };
}

/** The name table with a single family name (Windows, English) — nothing else is kept. */
function nameTable(family: string, style: string): Buffer {
  const rec = (id: number, text: string) => { const s = Buffer.from(text, "utf16le"); s.swap16(); return { id, s }; };
  const items = [rec(1, family), rec(2, style), rec(4, `${family} ${style}`), rec(6, family.replace(/[^A-Za-z0-9-]/gu, "") + "-" + style)];
  const head = Buffer.alloc(6 + items.length * 12);
  head.writeUInt16BE(0, 0); head.writeUInt16BE(items.length, 2); head.writeUInt16BE(head.length, 4);
  let off = 0;
  items.forEach((it, i) => { const o = 6 + i * 12; head.writeUInt16BE(3, o); head.writeUInt16BE(1, o + 2); head.writeUInt16BE(0x409, o + 4); head.writeUInt16BE(it.id, o + 6); head.writeUInt16BE(it.s.length, o + 8); head.writeUInt16BE(off, o + 10); off += it.s.length; });
  return Buffer.concat([head, ...items.map((i) => i.s)]);
}

/**
 * The copy that goes to the renderer: the same outlines, but the family is our alias (`gpf-…`). This keeps odd names (Cyrillic,
 * quotes) out of the SVG, and stops a brand font from replacing a bundled family or another brand's font of the same name.
 */
export function renameFamily(sfnt: Buffer, alias: string, bold: boolean, italic: boolean): Buffer {
  const tables = readDirectory(sfnt).map((t) => ({ tag: t.tag, data: sfnt.subarray(t.offset, t.offset + t.length) }));
  const style = bold ? (italic ? "Bold Italic" : "Bold") : italic ? "Italic" : "Regular";
  return buildSfnt(sfnt.readUInt32BE(0), [...tables.filter((t) => t.tag !== "name"), { tag: "name", data: nameTable(alias, style) }]);
}
