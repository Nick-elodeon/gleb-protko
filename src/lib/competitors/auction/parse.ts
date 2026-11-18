/**
 * Auction Insights CSV parser (M5-3, `04` §1.1). Google gives Auction Insights only in the UI (the API is closed): the manager downloads the report
 * (Insights → Reports → Auction insights → Download .csv) once a week and uploads it here. The file follows the interface language of the account,
 * so headers, the «You» row, number format and dates come in English, Russian or Latvian; the parser recognises all three.
 * What it relies on: a header row of ≥ 6 columns whose first cell is the domain, then rows of percentages. Columns are found by the words of the
 * header; when a header is unknown, the fixed order of Google's report is used (domain, impression share, overlap, position above, top of page,
 * absolute top of page, outranking). Texts in the three languages are not verified against a live export [П, L15]: the owner uploads a real file first.
 * `< 10 %` is NOT turned into a number (`belowThreshold`), `--` is «нет данных». Pure: no database, no clock.
 */
import { normalizeDomain } from "../domain";

export type AuctionLocale = "en" | "ru" | "lv";
export class AuctionParseError extends Error {}

export type ParsedAuctionRow = {
  domain: string; isUs: boolean;
  impressionShare: number | null; overlapRate: number | null; positionAboveRate: number | null; topOfPageRate: number | null; absTopOfPageRate: number | null; outrankingShare: number | null;
  /** Google printed «< 10 %» in at least one of the columns of this row. */
  belowThreshold: boolean;
};
export type ParsedAuction = {
  locale: AuctionLocale; delimiter: string; periodFrom: string | null; periodTo: string | null; level: "account" | "campaign" | "ad_group" | "keyword" | null; objectName: string | null;
  rows: ParsedAuctionRow[]; warnings: string[]; text: string;
};

// ------------------------------------------------------------------ decoding and splitting

export function decodeText(input: string | Buffer | Uint8Array): string {
  if (typeof input === "string") return input.replace(/^﻿/, "");
  const b = Buffer.from(input);
  if (b[0] === 0xff && b[1] === 0xfe) return b.subarray(2).toString("utf16le");
  if (b[0] === 0xfe && b[1] === 0xff) { const sw = Buffer.from(b.subarray(2)); sw.swap16(); return sw.toString("utf16le"); }
  if (b.length > 4 && b[1] === 0 && b[3] === 0) return b.toString("utf16le").replace(/^﻿/, "");
  return b.toString("utf8").replace(/^﻿/, "");
}

/** The delimiter of the table: the one that occurs most (outside quotes) in the lines that look like the header or data. */
export function detectDelimiter(lines: string[]): string {
  const score: Record<string, number> = { "\t": 0, ";": 0, ",": 0 };
  for (const l of lines.slice(0, 40)) for (const d of Object.keys(score)) { let q = false, n = 0; for (const ch of l) { if (ch === '"') q = !q; else if (!q && ch === d) n++; } if (n >= 5) score[d] = (score[d] ?? 0) + n; }
  return (Object.entries(score).sort((a, b) => b[1] - a[1])[0]?.[1] ?? 0) > 0 ? Object.entries(score).sort((a, b) => b[1] - a[1])[0]![0] : ",";
}

export function splitRow(line: string, d: string): string[] {
  const out: string[] = []; let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (q) { if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === d) { out.push(cur); cur = ""; }
    else cur += ch;
  }
  out.push(cur);
  return out.map((c) => c.replace(/[  ]/g, " ").trim());
}

// ------------------------------------------------------------------ values

export type Share = { v: number | null; below?: boolean; above?: boolean };
/** «12,34 %», «12.34%», «< 10%», «> 90 %», «--» → a share 0..1 or null. */
export function parseShare(cell: string): Share | "bad" {
  const s = cell.replace(/[  \s]+/g, " ").trim().replace(/&lt;/gi, "<").replace(/&gt;/gi, ">");
  if (s === "" || /^[-–—]+$/.test(s) || /^n\/?a$/i.test(s)) return { v: null };
  const m = /^([<>])?\s*(\d{1,3}(?:[.,]\d+)?)\s*%?$/.exec(s);
  if (!m) return "bad";
  const n = Number(m[2]!.replace(",", "."));
  if (!Number.isFinite(n) || n > 100) return "bad";
  if (m[1] === "<") return { v: null, below: true };
  return { v: Math.round(n * 100) / 10000, ...(m[1] === ">" ? { above: true } : {}) };
}

// ------------------------------------------------------------------ header

