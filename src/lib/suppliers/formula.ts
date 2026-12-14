/**
 * Sell price of a supplier's blind (owner 14.12): purchase × 1.21 (PVN) × 2 (+ transport, not yet decided: 0 and not shown).
 * Pure (browser and server). Money: cents; the formula shows euros like the other estimate formulas (src/lib/estimates/formula.ts),
 * and its coefficients are stored rules (`rules:suppliers.*`), so «по умолчанию для новых смет» in the editor writes them back.
 */
import type { Fx } from "../estimates/formula";

export type SupplierPriceRules = {
  /** PVN multiplier (1.21). */
  vat: number;
  /** Markup multiplier (2). */
  markup: number;
  /** Transport per piece, cents (0 = not applied, not shown). */
  transport: number;
};

export const DEFAULT_SUPPLIER_RULES: SupplierPriceRules = { vat: 1.21, markup: 2, transport: 0 };

/** Rules from a stored value over the defaults (invalid numbers → default). */
export function supplierRulesOf(v: unknown): SupplierPriceRules {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const num = (x: unknown, d: number, max: number) => (typeof x === "number" && Number.isFinite(x) && x >= 0 && x <= max ? x : d);
  return { vat: num(o.vat, DEFAULT_SUPPLIER_RULES.vat, 3), markup: num(o.markup, DEFAULT_SUPPLIER_RULES.markup, 20), transport: Math.round(num(o.transport, 0, 1_000_000)) };
}

/** The price formula in euros: «{p} × {v} × {m}» (+ «{tr}» only when transport is set). */
export function supplierFx(purchaseCents: number, r: SupplierPriceRules = DEFAULT_SUPPLIER_RULES): Fx {
  const v: Record<string, number> = { p: purchaseCents / 100, v: r.vat, m: r.markup };
  const k: Record<string, string> = { v: "rules:suppliers.vat", m: "rules:suppliers.markup" };
  let t = "{p} × {v} × {m}";
  if (r.transport > 0) { t += " + {tr}"; v.tr = r.transport / 100; k.tr = "rules:suppliers.transport"; }
  return { t, v, k, unit: "eur" };
}

/** Sell price in cents, rounded to the cent like every estimate sum: 61.78 → 61.78 × 1.21 × 2 = 149.51. */
export function sellCents(purchaseCents: number, r: SupplierPriceRules = DEFAULT_SUPPLIER_RULES): number {
  // in euros with float noise removed, then to cents (149.5076 → 14951)
  const eur = Math.round(((purchaseCents / 100) * r.vat * r.markup + r.transport / 100) * 1e6) / 1e6;
  return Math.round(eur * 100);
}
