/**
 * CSV for Excel users in LV/RU locales: import auto-detects delimiter (; , tab) and encoding (UTF-8, UTF-8 with BOM,
 * UTF-16 BOM, windows-1251, windows-1257); export writes UTF-8 with BOM, `;` and CRLF, and neutralises formula injection.
 */

export type CsvDelimiter = ";" | "," | "\t";
export type ParsedCsv = { headers: string[]; rows: string[][]; delimiter: CsvDelimiter; encoding: string };

/** Decode bytes: BOMs first, then strict UTF-8, then guess between windows-1251 (Cyrillic) and windows-1257 (Baltic). */
export function decodeCsvBytes(buf: Uint8Array | ArrayBuffer): { text: string; encoding: string } {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return { text: new TextDecoder("utf-8").decode(b.subarray(3)), encoding: "utf-8-bom" };
  if (b[0] === 0xff && b[1] === 0xfe) return { text: new TextDecoder("utf-16le").decode(b.subarray(2)), encoding: "utf-16le" };
  if (b[0] === 0xfe && b[1] === 0xff) return { text: new TextDecoder("utf-16be").decode(b.subarray(2)), encoding: "utf-16be" };
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(b), encoding: "utf-8" };
  } catch { /* not UTF-8 */ }
  const cyr = new TextDecoder("windows-1251").decode(b);
  const bal = new TextDecoder("windows-1257").decode(b);
  const letters = (t: string) => (t.match(/\p{L}/gu) ?? []).length || 1;
  const cyrRatio = (cyr.match(/[Ѐ-ӿ]/g) ?? []).length / letters(cyr);
  return cyrRatio > 0.5 ? { text: cyr, encoding: "windows-1251" } : { text: bal, encoding: "windows-1257" };
}

function detectDelimiter(text: string): CsvDelimiter {
  const counts: Record<CsvDelimiter, number> = { ";": 0, ",": 0, "\t": 0 };
  let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') inQ = !inQ;
    else if (!inQ && (ch === "\n" || ch === "\r")) break; // header line only
    else if (!inQ && ch in counts) counts[ch as CsvDelimiter]++;
  }
  const best = (Object.keys(counts) as CsvDelimiter[]).sort((a, b) => counts[b] - counts[a])[0];
  return counts[best] === 0 ? ";" : best;
}

/** RFC 4180 parser (quotes, doubled quotes, newlines inside quotes, CRLF/LF/CR). */
function parseRows(text: string, d: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", inQ = false, any = false;
  const endCell = () => { row.push(cell); cell = ""; };
  const endRow = () => { endCell(); if (row.length > 1 || row[0] !== "") rows.push(row); row = []; any = false; };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else inQ = false; } else cell += ch;
    } else if (ch === '"' && cell === "") { inQ = true; any = true; }
    else if (ch === d) { endCell(); any = true; }
    else if (ch === "\r") { if (text[i + 1] === "\n") i++; endRow(); }
    else if (ch === "\n") endRow();
    else { cell += ch; any = true; }
  }
  if (any || cell !== "" || row.length) endRow();
  return rows;
}

/** Undo the export-side formula escape: `'=SUM(A1)` -> `=SUM(A1)`, `'+371...` -> `+371...`. */
const unescapeCell = (c: string) => (/^'[=+\-@]/.test(c) ? c.slice(1) : c);

/** Parse CSV text or raw bytes. The first row is the header. Cells are trimmed of surrounding spaces. */
export function parseCsv(input: string | Uint8Array | ArrayBuffer, opts: { delimiter?: CsvDelimiter } = {}): ParsedCsv {
  let text: string, encoding = "utf-8";
  if (typeof input === "string") text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  else ({ text, encoding } = decodeCsvBytes(input));
  const delimiter = opts.delimiter ?? detectDelimiter(text);
  const all = parseRows(text, delimiter).map((r) => r.map((c) => unescapeCell(c.trim())));
  const [headers = [], ...rows] = all;
  return { headers: headers.map((h) => h.trim()), rows, delimiter, encoding };
}

/** Parse into objects keyed by header (missing cells become ""). */
export function parseCsvObjects(input: string | Uint8Array | ArrayBuffer, opts: { delimiter?: CsvDelimiter } = {}) {
  const p = parseCsv(input, opts);
  const records = p.rows.map((r) => Object.fromEntries(p.headers.map((h, i) => [h, r[i] ?? ""])) as Record<string, string>);
  return { ...p, records };
}

export type CsvCell = string | number | boolean | Date | null | undefined;

/** Text cells starting with = + - @ (or tab/CR) are prefixed with an apostrophe so Excel never evaluates them. */
export function csvCell(v: CsvCell, opts: { decimalComma?: boolean } = {}): string {
  let s: string;
  if (v === null || v === undefined) return "";
  if (typeof v === "number") s = opts.decimalComma === false ? String(v) : String(v).replace(".", ",");
  else if (typeof v === "boolean") s = v ? "да" : "нет";
  else if (v instanceof Date) s = v.toISOString();
  else {
    s = v;
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  }
  return /[;"\r\n]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Excel-friendly CSV: BOM + `;` + CRLF. Numbers use a decimal comma by default (pass decimalComma:false for dots). */
export function toCsv(rows: CsvCell[][], opts: { headers?: string[]; decimalComma?: boolean; bom?: boolean } = {}): string {
  const lines = [...(opts.headers ? [opts.headers] : []), ...rows].map((r) => r.map((c) => csvCell(c, opts)).join(";"));
  return `${opts.bom === false ? "" : "﻿"}${lines.join("\r\n")}\r\n`;
}
