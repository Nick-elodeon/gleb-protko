/** One-page P&L summary (PDF, A4) for the accountant package. Fonts: Manrope from `assets/fonts` (Cyrillic and Latvian letters). */
import { readFileSync } from "node:fs";
import path from "node:path";
import { PAGE_H, PAGE_W, PdfDoc, TtfFont, type Rgb } from "../billing/pdf-writer";
import { pdfMoney } from "../billing/invoice-pdf";
import type { PnlReport } from "./pnl";
import { summaryRows } from "./summary";

let fonts: { regular: TtfFont; bold: TtfFont } | null = null;
function loadFonts() {
  if (fonts) return fonts;
  const dir = path.resolve(process.cwd(), "assets/fonts");
  fonts = { regular: new TtfFont(readFileSync(path.join(dir, "Manrope-Medium.ttf")), "Manrope-Medium"), bold: new TtfFont(readFileSync(path.join(dir, "Manrope-Bold.ttf")), "Manrope-Bold") };
  return fonts;
}
const MUTED: Rgb = [0.4, 0.43, 0.41], SOFT: Rgb = [0.95, 0.96, 0.94];

export function renderPnlPdf(cash: PnlReport, accrual: PnlReport, o: { businessLabel: string; closed: boolean; generatedOn: string }): Buffer {
  const { regular, bold } = loadFonts();
  const doc = new PdfDoc();
  const M = 42, W = PAGE_W - 2 * M;
  doc.setTitle(`P&L ${cash.periodLabel}`);
  let y = PAGE_H - M;
  doc.text(bold, 18, M, y - 14, `Прибыль и убытки: ${cash.periodLabel}`);
  y -= 34;
  doc.text(regular, 9.5, M, y, `${o.businessLabel} · EUR · ${o.closed ? "месяц закрыт" : "предварительные данные (период не закрыт)"} · сформировано ${o.generatedOn}`, { color: MUTED });
  y -= 26;
  const cCash = M + W - 110, cAcc = M + W;
  doc.rect(M, y - 6, W, 20, SOFT);
  doc.text(bold, 9, M + 6, y, "Строка", { color: MUTED });
  doc.text(bold, 9, cCash, y, "Cash", { color: MUTED, align: "right" });
  doc.text(bold, 9, cAcc, y, "Accrual", { color: MUTED, align: "right" });
  y -= 22;
  for (const r of summaryRows(cash, accrual)) {
    if (y < 90) { doc.addPage(); y = PAGE_H - M; }
    if (r.style === "head") { y -= 6; doc.text(bold, 10.5, M, y, r.label); y -= 16; continue; }
    const f = r.style === "total" ? bold : regular;
    const color: Rgb | undefined = r.style === "info" ? MUTED : undefined;
    doc.text(f, r.style === "total" ? 10 : 9.5, M + (r.style === "line" || r.style === "info" ? 12 : 0), y, r.label, { color });
    if (r.cash !== null) doc.text(f, 9.5, cCash, y, pdfMoney(r.cash, false), { align: "right", color });
    if (r.accrual !== null) doc.text(f, 9.5, cAcc, y, pdfMoney(r.accrual, false), { align: "right", color });
    if (r.style === "total") doc.line(M, y - 5, M + W, y - 5, { color: [0.85, 0.87, 0.84] });
    y -= r.style === "total" ? 19 : 15;
  }
  y -= 8;
  const notes = [
    "Cash: поступления по журналу платежей (PVN по счетам выделен), расходы по дате расхода. Accrual: выручка по счетам, готовым заказам без счёта и оплатам на месте.",
    "PVN в отчёте — ориентир для бухгалтера из счетов и расходов, это не декларация. Числа посчитаны программой по документам, без ИИ.",
  ];
  for (const n of notes) { if (y < 60) { doc.addPage(); y = PAGE_H - M; } for (const l of wrapText(regular, n, 8.5, W)) { doc.text(regular, 8.5, M, y, l, { color: MUTED }); y -= 11; } y -= 3; }
  return doc.toBuffer();
}

function wrapText(font: TtfFont, text: string, size: number, maxW: number): string[] {
  const out: string[] = [];
  let cur = "";
  for (const w of text.split(/\s+/)) { const t = cur ? `${cur} ${w}` : w; if (font.width(t, size) <= maxW) cur = t; else { out.push(cur); cur = w; } }
  if (cur) out.push(cur);
  return out;
}
