/**
 * A small PDF writer (no dependencies): A4 pages, text in embedded TrueType fonts (CIDFontType2, Identity-H, ToUnicode), lines and
 * filled rectangles. Cyrillic and Latvian diacritics work because the whole font file is embedded and glyphs are addressed by id;
 * the ToUnicode map makes the text selectable / searchable. Only what an invoice needs.
 */
import { deflateSync, inflateSync } from "node:zlib";

// ------------------------------------------------------------------ TrueType

export class TtfFont {
  readonly unitsPerEm: number;
  readonly ascent: number;
  readonly descent: number;
  readonly bbox: [number, number, number, number];
  private readonly cmap = new Map<number, number>();
  private readonly advances: number[] = [];
  constructor(readonly data: Buffer, readonly name: string) {
    const numTables = data.readUInt16BE(4);
    const tables = new Map<string, { off: number; len: number }>();
    for (let i = 0; i < numTables; i++) {
      const o = 12 + i * 16;
      tables.set(data.toString("latin1", o, o + 4), { off: data.readUInt32BE(o + 8), len: data.readUInt32BE(o + 12) });
    }
    const need = (t: string) => tables.get(t) ?? (() => { throw new Error(`TTF: нет таблицы ${t}`); })();
    const head = need("head"), hhea = need("hhea"), hmtx = need("hmtx"), cm = need("cmap");
    this.unitsPerEm = data.readUInt16BE(head.off + 18);
    this.bbox = [data.readInt16BE(head.off + 36), data.readInt16BE(head.off + 38), data.readInt16BE(head.off + 40), data.readInt16BE(head.off + 42)];
    this.ascent = data.readInt16BE(hhea.off + 4);
    this.descent = data.readInt16BE(hhea.off + 6);
    const nh = data.readUInt16BE(hhea.off + 34);
    for (let i = 0; i < nh; i++) this.advances.push(data.readUInt16BE(hmtx.off + i * 4));
    // cmap: platform 3 / encoding 1 (or 0 Unicode), format 4.
    const n = data.readUInt16BE(cm.off + 2);
    let sub = -1;
    for (let i = 0; i < n; i++) {
      const o = cm.off + 4 + i * 8;
      const pid = data.readUInt16BE(o), eid = data.readUInt16BE(o + 2), so = data.readUInt32BE(o + 4);
      if (data.readUInt16BE(cm.off + so) === 4 && ((pid === 3 && eid === 1) || pid === 0)) { sub = cm.off + so; if (pid === 3) break; }
    }
    if (sub < 0) throw new Error("TTF: нет юникодной cmap формата 4");
    const segX2 = data.readUInt16BE(sub + 6);
    const endO = sub + 14, startO = endO + segX2 + 2, deltaO = startO + segX2, rangeO = deltaO + segX2;
    for (let s = 0; s < segX2 / 2; s++) {
      const end = data.readUInt16BE(endO + s * 2), start = data.readUInt16BE(startO + s * 2);
      const delta = data.readInt16BE(deltaO + s * 2), ro = data.readUInt16BE(rangeO + s * 2);
      for (let c = start; c <= end && c !== 0xffff; c++) {
        let g: number;
        if (ro === 0) g = (c + delta) & 0xffff;
        else {
          const gi = rangeO + s * 2 + ro + (c - start) * 2;
          g = gi + 2 <= data.length ? data.readUInt16BE(gi) : 0;
          if (g !== 0) g = (g + delta) & 0xffff;
        }
        if (g) this.cmap.set(c, g);
      }
    }
  }
  has(cp: number): boolean { return this.cmap.has(cp); }
  gid(cp: number): number { return this.cmap.get(cp) ?? this.cmap.get(0x3f) ?? 0; }
  advance(gid: number): number { return this.advances[Math.min(gid, this.advances.length - 1)] ?? 0; }
  /** Width of a string in points. */
  width(text: string, size: number): number {
    let w = 0;
    for (const ch of text) w += this.advance(this.gid(ch.codePointAt(0)!));
    return (w / this.unitsPerEm) * size;
  }
}

