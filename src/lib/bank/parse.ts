/** Entry point of the parsers: format sniffing, the idempotency key of a line and a numbers summary for the wizard. Pure. */
import { createHash } from "node:crypto";
import { UserError } from "../crm/errors";
import type { CsvMapping } from "../db/schema/bank";
import { parseCamt } from "./camt";
import { parseCsv } from "./csv";
import { assertTextFile, decodeBytes } from "./decode";
import type { ParsedLine, ParsedStatement } from "./types";

export function sniffFormat(buf: Buffer): "camt053" | "csv" {
  assertTextFile(buf);
  const head = decodeBytes(buf.subarray(0, Math.min(buf.length, 2048))).text.trimStart();
  if (head.startsWith("<")) return "camt053";
  return "csv";
}

export function parseStatement(buf: Buffer, mapping?: CsvMapping, profileName: string | null = null): ParsedStatement {
  const fmt = sniffFormat(buf);
  if (fmt === "camt053") return parseCamt(buf);
  if (!mapping) throw new UserError("Для CSV нужно сопоставление колонок: откройте мастер загрузки и проверьте колонки.", 422);
  return parseCsv(buf, mapping, profileName);
}

export const sha256 = (buf: Buffer | string) => createHash("sha256").update(buf).digest("hex");
const flat = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * One key per line, stable between uploads of overlapping periods. The n-th identical line of the same day (two equal
 * payments) gets `#n`, so legitimate repeats are kept and a repeated upload does not duplicate anything.
 */
export function dedupeKeys(lines: ParsedLine[], statementIban: string): string[] {
  const seen = new Map<string, number>();
  return lines.map((l) => {
    const acct = (l.accountIban || statementIban || "").toUpperCase();
    const parts = l.bankRef
      ? [acct, l.bookedOn, l.amountCents, l.currency, l.bankRef]
      : [acct, l.bookedOn, l.amountCents, l.currency, flat(l.counterparty), flat(l.purpose), flat(l.reference)];
    const base = sha256(parts.join("\u001f"));
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return `${base.slice(0, 40)}#${n}`;
  });
}

export function summarize(p: ParsedStatement) {
  let inC = 0, outC = 0, inN = 0, outN = 0;
  for (const l of p.lines) { if (l.amountCents > 0) { inC += l.amountCents; inN++; } else { outC += -l.amountCents; outN++; } }
  return { count: p.lines.length, incomingCents: inC, incomingCount: inN, outgoingCents: outC, outgoingCount: outN, periodFrom: p.periodFrom, periodTo: p.periodTo, accountIban: p.accountIban, currency: p.currency, skipped: p.skipped, warnings: p.warnings };
}
