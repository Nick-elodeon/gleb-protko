/**
 * Invoice arithmetic (pure, no DB): the ONE place where lines become numbers. Everything is integer cents; rounding is
 * half away from zero, once per step (line = qty × price, discount once from the subtotal, VAT once from the total) —
 * the same functions as the quote (`quoteTotals`), so an invoice made from a quote has exactly the quote's totals.
 */
import { lineTotal, quoteTotals, type Cents } from "../money";
import type { InvoiceVat } from "../db/schema";

export type LineInput = { title: string; qty: number; unit?: string; priceCents: Cents };
export type InvoiceTotals = { subtotal: Cents; discount: Cents; net: Cents; vat: Cents; total: Cents; lines: Cents[] };

export function invoiceTotals(input: { lines: Pick<LineInput, "qty" | "priceCents">[]; discountPercent?: number; vat: InvoiceVat }): InvoiceTotals {
  const t = quoteTotals({ lines: input.lines.map((l) => ({ qty: l.qty, price: l.priceCents })), discountPercent: input.discountPercent, vat: input.vat });
  return {
    subtotal: t.subtotal, discount: t.discount, total: t.total,
    net: t.vat ? t.vat.net : t.total, vat: t.vat ? t.vat.vat : 0,
    lines: input.lines.map((l) => lineTotal(l.qty, l.priceCents)),
  };
}

/** Totals of a credit note: the exact negation of the invoice (no second rounding). */
export function negateTotals(t: InvoiceTotals): InvoiceTotals {
  return { subtotal: -t.subtotal, discount: -t.discount, net: -t.net, vat: -t.vat, total: -t.total, lines: t.lines.map((x) => -x) };
}

/** `HS-2026-0007`. */
export function formatInvoiceNumber(series: string, year: number, seq: number, pad = 4): string {
  return `${series}-${year}-${String(seq).padStart(pad, "0")}`;
}

/** Series prefix: letters and digits only, up to 6 characters (a typo in settings cannot break the number). */
export function cleanSeries(raw: string, fallback: string): string {
  const s = (raw ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
  return s || fallback;
}

/** Status of an issued invoice from what has been paid. */
export function statusFromPaid(totalCents: number, paidCents: number): "issued" | "partial" | "paid" {
  if (totalCents > 0 && paidCents >= totalCents) return "paid";
  if (paidCents > 0) return "partial";
  return "issued";
}
