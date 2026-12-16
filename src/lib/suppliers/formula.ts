/**
 * Sell price of a supplier's blind (owner 14.12): purchase × 1.21 (PVN) × 2; per supplier (15.12) with its own rules; transport (default 0)
 * is a once-per-estimate fee line like Anwis's, not part of the line price.
 * Pure (browser and server). Money: cents; the formula shows euros like the other estimate formulas (src/lib/estimates/formula.ts),
 * and its coefficients are stored rules (`rules:zaluzi.*` / `rules:dextera.*`), so «по умолчанию для новых смет» in the editor writes them back.
 */
import type { Fx } from "../estimates/formula";
import { slot, type FormulaSet } from "../estimates/formulas/registry";
import { fxOfFormula } from "../estimates/formulas/display";

export type SupplierPriceRules = {
  /** PVN multiplier (1.21). */
  vat: number;
  /** Markup multiplier (2). */
  markup: number;
  /** Transport per estimate, cents (0 = not applied, no fee line). */
  transport: number;
};

export const DEFAULT_SUPPLIER_RULES: SupplierPriceRules = { vat: 1.21, markup: 2, transport: 0 };

/** Suppliers with the «закупка × PVN × наценка» formula; each has its OWN rules (`rules.zaluzi`, `rules.dextera`, owner 15.12). */
export type FormulaSupplier = "zaluzi" | "dextera";
export const FORMULA_SUPPLIERS: readonly FormulaSupplier[] = ["zaluzi", "dextera"];
export const isFormulaSupplier = (s: unknown): s is FormulaSupplier => s === "zaluzi" || s === "dextera";

/**
 * The rules of one supplier out of an estimate's rules. Before 15.12 both shared `rules.suppliers` (vat / markup / transport):
 * a supplier without its own stored rule falls back to that shared one, so nothing already saved is lost.
 */
export function supplierRulesFor(rules: { suppliers?: unknown; zaluzi?: unknown; dextera?: unknown } | null | undefined, supplier: string): SupplierPriceRules {
  const own = isFormulaSupplier(supplier) ? rules?.[supplier] : undefined;
  const shared = rules?.suppliers && typeof rules.suppliers === "object" ? rules.suppliers : {};
  return supplierRulesOf({ ...shared, ...(own && typeof own === "object" ? own : {}) });
}

/** Rules from a stored value over the defaults (invalid numbers → default). */
export function supplierRulesOf(v: unknown): SupplierPriceRules {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const num = (x: unknown, d: number, max: number) => (typeof x === "number" && Number.isFinite(x) && x >= 0 && x <= max ? x : d);
  return { vat: num(o.vat, DEFAULT_SUPPLIER_RULES.vat, 3), markup: num(o.markup, DEFAULT_SUPPLIER_RULES.markup, 20), transport: Math.round(num(o.transport, 0, 1_000_000)) };
}

/** The price formula in euros: «{p} × {v} × {m}». Transport is NOT in it: it is one fee line per estimate (src/lib/suppliers/transport.ts). */
export function supplierFx(purchaseCents: number, r: SupplierPriceRules = DEFAULT_SUPPLIER_RULES, supplier: FormulaSupplier = "zaluzi"): Fx {
  const v: Record<string, number> = { p: purchaseCents / 100, v: r.vat, m: r.markup };
  // the coefficients point at the supplier's own rules: «сохранить по умолчанию» in an estimate edits that supplier's rule
  const k: Record<string, string> = { v: `rules:${supplier}.vat`, m: `rules:${supplier}.markup` };
  return { t: "{p} × {v} × {m}", v, k, unit: "eur" };
}

/**
 * «Правила расчёта» (16.12): the sell price by the slot «supplier.<zaluzi|dextera>» of the estimate's formulas (version 1 = sellCents);
 * a changed formula gives its own fx. `formulas` — EstimateRules.formulas (absent → version 1).
 */
export function sellBy(purchaseCents: number, r: SupplierPriceRules, supplier: FormulaSupplier, formulas?: FormulaSet): { sell: number; fx: Fx } {
  const vars = { pur: purchaseCents / 100, vat: r.vat, mk: r.markup };
  const res = slot(formulas, `supplier.${supplier}`, vars, Math.round((purchaseCents / 100) * r.vat * r.markup * 1e6) / 1e6);
  return { sell: Math.round(res.value * 100), fx: res.custom ? fxOfFormula(res.custom.text, vars, true) : supplierFx(purchaseCents, r, supplier) };
}

/** Sell price in cents, rounded to the cent like every estimate sum: 61.78 → 61.78 × 1.21 × 2 = 149.51. */
export function sellCents(purchaseCents: number, r: SupplierPriceRules = DEFAULT_SUPPLIER_RULES): number {
  // in euros with float noise removed, then to cents (149.5076 → 14951)
  const eur = Math.round((purchaseCents / 100) * r.vat * r.markup * 1e6) / 1e6;
  return Math.round(eur * 100);
}