type Col = "domain" | "is" | "overlap" | "above" | "top" | "abs" | "outrank";
const ORDER: Col[] = ["domain", "is", "overlap", "above", "top", "abs", "outrank"];
/** Checked in this order: «absolute top» before «top», «impression share» last (it is a prefix of «… at the top of the page» in Russian). */
const STEMS: [Col, RegExp][] = [
  ["abs", /abs\.?\s*top|absolute\s*top|самом\s+верху|абсолютн|absolūt/i],
  ["top", /top\s+of\s+page|верху\s+страницы|вверху\s+страницы|lapas\s+augšdaļ/i],
  ["overlap", /overlap|пересечени|pārklāš/i],
  ["above", /position\s+above|позици\w*\s+выше|выше|augstāk/i],
  ["outrank", /outrank|превосходств|pārspēj|pārspē/i],
  ["is", /impr\.?\s*share|impression\s+share|доля\s+показов|rādījumu\s+daļ|rādījum/i],
  ["domain", /domain|display\s+url|домен|url|domēn/i],
];
export function classifyHeader(h: string): Col | null { for (const [c, re] of STEMS) if (re.test(h)) return c; return null; }

export function detectLocale(header: string[], rows: string[][]): AuctionLocale {
  const t = header.join(" ");
  if (/[а-яё]/i.test(t)) return "ru";
  if (/[āčēģīķļņšūž]/i.test(t) || /rādījum|pārklāš|pozīcij|domēn|pārspēj/i.test(t)) return "lv";
  if (rows.some((r) => /^(вы|you|jūs)$/i.test(r[0] ?? ""))) { const own = rows.find((r) => /^(вы|you|jūs)$/i.test(r[0] ?? ""))![0]!.toLowerCase(); return own === "вы" ? "ru" : own === "jūs" ? "lv" : "en"; }
  return "en";
}

// ------------------------------------------------------------------ dates

const MONTHS: Record<string, number> = { jan: 1, янв: 1, feb: 2, фев: 2, mar: 3, мар: 3, apr: 4, апр: 4, may: 5, мая: 5, май: 5, mai: 5, jun: 6, июн: 6, jūn: 6, jul: 7, июл: 7, jūl: 7, aug: 8, авг: 8, sep: 9, сен: 9, oct: 10, окт: 10, okt: 10, nov: 11, ноя: 11, dec: 12, дек: 12 };
const monthOf = (w: string): number | null => MONTHS[w.toLowerCase().replace(/[.,]/g, "").slice(0, 3)] ?? null;
const iso = (y: number, m: number, d: number): string | null => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null;
};

/** Every date found in a line, in order of appearance. */
export function datesIn(line: string): string[] {
  const found: { at: number; v: string }[] = [];
  const add = (re: RegExp, f: (m: RegExpExecArray) => string | null) => { for (const m of line.matchAll(re)) { const v = f(m as RegExpExecArray); if (v) found.push({ at: m.index ?? 0, v }); } };
  add(/(\d{4})-(\d{2})-(\d{2})/g, (m) => iso(+m[1]!, +m[2]!, +m[3]!));
  add(/(\d{1,2})[./](\d{1,2})[./](\d{4})/g, (m) => iso(+m[3]!, +m[2]!, +m[1]!));
  add(/(\d{4})\.\s*gada\s+(\d{1,2})\.?\s*([\p{L}]+)/giu, (m) => { const mo = monthOf(m[3]!); return mo ? iso(+m[1]!, mo, +m[2]!) : null; });
  add(/(\d{1,2})\.?\s+([\p{L}]{3,12}\.?),?\s+(\d{4})/giu, (m) => { const mo = monthOf(m[2]!); return mo ? iso(+m[3]!, mo, +m[1]!) : null; });
  add(/([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})/g, (m) => { const mo = monthOf(m[1]!); return mo ? iso(+m[3]!, mo, +m[2]!) : null; });
  const seen = new Set<string>();
  return found.sort((a, b) => a.at - b.at).filter((f) => (seen.has(`${f.at}`) ? false : (seen.add(`${f.at}`), true))).map((f) => f.v);
}

const LEVEL_WORDS: [RegExp, NonNullable<ParsedAuction["level"]>][] = [
  [/(campaign|кампани|kampaņ)/i, "campaign"], [/(ad\s*group|групп|grupa)/i, "ad_group"], [/(keyword|ключев|atslēgv)/i, "keyword"], [/(account|аккаунт|konts)/i, "account"],
];

// ------------------------------------------------------------------ the parser

