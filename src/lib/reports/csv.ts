/**
 * CSV for the accountant: universal, not tied to any accounting program — delimiter `;`, UTF-8 with BOM, CRLF, decimal COMMA, dates
 * `DD.MM.YYYY`, amounts with exactly two decimals (a minus sign stays a number, never a text). Any TEXT cell that starts with
 * `=`, `+`, `-`, `@`, tab or CR is prefixed with an apostrophe so Excel/LibreOffice never evaluates it (CSV formula injection).
 */
import { csvCell } from "../csv";

export type Cell = string | number | null | undefined | { money: number };

/** `-1234,50` for cents. */
export function money(cents: number): { money: number } {
  return { money: cents };
}
export const fmtDecimal = (cents: number): string => {
  const neg = cents < 0;
  const a = Math.abs(Math.round(cents));
  return `${neg ? "-" : ""}${Math.floor(a / 100)},${String(a % 100).padStart(2, "0")}`;
};
export const fmtDate = (d: string | null | undefined): string => (d && /^\d{4}-\d{2}-\d{2}/.test(d) ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : d ?? "");

/** One cell: money is formatted by us, text goes through the shared escaper (formula guard + quoting). */
export function cell(v: Cell): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") return fmtDecimal(v.money);
  if (typeof v === "number") return String(v);
  return csvCell(v);
}

export function accountantCsv(headers: string[], rows: Cell[][]): string {
  const line = (r: Cell[]) => r.map(cell).join(";");
  return `﻿${[headers, ...rows].map(line).join("\r\n")}\r\n`;
}