// ------------------------------------------------------------------ PNG images (logo)

/** A decoded PNG (8-bit RGB + optional alpha), embedded as an image XObject with a soft mask. */
export class PdfImage {
  constructor(readonly width: number, readonly height: number, readonly rgb: Buffer, readonly alpha: Buffer | null) {}
  /** Greyscale / RGB / palette / alpha PNGs, 8-bit (palette also 1/2/4-bit), not interlaced. */
  static fromPng(data: Buffer): PdfImage {
    if (data.readUInt32BE(0) !== 0x89504e47) throw new Error("PNG: не PNG");
    let pos = 8, w = 0, h = 0, depth = 8, ctype = 0, interlace = 0;
    let plte: Buffer | null = null, trns: Buffer | null = null;
    const idat: Buffer[] = [];
    while (pos < data.length) {
      const len = data.readUInt32BE(pos), type = data.toString("latin1", pos + 4, pos + 8), body = data.subarray(pos + 8, pos + 8 + len);
      if (type === "IHDR") { w = body.readUInt32BE(0); h = body.readUInt32BE(4); depth = body[8]; ctype = body[9]; interlace = body[12]; }
      else if (type === "PLTE") plte = body;
      else if (type === "tRNS") trns = body;
      else if (type === "IDAT") idat.push(body);
      else if (type === "IEND") break;
      pos += 12 + len;
    }
    if (interlace) throw new Error("PNG: interlaced не поддерживается");
    const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[ctype];
    if (!channels || (ctype !== 3 && depth !== 8)) throw new Error("PNG: формат не поддерживается");
    const raw = inflateSync(Buffer.concat(idat));
    const bitsPP = channels * depth, bpp = Math.max(1, bitsPP >> 3), stride = Math.ceil((w * bitsPP) / 8);
    const out = Buffer.alloc(stride * h);
    for (let y = 0; y < h; y++) {
      const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), row = out.subarray(y * stride, (y + 1) * stride);
      const up = y ? out.subarray((y - 1) * stride, y * stride) : null;
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? row[i - bpp] : 0, b = up ? up[i] : 0, c = up && i >= bpp ? up[i - bpp] : 0;
        let v = src[i];
        if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
        else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
        row[i] = v & 0xff;
      }
    }
    const rgb = Buffer.alloc(w * h * 3), alpha = Buffer.alloc(w * h, 255);
    let hasAlpha = false;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const k = y * w + x, row = y * stride;
      let r: number, g: number, bl: number, al = 255;
      if (ctype === 3) {
        const bit = x * depth, idx = (out[row + (bit >> 3)] >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
        r = plte ? plte[idx * 3] : 0; g = plte ? plte[idx * 3 + 1] : 0; bl = plte ? plte[idx * 3 + 2] : 0;
        if (trns && idx < trns.length) al = trns[idx];
      } else {
        const o = row + x * channels;
        if (channels <= 2) { r = g = bl = out[o]; if (channels === 2) al = out[o + 1]; }
        else { r = out[o]; g = out[o + 1]; bl = out[o + 2]; if (channels === 4) al = out[o + 3]; }
      }
      rgb[k * 3] = r; rgb[k * 3 + 1] = g; rgb[k * 3 + 2] = bl; alpha[k] = al;
      if (al !== 255) hasAlpha = true;
    }
    return new PdfImage(w, h, rgb, hasAlpha ? alpha : null);
  }
}

// ------------------------------------------------------------------ document

type Obj = { id: number; body: Buffer };
const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
const hex4 = (n: number) => n.toString(16).padStart(4, "0");
const num = (n: number) => (Math.round(n * 100) / 100).toString();

export type Rgb = [number, number, number];
export const PAGE_W = 595.28;
export const PAGE_H = 841.89;

export class PdfDoc {
  private readonly pages: string[][] = [];
  private readonly used = new Map<TtfFont, Map<number, number>>(); // font → gid → unicode
  private readonly fonts: TtfFont[] = [];
  private readonly images: PdfImage[] = [];
  private title = "";
  constructor() { this.addPage(); }

