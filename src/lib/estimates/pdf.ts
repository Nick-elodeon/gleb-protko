/**
 * «Cenu pielikums» — the client's price appendix of an estimate, A4 PDF on the server (the panel's own PDF writer, Manrope with
 * Latvian diacritics and Cyrillic, the HomeStory logo from Tame.xlsx). The same blocks and order as the sheet «Tāme»: requisites,
 * Nr./date, client, «Pasūtījuma parametri», «Detalizēti parametri» per room, «Papildus pakalpojumi», montāža, transports,
 * piezīmes, delivery / montage choice, signatures. Never the internal cost section, never the prepayment schedule (office only).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { PAGE_H, PAGE_W, PdfDoc, PdfImage, TtfFont, type Rgb } from "../billing/pdf-writer";
import { pdfMoney } from "../billing/invoice-pdf";
import type { EstimateResult, LineResult } from "./calc";
import { attachedTo } from "./attach";
import type { EstimateDoc, EstimateLang } from "./types";
import { wordIn, wordsIn } from "./words";
import { feeName } from "../suppliers/transport";

export type PdfCompany = { name: string; regNo: string; vatNo: string; address: string; phone: string; email: string; iban: string; bank: string };

/** Requisites printed on the sheet (F1 of «Tāme»): used when «Реквизиты» in the settings are empty. */
export const SHEET_COMPANY: PdfCompany = {
  name: "SIA “HOMESTORY”", regNo: "44103132266", vatNo: "LV44103132266", address: "Rīga, Brīvības iela 148A – 2, LV-1012", phone: "", email: "", iban: "", bank: "",
};

