/** Invoice → PDF (server-side, A4). Fonts: Manrope (Cyrillic + Latvian diacritics) from `assets/fonts`. */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Invoice, InvoiceLine, InvoiceParty } from "../db/schema";
import { PAGE_H, PAGE_W, PdfDoc, TtfFont, type Rgb } from "./pdf-writer";
import { it, type Lang } from "./texts";

let fonts: { regular: TtfFont; bold: TtfFont } | null = null;
function loadFonts() {
  if (fonts) return fonts;
  const dir = path.resolve(process.cwd(), "assets/fonts");
  fonts = {
    regular: new TtfFont(readFileSync(path.join(dir, "Manrope-Medium.ttf")), "Manrope-Medium"),
    bold: new TtfFont(readFileSync(path.join(dir, "Manrope-Bold.ttf")), "Manrope-Bold"),
  };
  return fonts;
}

/** `1 240,50 €` with plain spaces and a hyphen minus (every glyph exists in the font). */
export function pdfMoney(cents: number, withSymbol = true): string {
  const neg = cents < 0;
  const a = Math.abs(Math.round(cents));
  const whole = String(Math.floor(a / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  return `${neg ? "-" : ""}${whole},${String(a % 100).padStart(2, "0")}${withSymbol ? " €" : ""}`;
}
const fmtQty = (q: string) => { const n = Number(q); return Number.isInteger(n) ? String(n) : String(n).replace(".", ","); };
const fmtDate = (d: string | null) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : "");

function wrap(font: TtfFont, text: string, size: number, maxW: number): string[] {
  const out: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    let cur = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const t = cur ? `${cur} ${word}` : word;
      if (font.width(t, size) <= maxW) { cur = t; continue; }
      if (cur) out.push(cur);
      // a single word wider than the column: cut it by characters
      let piece = "";
      for (const ch of word) {
        if (font.width(piece + ch, size) > maxW && piece) { out.push(piece); piece = ch; } else piece += ch;
      }
      cur = piece;
    }
    out.push(cur);
  }
  return out;
}

const INK: Rgb = [0.1, 0.12, 0.11], MUTED: Rgb = [0.4, 0.43, 0.41], BAD: Rgb = [0.75, 0.15, 0.12], SOFT: Rgb = [0.95, 0.96, 0.94];

export type InvoicePdfInput = { invoice: Invoice; lines: InvoiceLine[]; sellerMissing?: boolean };