export function parseAuctionInsights(input: string | Buffer | Uint8Array): ParsedAuction {
  const text = decodeText(input);
  const lines = text.split(/\r\n|\n|\r/);
  if (!text.trim()) throw new AuctionParseError("Файл пустой.");
  const d = detectDelimiter(lines);
  const cells = lines.map((l) => (l.trim() ? splitRow(l, d) : []));
  // the header: ≥ 6 columns, the first looks like a domain column OR the next non-empty row holds percentages
  let h = -1;
  for (let i = 0; i < cells.length; i++) {
    const r = cells[i]!;
    if (r.length < 6) continue;
    const named = r.filter((c) => classifyHeader(c) && classifyHeader(c) !== "domain").length;
    const next = cells.slice(i + 1).find((x) => x.length >= 6);
    const pctNext = !!next && next.slice(1).filter((c) => parseShare(c) !== "bad").length >= 4;
    if ((named >= 3 || (classifyHeader(r[0]!) === "domain" && named >= 1)) || (pctNext && named >= 1)) { h = i; break; }
  }
  if (h < 0) throw new AuctionParseError("Не нашли таблицу Auction Insights: нужна строка заголовков (домен, доля показов, пересечение…). Скачайте отчёт в Google Ads: Инсайты → Отчёты → Статистика аукционов → Скачать .csv.");
  const header = cells[h]!;
  const warnings: string[] = [];
  const map = new Map<Col, number>();
  header.forEach((c, i) => { const col = classifyHeader(c); if (col && !map.has(col)) map.set(col, i); });
  if (!map.has("domain")) map.set("domain", 0);
  // fixed order of the report as the fallback for unnamed columns
  if (map.size < 7 && header.length >= 7) {
    let fell = false;
    ORDER.forEach((c, i) => { if (!map.has(c) && ![...map.values()].includes(i)) { map.set(c, i); fell = true; } });
    if (fell) warnings.push("Часть заголовков не распознана: колонки прочитаны в стандартном порядке отчёта Google. Сверьте цифры с экраном Google Ads.");
  }
  if (!map.has("is")) throw new AuctionParseError("В файле нет колонки «Доля показов» (Impr. share).");

  const body: string[][] = [];
  for (let i = h + 1; i < cells.length; i++) { const r = cells[i]!; if (r.length < 3) { if (body.length) break; continue; } body.push(r); }
  const locale = detectLocale(header, body);

  const rows: ParsedAuctionRow[] = [];
  let bad = 0;
  for (const r of body) {
    const first = (r[map.get("domain")!] ?? "").trim();
    if (!first || /^(total|итого|kopā|всего)\b/i.test(first) || /^[-–—]+$/.test(first)) continue;
    const isUs = /^(you|вы|jūs)$/i.test(first);
    const domain = isUs ? "" : normalizeDomain(first);
    if (!isUs && !domain) { bad++; continue; }
    let below = false;
    const val = (c: Col): number | null => {
      const i = map.get(c); if (i === undefined) return null;
      const s = parseShare(r[i] ?? "");
      if (s === "bad") { bad++; return null; }
      if (s.below) below = true;
      return s.v;
    };
    rows.push({ domain, isUs, impressionShare: val("is"), overlapRate: val("overlap"), positionAboveRate: val("above"), topOfPageRate: val("top"), absTopOfPageRate: val("abs"), outrankingShare: val("outrank"), belowThreshold: below });
  }
  if (!rows.length) throw new AuctionParseError("В таблице нет строк с доменами.");
  if (bad) warnings.push(`Не распознано значений: ${bad}. Они пропущены.`);
  if (!rows.some((r) => r.isUs)) warnings.push("В файле нет строки «Вы» (ваш домен): долю показов сравнить не с чем.");
  if (rows.some((r) => r.belowThreshold)) warnings.push("Google не показывает долю ниже 10 % («< 10 %»): такие значения пустые, число не выдумываем.");

  // the lines above the table: the period and, if present, the object («Campaign: …»)
  let periodFrom: string | null = null, periodTo: string | null = null, level: ParsedAuction["level"] = null, objectName: string | null = null;
  for (let i = 0; i < h; i++) {
    const line = lines[i] ?? "";
    const ds = datesIn(line);
    if (ds.length >= 2 && !periodFrom) { periodFrom = ds[0]!; periodTo = ds[ds.length - 1]!; if (periodFrom > periodTo) [periodFrom, periodTo] = [periodTo, periodFrom]; }
    else if (ds.length === 1 && !periodFrom) { periodFrom = periodTo = ds[0]!; }
    const m = /^\s*"?([^:"]{3,24}):\s*(.+?)"?\s*[,;\t]*\s*$/.exec(line);
    if (m && !objectName) { const lv = LEVEL_WORDS.find(([re]) => re.test(m[1]!)); if (lv) { level = lv[1]; objectName = m[2]!.replace(/^"|"$/g, "").trim().slice(0, 200); } }
  }
  if (periodFrom && periodTo) {
    const days = Math.round((Date.parse(`${periodTo}T00:00:00Z`) - Date.parse(`${periodFrom}T00:00:00Z`)) / 86_400_000) + 1;
    if (days !== 7) warnings.push(`Период в файле ${days} дн. (${periodFrom} — ${periodTo}), а мы сравниваем неделями (понедельник — воскресенье). Для сравнения скачивайте ровно неделю.`);
  } else warnings.push("В файле не нашли период: укажите его при загрузке.");
  return { locale, delimiter: d, periodFrom, periodTo, level, objectName, rows, warnings, text };
}