const L = {
  lv: {
    appendix: "Cenu pielikums", spec: "Pasūtījuma specifikācija Nr.", of: "no", reg: "Reģistrācijas numurs", vat: "PVN numurs",
    client: "Pasūtītājs (V., Uzv.)", address: "Adrese", phone: "Telefona numurs", orderNo: "Pasūtījuma numurs", orderDate: "Pasūtījuma datums", early: "Priekšlaicīga pasūtījuma izpilde",
    params: "Pasūtījuma parametri", product: "Izstrādājuma veids", windows: "Logu skaits", montage: "Montāža", transport: "Transporta pakalpojumi",
    total: "Kopējā summa", discount: "Atlaide", totalDisc: "Kopējā summa ar piemēroto atlaidi", vatIn: "T. sk. PVN", detail: "Detalizēti parametri",
    room: "Istabas nosaukums", width: "Loga platums", height: "Loga augstums", cornice: "Karnīze", name: "Nosaukums", kind: "Veids", qty: "Skaits/metri",
    price: "Cena, EUR", lineDisc: "Atlaide", sum: "Kopējā summa, EUR", kopa: "KOPĀ", vatLine: "t.sk. PVN", extras: "Papildus pakalpojumi", montageFee: "Montāžas maksa",
    posTotal: "Kopējā summa", perWindow: "par logu", notes: "Piezīmes", delivery: "Piegāde uz adresi", self: "Klients patstāvīgi", company: "Uzņēmums piegādā",
    noMontage: "Bez montāžas", withMontage: "Ar montāžu", agree: "Pasūtījums sastādīts pareizi, izmēriem un veidam piekrītu", master: "Uzvārds, meistara paraksts",
    customer: "Uzvārds, pasūtītāja paraksts",
    page: "Lapa", m: "m", floors: "Stāvu skaits",
    lines: { fabric: "Audums", work: "Darbs", tape: "Lenta", hooks: "Furnitūra" }, hooksKind: "āķi",
  },
  ru: {
    appendix: "Ценовое приложение", spec: "Спецификация заказа №", of: "от", reg: "Регистрационный номер", vat: "Номер плательщика НДС",
    client: "Заказчик (имя, фамилия)", address: "Адрес", phone: "Телефон", orderNo: "Номер заказа", orderDate: "Дата заказа", early: "Досрочное выполнение заказа",
    params: "Параметры заказа", product: "Вид изделия", windows: "Количество окон", montage: "Монтаж", transport: "Транспортные услуги",
    total: "Общая сумма", discount: "Скидка", totalDisc: "Общая сумма с учётом скидки", vatIn: "В т. ч. НДС", detail: "Подробные параметры",
    room: "Помещение", width: "Ширина окна", height: "Высота окна", cornice: "Карниз", name: "Наименование", kind: "Вид", qty: "Кол-во/метры",
    price: "Цена, EUR", lineDisc: "Скидка", sum: "Сумма, EUR", kopa: "ИТОГО", vatLine: "в т.ч. НДС", extras: "Дополнительные услуги", montageFee: "Стоимость монтажа",
    posTotal: "Общая сумма", perWindow: "за окно", notes: "Примечания", delivery: "Доставка по адресу", self: "Клиент самостоятельно", company: "Доставляет компания",
    noMontage: "Без монтажа", withMontage: "С монтажом", agree: "Заказ составлен верно, с размерами и видом согласен(-на)", master: "Фамилия, подпись мастера",
    customer: "Фамилия, подпись заказчика",
    page: "Стр.", m: "м", floors: "Количество этажей",
    lines: { fabric: "Ткань", work: "Работа", tape: "Лента", hooks: "Фурнитура" }, hooksKind: "крючки",
  },
  en: {
    appendix: "Price appendix", spec: "Order specification No.", of: "of", reg: "Registration No.", vat: "VAT No.",
    client: "Customer (name, surname)", address: "Address", phone: "Phone", orderNo: "Order number", orderDate: "Order date", early: "Early execution of the order",
    params: "Order parameters", product: "Product type", windows: "Number of windows", montage: "Installation", transport: "Transport services",
    total: "Total amount", discount: "Discount", totalDisc: "Total with discount", vatIn: "Incl. VAT", detail: "Detailed parameters",
    room: "Room", width: "Window width", height: "Window height", cornice: "Cornice", name: "Item", kind: "Type", qty: "Qty/metres",
    price: "Price, EUR", lineDisc: "Discount", sum: "Amount, EUR", kopa: "TOTAL", vatLine: "incl. VAT", extras: "Additional services", montageFee: "Installation fee",
    posTotal: "Total", perWindow: "per window", notes: "Notes", delivery: "Delivery to the address", self: "Customer collects", company: "Company delivers",
    noMontage: "Without installation", withMontage: "With installation", agree: "The order is drawn up correctly; I agree with the sizes and type", master: "Surname, master's signature",
    customer: "Surname, customer's signature",
    page: "Page", m: "m", floors: "Floors",
    lines: { fabric: "Fabric", work: "Work", tape: "Tape", hooks: "Hardware" }, hooksKind: "hooks",
  },
} as const;
export const PDF_LANGS = Object.keys(L) as EstimateLang[];

/** Rooms, product types and prepayment rows in the PDF language (src/lib/estimates/words.ts); unknown names as typed. */
const word = (s: string, lang: EstimateLang) => wordIn(s, lang);
const words = (s: string, lang: EstimateLang) => wordsIn(s, lang);

let fonts: { regular: TtfFont; bold: TtfFont } | null = null;
let logo: PdfImage | null | undefined;
function assets() {
  const root = process.cwd();
  if (!fonts) {
    const dir = path.resolve(root, "assets/fonts");
    fonts = { regular: new TtfFont(readFileSync(path.join(dir, "Manrope-Medium.ttf")), "Manrope-Medium"), bold: new TtfFont(readFileSync(path.join(dir, "Manrope-Bold.ttf")), "Manrope-Bold") };
  }
  if (logo === undefined) {
    try { logo = PdfImage.fromPng(readFileSync(path.resolve(root, "assets/estimates/homestory-logo.png"))); } catch (e) { console.error("[estimate-pdf] logo", e); logo = null; }
  }
  return { ...fonts, logo };
}

