/** Money units of Google Ads (M1-2 / P2-4, M2-2): everything is in micros (1 000 000 = one currency unit); we store 1/100. */
import { isZeroDecimal } from "./providers/meta";

export const num = (v: unknown): number => { const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN; return Number.isFinite(n) ? n : 0; };
export const numOrNull = (v: unknown): number | null => { if (v === null || v === undefined || v === "") return null; const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN; return Number.isFinite(n) ? n : null; };

/** `cost_micros` → cents: one `round` per row (the sum of rows is the sum of rounded numbers, as with Meta). */
export const microsToCents = (micros: unknown): number => Math.round(num(micros) / 10_000);
export const centsToMicros = (cents: number): number => Math.round(cents) * 10_000;

/**
 * Google refuses `amount_micros` that is not a multiple of the smallest currency unit (EUR: 10 000 micros = 0.01; JPY: 1 000 000).
 * Rounds to the nearest allowed value; never below one unit. Used by the budget actions of M3, here for the tests and the preview.
 */
export function normalizeBudgetMicros(cents: number, currency: string): number {
  const unit = isZeroDecimal(currency) ? 1_000_000 : 10_000;
  const raw = cents * 10_000; // `cents` are 1/100 of the currency unit
  return Math.max(unit, Math.round(raw / unit) * unit);
}