  setTitle(t: string) { this.title = t; }
  addPage() { this.pages.push([]); }
  get pageCount() { return this.pages.length; }
  private target: number | null = null;
  private get ops() { return this.pages[this.target ?? this.pages.length - 1]; }
  /** Draw on an earlier page (footers with «page i of n», known only at the end). */
  onPage(i: number, fn: () => void) {
    const prev = this.target;
    this.target = Math.max(0, Math.min(i, this.pages.length - 1));
    try { fn(); } finally { this.target = prev; }
  }
  private fontIndex(f: TtfFont): number {
    let i = this.fonts.indexOf(f);
    if (i < 0) { this.fonts.push(f); i = this.fonts.length - 1; this.used.set(f, new Map()); }
    return i;
  }

  /** Text with its baseline at (x, y) (points from the bottom-left corner). `align: right` anchors the right edge at x. */
  text(font: TtfFont, size: number, x: number, y: number, str: string, o: { color?: Rgb; align?: "left" | "right" | "center" } = {}) {
    if (!str) return;
    const used = this.used.get(font) ?? (this.fontIndex(font), this.used.get(font)!);
    let gids = "";
    for (const ch of str.replace(/[   ]/g, " ")) {
      const cp = ch.codePointAt(0)!;
      const g = font.gid(cp);
      if (cp <= 0xffff && g) used.set(g, font.has(cp) ? cp : 0x3f);
      gids += hex4(g);
    }
    const w = font.width(str, size);
    const px = o.align === "right" ? x - w : o.align === "center" ? x - w / 2 : x;
    const [r, g, b] = o.color ?? [0, 0, 0];
    this.ops.push(`BT ${num(r)} ${num(g)} ${num(b)} rg /F${this.fontIndex(font)} ${num(size)} Tf ${num(px)} ${num(y)} Td <${gids}> Tj ET`);
  }
  line(x1: number, y1: number, x2: number, y2: number, o: { width?: number; color?: Rgb } = {}) {
    const [r, g, b] = o.color ?? [0.8, 0.8, 0.8];
    this.ops.push(`${num(r)} ${num(g)} ${num(b)} RG ${num(o.width ?? 0.5)} w ${num(x1)} ${num(y1)} m ${num(x2)} ${num(y2)} l S`);
  }
  /** Draw an image with its lower-left corner at (x, y), scaled to w × h points. */
  image(img: PdfImage, x: number, y: number, w: number, h: number) {
    let i = this.images.indexOf(img);
    if (i < 0) { this.images.push(img); i = this.images.length - 1; }
    this.ops.push(`q ${num(w)} 0 0 ${num(h)} ${num(x)} ${num(y)} cm /Im${i} Do Q`);
  }
  /** Stroked rectangle (signature boxes, frames). */
  strokeRect(x: number, y: number, w: number, h: number, o: { width?: number; color?: Rgb } = {}) {
    const [r, g, b] = o.color ?? [0.8, 0.8, 0.8];
    this.ops.push(`${num(r)} ${num(g)} ${num(b)} RG ${num(o.width ?? 0.5)} w ${num(x)} ${num(y)} ${num(w)} ${num(h)} re S`);
  }
  rect(x: number, y: number, w: number, h: number, color: Rgb) {
    this.ops.push(`${num(color[0])} ${num(color[1])} ${num(color[2])} rg ${num(x)} ${num(y)} ${num(w)} ${num(h)} re f`);
  }