const INK: Rgb = [0.1, 0.11, 0.11], MUTED: Rgb = [0.42, 0.44, 0.43], SOFT: Rgb = [0.95, 0.95, 0.94], LINE: Rgb = [0.85, 0.85, 0.83], DARK: Rgb = [0, 0, 0];
const fmtDate = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : d);
const fmtQty = (n: number) => { const r = Math.round(n * 1000) / 1000; return Number.isInteger(r) ? String(r) : String(r).replace(".", ","); };
const money = (c: number) => pdfMoney(c, false);

function wrap(font: TtfFont, text: string, size: number, maxW: number): string[] {
  const out: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    let cur = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const t = cur ? `${cur} ${word}` : word;
      if (font.width(t, size) <= maxW) { cur = t; continue; }
      if (cur) out.push(cur);
      cur = word;
    }
    out.push(cur);
  }
  return out;
}

/**
 * The fee lines as the client sees them: a supplier's transport is just «Transports» (audit 16.12 — never «(ZALUZI.LV)»), in the PDF
 * language; lines of the same printed name are one line (transport of two suppliers → one «Transports» with their sum).
 */
export function pdfFees(doc: Pick<EstimateDoc, "fees">, lang: EstimateLang): { name: string; price: number }[] {
  const out: { name: string; price: number }[] = [];
  for (const f of doc.fees) {
    if (!(f.price > 0)) continue;
    const name = word(feeName(f), lang);
    const same = out.find((x) => x.name.trim().toLowerCase() === name.trim().toLowerCase() && name.trim());
    if (same) same.price += f.price; else out.push({ name, price: f.price });
  }
  return out;
}

type PdfLine = ({ line: LineResult } | { extra: { name: string; variant: string; price: number; discount: number } }) & { qty: number; total: number };
/** One printed table of a window: a product block (its own lines, then the rows attached to it) or «Papildus pakalpojumi». */
export type PdfTable = { block: number | null; rows: PdfLine[]; total: number; vat: number };

/**
 * The tables of a window as the client PDF prints them (owner 16.12, №439): lining, sewn-on trims and the bottom fabric are rows of
 * their curtain's block (right after its fabric / work / tape / hooks, the block's KOPĀ includes them); only the rest is printed
 * under «Papildus pakalpojumi». The money is calc's: rows only move between tables, their VAT is the extras' VAT split by amount,
 * so the window total and the sum of the tables stay exactly calc's.
 */
export function pdfTables(p: EstimateDoc["positions"][number], pr: EstimateResult["positions"][number]): PdfTable[] {
  const live = p.extras.map((e, j) => ({ e, x: pr.extras[j], to: attachedTo(p, e) })).filter(({ x }) => x && (x.qty > 0 || x.total > 0));
  const vatOf = (sum: number) => (pr.extrasTotal ? Math.round((pr.extrasVat * sum) / pr.extrasTotal) : 0);
  const asRow = ({ e, x }: (typeof live)[number]): PdfLine => ({ extra: { name: e.name, variant: e.variant, price: e.price, discount: e.discount }, qty: x.qty, total: x.total });
  const out: PdfTable[] = [];
  let movedVat = 0;
  pr.blocks.forEach((b, bi) => {
    const ls: PdfLine[] = b.lines.filter((l) => l.qty > 0 || l.total > 0).map((l) => ({ line: l, qty: l.qty, total: l.total }));
    const own = live.filter((r) => r.to === bi);
    if (!ls.length && !own.length) return;
    const ownSum = own.reduce((s, r) => s + r.x.total, 0);
    const ownVat = own.length ? vatOf(ownSum) : 0;
    movedVat += ownVat;
    out.push({ block: bi, rows: [...ls, ...own.map(asRow)], total: b.total + ownSum, vat: b.vat + ownVat });
  });
  const rest = live.filter((r) => r.to === null);
  if (rest.length) out.push({ block: null, rows: rest.map(asRow), total: rest.reduce((s, r) => s + r.x.total, 0), vat: pr.extrasVat - movedVat });
  return out;
}