export function renderInvoicePdf({ invoice: inv, lines, sellerMissing }: InvoicePdfInput): Buffer {
  const { regular, bold } = loadFonts();
  const lang = inv.language as Lang;
  const t = (k: Parameters<typeof it>[1]) => it(lang, k);
  const doc = new PdfDoc();
  const M = 42, W = PAGE_W - 2 * M, BOTTOM = 60;
  let y = PAGE_H - M;
  const isCredit = inv.kind === "credit";
  const title = `${isCredit ? t("credit") : t("invoice")} ${inv.number ?? ""}`.trim();
  doc.setTitle(title);

  // header
  doc.text(bold, 20, M, y - 14, title);
  const meta: [string, string][] = [[t("issued"), fmtDate(inv.issueDate)], [t("due"), fmtDate(inv.dueDate)]];
  let my = y - 14;
  for (const [k, v] of meta) { if (!v) continue; doc.text(regular, 9, PAGE_W - M - 80, my, k, { color: MUTED, align: "right" }); doc.text(bold, 10, PAGE_W - M, my, v, { align: "right" }); my -= 14; }
  y -= 44;
  doc.line(M, y, PAGE_W - M, y, { color: [0.85, 0.87, 0.84] });
  y -= 18;

  // parties
  const party = (p: InvoiceParty, label: string, x: number, bank: boolean): number => {
    let py = y;
    doc.text(regular, 8, x, py, label.toUpperCase(), { color: MUTED });
    py -= 14;
    doc.text(bold, 11, x, py, p.name || "—");
    py -= 14;
    const rows = [p.address, p.regNo && `${t("reg")} ${p.regNo}`, p.vatNo && `${t("vatNo")} ${p.vatNo}`, p.phone && `${t("phone")} ${p.phone}`, p.email, bank && p.iban && `${t("iban")} ${p.iban}`, bank && p.bank && `${t("bank")} ${p.bank}`].filter(Boolean) as string[];
    for (const r of rows) for (const l of wrap(regular, r, 9, W / 2 - 16)) { doc.text(regular, 9, x, py, l); py -= 12; }
    return py;
  };
  const yl = party(inv.seller, t("seller"), M, false);
  const yr = party(inv.buyer, t("buyer"), M + W / 2 + 8, false);
  y = Math.min(yl, yr) - 6;
  if (sellerMissing || !inv.seller.name) { doc.text(bold, 9, M, y, t("noSeller"), { color: BAD }); y -= 16; }
  y -= 8;

  // table
  const cols = { n: M, title: M + 22, qty: M + W - 205, unit: M + W - 160, price: M + W - 80, sum: M + W };
  const header = () => {
    doc.rect(M, y - 6, W, 20, SOFT);
    doc.text(bold, 8.5, cols.n + 4, y, "#", { color: MUTED });
    doc.text(bold, 8.5, cols.title, y, t("item"), { color: MUTED });
    doc.text(bold, 8.5, cols.qty + 36, y, t("qty"), { color: MUTED, align: "right" });
    doc.text(bold, 8.5, cols.unit, y, t("unit"), { color: MUTED });
    doc.text(bold, 8.5, cols.price, y, t("price"), { color: MUTED, align: "right" });
    doc.text(bold, 8.5, cols.sum, y, t("sum"), { color: MUTED, align: "right" });
    y -= 22;
  };
  header();
  lines.forEach((l, i) => {
    const ls = wrap(regular, l.title, 9.5, cols.qty - cols.title - 4);
    const h = Math.max(1, ls.length) * 12 + 6;
    if (y - h < BOTTOM + 120) { doc.addPage(); y = PAGE_H - M; header(); }
    doc.text(regular, 9, cols.n + 4, y, String(i + 1), { color: MUTED });
    ls.forEach((s, k) => doc.text(regular, 9.5, cols.title, y - k * 12, s));
    doc.text(regular, 9.5, cols.qty + 36, y, fmtQty(l.qty), { align: "right" });
    doc.text(regular, 9.5, cols.unit, y, l.unit);
    doc.text(regular, 9.5, cols.price, y, pdfMoney(l.priceCents, false), { align: "right" });
    doc.text(bold, 9.5, cols.sum, y, pdfMoney(l.totalCents, false), { align: "right" });
    y -= h;
    doc.line(M, y + 4, PAGE_W - M, y + 4, { color: [0.9, 0.91, 0.89] });
  });
  y -= 10;

  // totals
  if (y < BOTTOM + 150) { doc.addPage(); y = PAGE_H - M; }
  const tx = M + W - 190;
  const row = (k: string, v: string, strong = false, color?: Rgb) => {
    doc.text(strong ? bold : regular, strong ? 11 : 9.5, tx, y, k, { color: color ?? (strong ? INK : MUTED) });
    doc.text(bold, strong ? 12 : 9.5, cols.sum, y, v, { align: "right", color });
    y -= strong ? 20 : 14;
  };
  if (inv.discountCents !== 0) { row(t("subtotal"), pdfMoney(inv.subtotalCents)); row(`${t("discount")}${inv.discountLabel ? ` (${inv.discountLabel})` : ""} ${Number(inv.discountPercent) ? `${String(Number(inv.discountPercent)).replace(".", ",")} %` : ""}`.trim(), pdfMoney(-inv.discountCents)); }
  if (inv.vat.mode !== "off") { row(t("net"), pdfMoney(inv.netCents)); row(`${t("vat")} ${String(inv.vat.rate).replace(".", ",")} %`, pdfMoney(inv.vatCents)); }
  doc.line(tx, y + 12, M + W, y + 12, { color: INK, width: 0.8 });
  row(t("total"), pdfMoney(inv.totalCents), true);
  if (inv.paidCents > 0 && !isCredit) { row(t("paid"), pdfMoney(inv.paidCents)); row(t("left"), pdfMoney(inv.totalCents - inv.paidCents), false, INK); }
  doc.text(regular, 8.5, M + W, y + 6, inv.vat.mode === "included" ? t("vatIncl") : inv.vat.mode === "excluded" ? t("vatExcl") : t("vatOff"), { color: MUTED, align: "right" });
  y -= 20;

  // payment details
  const s = inv.seller;
  if (!isCredit && (s.iban || s.bank)) {
    if (y < BOTTOM + 70) { doc.addPage(); y = PAGE_H - M; }
    doc.rect(M, y - 52, W, 58, SOFT);
    doc.text(bold, 9, M + 10, y - 8, t("seller").toUpperCase(), { color: MUTED });
    if (s.iban) doc.text(bold, 10.5, M + 10, y - 24, `${t("iban")} ${s.iban}`);
    if (s.bank) doc.text(regular, 9.5, M + 10, y - 38, `${t("bank")}: ${s.bank}`);
    doc.text(regular, 9.5, M + W - 10, y - 24, `${t("reference")} ${inv.number ?? ""}`, { align: "right" });
    y -= 70;
  }
  if (inv.note.trim()) for (const l of wrap(regular, inv.note, 9, W)) { if (y < BOTTOM) { doc.addPage(); y = PAGE_H - M; } doc.text(regular, 9, M, y, l, { color: MUTED }); y -= 12; }
  doc.text(regular, 8, M, 36, `${s.name}${s.regNo ? `, ${t("reg")} ${s.regNo}` : ""}`, { color: MUTED });
  return doc.toBuffer();
}