  toBuffer(): Buffer {
    const objs: Obj[] = [];
    let next = 1;
    const alloc = () => next++;
    const put = (id: number, body: string | Buffer) => objs.push({ id, body: Buffer.isBuffer(body) ? body : Buffer.from(body, "latin1") });
    const stream = (dict: string, data: Buffer) => Buffer.concat([Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`, "latin1"), data, Buffer.from("\nendstream", "latin1")]);

    const catalogId = alloc(), pagesId = alloc();
    const fontIds = this.fonts.map(() => alloc());
    const pageIds = this.pages.map(() => alloc());
    const contentIds = this.pages.map(() => alloc());
    const imageIds = this.images.map(() => alloc());
    const infoId = alloc();

    this.fonts.forEach((f, i) => {
      const used = this.used.get(f)!;
      const type0 = fontIds[i], cid = alloc(), desc = alloc(), file = alloc(), tou = alloc();
      const scale = 1000 / f.unitsPerEm;
      const ws = [...used.keys()].sort((a, b) => a - b).map((g) => `${g} [${Math.round(f.advance(g) * scale)}]`).join(" ");
      const base = `${"ABCDEF"}+${f.name.replace(/[^A-Za-z0-9-]/g, "")}`;
      put(type0, `<< /Type /Font /Subtype /Type0 /BaseFont /${base} /Encoding /Identity-H /DescendantFonts [${cid} 0 R] /ToUnicode ${tou} 0 R >>`);
      put(cid, `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${base} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${desc} 0 R /DW 600 /W [${ws}] /CIDToGIDMap /Identity >>`);
      put(desc, `<< /Type /FontDescriptor /FontName /${base} /Flags 4 /FontBBox [${f.bbox.map((v) => Math.round(v * scale)).join(" ")}] /ItalicAngle 0 /Ascent ${Math.round(f.ascent * scale)} /Descent ${Math.round(f.descent * scale)} /CapHeight ${Math.round(f.ascent * scale * 0.7)} /StemV 80 /FontFile2 ${file} 0 R >>`);
      put(file, stream(`/Filter /FlateDecode /Length1 ${f.data.length}`, deflateSync(f.data)));
      const entries = [...used.entries()].sort((a, b) => a[0] - b[0]);
      const chunks: string[] = [];
      for (let k = 0; k < entries.length; k += 100) chunks.push(`${Math.min(100, entries.length - k)} beginbfchar\n${entries.slice(k, k + 100).map(([g, u]) => `<${hex4(g)}> <${hex4(u)}>`).join("\n")}\nendbfchar`);
      const cmap = `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n${chunks.join("\n")}\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend`;
      put(tou, stream("", Buffer.from(cmap, "latin1")));
    });

    this.images.forEach((img, i) => {
      let smask = "";
      if (img.alpha) {
        const sid = alloc();
        put(sid, stream(`/Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`, deflateSync(img.alpha)));
        smask = ` /SMask ${sid} 0 R`;
      }
      put(imageIds[i], stream(`/Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode${smask}`, deflateSync(img.rgb)));
    });
    const fontRes = this.fonts.map((_, i) => `/F${i} ${fontIds[i]} 0 R`).join(" ");
    const imgRes = this.images.length ? ` /XObject << ${this.images.map((_, i) => `/Im${i} ${imageIds[i]} 0 R`).join(" ")} >>` : "";
    this.pages.forEach((ops, i) => {
      put(pageIds[i], `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << ${fontRes} >>${imgRes} >> /Contents ${contentIds[i]} 0 R >>`);
      put(contentIds[i], stream("/Filter /FlateDecode", deflateSync(Buffer.from(ops.join("\n"), "latin1"))));
    });
    put(pagesId, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`);
    put(catalogId, `<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
    const titleHex = Buffer.from(`﻿${this.title}`, "utf16le").swap16().toString("hex");
    put(infoId, `<< /Title <${titleHex}> /Producer (${esc("Gleb Protko")}) >>`);

    objs.sort((a, b) => a.id - b.id);
    const parts: Buffer[] = [Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n", "latin1")];
    const offsets: number[] = [];
    let pos = parts[0].length;
    for (const o of objs) {
      offsets[o.id] = pos;
      const b = Buffer.concat([Buffer.from(`${o.id} 0 obj\n`, "latin1"), o.body, Buffer.from("\nendobj\n", "latin1")]);
      parts.push(b); pos += b.length;
    }
    const xref = [`xref\n0 ${next}\n0000000000 65535 f \n`];
    for (let id = 1; id < next; id++) xref.push(`${String(offsets[id]).padStart(10, "0")} 00000 n \n`);
    parts.push(Buffer.from(`${xref.join("")}trailer\n<< /Size ${next} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${pos}\n%%EOF\n`, "latin1"));
    return Buffer.concat(parts);
  }
}