export function renderEstimatePdf(doc: EstimateDoc, r: EstimateResult, o: { company: PdfCompany; lang?: EstimateLang }): Buffer {
  const lang = o.lang ?? doc.language ?? "lv";
  const t = L[lang] ?? L.lv;
  const { regular, bold, logo: img } = assets();
  const pdf = new PdfDoc();
  const M = 40, W = PAGE_W - 2 * M, BOTTOM = 56;
  let y = PAGE_H - M;
  const c = o.company;
  const title = `${t.spec} ${doc.number}${doc.date ? ` ${t.of} ${fmtDate(doc.date)}` : ""}`;
  pdf.setTitle(`${t.appendix} — ${title}`);
  const need = (h: number) => { if (y - h < BOTTOM) { pdf.addPage(); y = PAGE_H - M; } };

  // ---- header: logo + requisites (F1 of the sheet)
  const logoH = 50, logoW = img ? (img.width / img.height) * logoH : 0;
  if (img) pdf.image(img, M, y - logoH, logoW, logoH);
  const req = [c.name, `${t.reg}: ${c.regNo}`, c.vatNo ? `${t.vat}: ${c.vatNo}` : "", c.address, [c.phone, c.email].filter(Boolean).join(" · ")].filter((x) => x && !/:\s*$/.test(x));
  let ry = y - 10;
  req.forEach((line, i) => { pdf.text(i ? regular : bold, i ? 8.5 : 11, PAGE_W - M, ry, line, { align: "right", color: i ? MUTED : INK }); ry -= i ? 11 : 14; });
  y = Math.min(y - logoH, ry) - 18;
  pdf.text(regular, 9, M, y, t.appendix.toUpperCase(), { color: MUTED });
  y -= 18;
  pdf.text(bold, 15, M, y, title);
  y -= 12;
  pdf.line(M, y, PAGE_W - M, y, { color: DARK, width: 1.2 });
  y -= 18;

  // ---- client (C6..C8 / H6..H8)
  const kv = (x: number, yy: number, k: string, v: string, w: number) => {
    pdf.text(regular, 8, x, yy, k, { color: MUTED });
    const ls = wrap(bold, v || "—", 9.5, w);
    ls.slice(0, 4).forEach((s, i) => pdf.text(bold, 9.5, x, yy - 12 - i * 11, i === 3 && ls.length > 4 ? `${s}…` : s));
    return 12 + Math.min(4, ls.length) * 11 + 6;
  };
  const colW = W / 2 - 10;
  let yl = y, yr = y;
  yl -= kv(M, yl, t.client, doc.client.name, colW);
  yl -= kv(M, yl, t.address, doc.client.address, colW);
  yl -= kv(M, yl, t.phone, doc.client.phone, colW);
  yr -= kv(M + W / 2 + 10, yr, t.orderNo, doc.orderNo, colW);
  yr -= kv(M + W / 2 + 10, yr, t.orderDate, fmtDate(doc.orderDate), colW);
  yr -= kv(M + W / 2 + 10, yr, t.early, doc.early, colW);
  y = Math.min(yl, yr) - 6;

  // ---- Pasūtījuma parametri (C11..J15)
  const boxH = 74;
  need(boxH + 30);
  pdf.text(bold, 11, M, y, t.params);
  y -= 10;
  pdf.rect(M, y - boxH, W, boxH, SOFT);
  const row = (x: number, yy: number, k: string, v: string, strong = false, w = W / 2 - 24) => {
    pdf.text(regular, 9, x, yy, k, { color: MUTED });
    pdf.text(strong ? bold : regular, strong ? 10.5 : 9.5, x + w, yy, v, { align: "right" });
  };
  let by = y - 16;
  const lx = M + 12, rx = M + W / 2 + 12;
  row(lx, by, t.product, words(r.productType, lang) || "—"); row(rx, by, t.total, money(r.total)); by -= 15;
  row(lx, by, t.windows, String(r.windows)); row(rx, by, t.discount, doc.discount ? `${fmtQty(doc.discount)} % (−${money(r.discount)})` : "—"); by -= 15;
  row(lx, by, t.montage, doc.montageMode === "with" ? money(r.montage) : t.noMontage); row(rx, by, t.totalDisc, `${money(r.totalWithDiscount)} €`, true); by -= 15;
  row(lx, by, t.transport, doc.delivery.mode === "client" ? t.self : money(r.delivery)); row(rx, by, t.vatIn, money(r.vat));
  y -= boxH + 16;
  for (const f of pdfFees(doc, lang)) { pdf.text(regular, 9, lx, y, f.name || "—", { color: MUTED }); pdf.text(regular, 9.5, lx + W / 2 - 24, y, money(f.price), { align: "right" }); y -= 13; }
  if (doc.floors > 1) { pdf.text(regular, 9, lx, y, `${t.floors}: ${doc.floors}`, { color: MUTED }); y -= 13; }
  y -= 14;

  // ---- Detalizēti parametri, per position
  // Table geometry from the font metrics: `cur` is the TOP of the next element; every row is padding + text (ascent … descent)
  // + padding, and its rule is drawn at the row's bottom, so a rule never touches the text above or below it. Headings and the
  // grey header band get space before them, so a heading is never clipped by the band.
  const em = regular.unitsPerEm;
  const asc = (size: number) => (regular.ascent / em) * size;
  const desc = (size: number) => (-regular.descent / em) * size;
  const PAD = 3.5, LH = 10.5, BAND = 17;
  let cur = y + asc(11);
  const needC = (h: number) => { if (cur - h < BOTTOM) { pdf.addPage(); cur = PAGE_H - M; } };
  const heading = (text: string, font: TtfFont, size: number, before: number, after: number, color?: Rgb) => {
    needC(before + asc(size) + desc(size) + after + BAND + 30);
    cur -= before;
    const base = cur - asc(size);
    pdf.text(font, size, M, base, text, color ? { color } : {});
    cur = base - desc(size) - after;
  };
  const cols = { name: M + 4, kind: M + 92, qty: M + W - 230, price: M + W - 150, disc: M + W - 92, sum: M + W - 4 };
  const anyDisc = r.positions.some((p) => p.blocks.some((b) => b.lines.some((l) => l.discount > 0))) || doc.positions.some((p) => p.extras.some((e) => e.discount > 0));
  const head = () => {
    needC(BAND + 30);
    pdf.rect(M, cur - BAND, W, BAND, SOFT);
    const base = cur - (BAND + asc(7.5) - desc(7.5)) / 2;
    pdf.text(bold, 7.5, cols.name, base, t.name, { color: MUTED });
    pdf.text(bold, 7.5, cols.kind, base, t.kind, { color: MUTED });
    pdf.text(bold, 7.5, cols.qty, base, t.qty, { color: MUTED, align: "right" });
    pdf.text(bold, 7.5, cols.price, base, t.price, { color: MUTED, align: "right" });
    if (anyDisc) pdf.text(bold, 7.5, cols.disc, base, t.lineDisc, { color: MUTED, align: "right" });
    pdf.text(bold, 7.5, cols.sum, base, t.sum, { color: MUTED, align: "right" });
    cur -= BAND;
  };
  const line = (name: string, kind: string, qty: number, price: number, disc: number, sum: number) => {
    const ks = wrap(regular, kind, 8.5, cols.qty - cols.kind - 46);
    const ns = wrap(regular, name, 8.5, cols.kind - cols.name - 6);
    const n = Math.max(1, ks.length, ns.length);
    const rowH = PAD + asc(8.5) + (n - 1) * LH + desc(8.5) + PAD;
    if (cur - rowH < BOTTOM) { pdf.addPage(); cur = PAGE_H - M; head(); }
    const base = cur - PAD - asc(8.5);
    ns.forEach((s2, i) => pdf.text(regular, 8.5, cols.name, base - i * LH, s2));
    ks.forEach((s2, i) => pdf.text(regular, 8.5, cols.kind, base - i * LH, s2));
    pdf.text(regular, 8.5, cols.qty, base, fmtQty(qty), { align: "right" });
    pdf.text(regular, 8.5, cols.price, base, money(price), { align: "right" });
    if (anyDisc) pdf.text(regular, 8.5, cols.disc, base, disc ? `${fmtQty(disc)} %` : "", { align: "right" });
    pdf.text(regular, 8.5, cols.sum, base, money(sum), { align: "right" });
    cur -= rowH;
    pdf.line(M, cur, PAGE_W - M, cur, { color: LINE, width: 0.4 });
  };
  /** «KOPĀ» + «t.sk. PVN» under a table, right aligned. */
  const total = (k: string, v: number, vat: number) => {
    needC(32);
    const b1 = cur - PAD - asc(9);
    pdf.text(bold, 8.5, cols.price, b1, k, { align: "right" });
    pdf.text(bold, 9, cols.sum, b1, money(v), { align: "right" });
    const b2 = b1 - desc(9) - 2 - asc(7.5);
    pdf.text(regular, 7.5, cols.price, b2, t.vatLine, { align: "right", color: MUTED });
    pdf.text(regular, 7.5, cols.sum, b2, money(vat), { align: "right", color: MUTED });
    cur = b2 - desc(7.5) - 8;
  };
  heading(t.detail, bold, 11, 0, 4);
  doc.positions.forEach((p, i) => {
    const pr = r.positions[i];
    const name = [word(p.room.trim(), lang) || `#${i + 1}`, words(p.productType.trim(), lang)].filter(Boolean).join(" · ");
    heading(`${t.room}: ${name}`, bold, 10, i ? 12 : 6, 2);
    const dims = [
      `${t.windows}: ${pr.windows}`,
      p.width ? `${t.width}: ${fmtQty(p.width)} ${t.m}` : "", p.height ? `${t.height}: ${fmtQty(p.height)} ${t.m}` : "",
      p.cornice ? `${t.cornice}: ${fmtQty(p.cornice)} ${t.m}` : "",
    ].filter(Boolean).join("   ");
    heading(dims, regular, 8.5, 0, 6, MUTED);
    for (const tb of pdfTables(p, pr)) {
      if (tb.block === null) heading(`${t.extras}:`, bold, 9, 6, 5);
      head();
      // «Furnitūra» without a «Veids» says what it is (review 16.12: āķi / крючки / hooks)
      for (const row of tb.rows) {
        if ("line" in row) line(t.lines[row.line.key], words(row.line.name, lang) || (row.line.key === "hooks" ? t.hooksKind : ""), row.qty, row.line.price, row.line.discount, row.total);
        else line(word(row.extra.name, lang), words(row.extra.variant, lang), row.qty, row.extra.price, row.extra.discount, row.total);
      }
      total(t.kopa, tb.total, tb.vat);
    }
    // montage fee and the position total stay together on one page
    needC((pr.montage > 0 ? 20 : 0) + 44);
    if (pr.montage > 0) {
      const b0 = cur - PAD - asc(9);
      pdf.text(regular, 9, cols.price, b0, t.montageFee, { align: "right" });
      pdf.text(bold, 9, cols.sum, b0, money(pr.montage), { align: "right" });
      cur = b0 - desc(9) - 4;
    }
    cur -= 3;
    pdf.line(M + W / 2, cur, PAGE_W - M, cur, { color: INK, width: 0.8 });
    const b1 = cur - 5 - asc(10.5);
    const k = pr.windows > 1 ? `${t.posTotal} (${money(pr.perWindow)} ${t.perWindow} × ${pr.windows})` : t.posTotal;
    pdf.text(bold, 9.5, cols.price, b1, k, { align: "right" });
    pdf.text(bold, 10.5, cols.sum, b1, money(pr.total), { align: "right" });
    const b2 = b1 - desc(10.5) - 2 - asc(7.5);
    pdf.text(regular, 7.5, cols.price, b2, t.vatLine, { align: "right", color: MUTED });
    pdf.text(regular, 7.5, cols.sum, b2, money(pr.vat), { align: "right", color: MUTED });
    cur = b2 - desc(7.5) - 10;
  });
  y = cur - asc(9.5) - 6;

  // ---- notes (C53)
  if (doc.notes.trim()) {
    const ls = wrap(regular, doc.notes, 9, W);
    need(20 + Math.min(ls.length, 6) * 11);
    pdf.text(bold, 9.5, M, y, `${t.notes}:`);
    y -= 13;
    for (const s of ls) { need(12); pdf.text(regular, 9, M, y, s); y -= 11; }
    y -= 8;
  }

  // ---- delivery / montage choice (C57..I59)
  need(60);
  const box = (x: number, yy: number, on: boolean, label: string) => {
    pdf.strokeRect(x, yy - 2, 9, 9, { color: INK, width: 0.7 });
    if (on) { pdf.line(x + 1.5, yy + 2.5, x + 3.8, yy, { color: INK, width: 1.2 }); pdf.line(x + 3.8, yy, x + 7.8, yy + 6, { color: INK, width: 1.2 }); }
    pdf.text(regular, 9, x + 14, yy, label);
  };
  pdf.text(bold, 9.5, M, y, t.delivery);
  pdf.text(bold, 9.5, M + W / 2, y, t.montage);
  y -= 16;
  box(M, y, doc.delivery.mode === "client", t.self); box(M + W / 2, y, doc.montageMode === "without", t.noMontage);
  y -= 15;
  box(M, y, doc.delivery.mode === "company", `${t.company}${doc.delivery.place ? ` (${doc.delivery.place})` : ""}${doc.delivery.mode === "company" && r.delivery ? ` — ${money(r.delivery)} €` : ""}`);
  box(M + W / 2, y, doc.montageMode === "with", t.withMontage);
  y -= 30;

  // ---- signatures (G65, C68 / H68)
  need(70);
  pdf.text(regular, 9, M, y, t.agree);
  y -= 34;
  pdf.line(M, y, M + W / 2 - 20, y, { color: INK, width: 0.6 });
  pdf.line(M + W / 2 + 10, y, PAGE_W - M, y, { color: INK, width: 0.6 });
  y -= 11;
  pdf.text(regular, 8, M, y, t.master, { color: MUTED });
  pdf.text(regular, 8, M + W / 2 + 10, y, t.customer, { color: MUTED });
  y -= 26;

  // The prepayment schedule (Priekšapmaksa / Kārtējais maksājums / Norēķinu datums) is the office's own record (owner 15.12): the
  // editor keeps it under «Оплаты», the client's PDF does not print it.

  // ---- footer on every page is drawn by the page count we know only now
  const pages = pdf.pageCount;
  for (let i = 0; i < pages; i++) {
    pdf.onPage(i, () => {
      pdf.text(regular, 7.5, M, 30, `${c.name}${c.regNo ? `, ${t.reg} ${c.regNo}` : ""} · ${title}`, { color: MUTED });
      pdf.text(regular, 7.5, PAGE_W - M, 30, `${t.page} ${i + 1}/${pages}`, { color: MUTED, align: "right" });
    });
  }
  return pdf.toBuffer();
}
