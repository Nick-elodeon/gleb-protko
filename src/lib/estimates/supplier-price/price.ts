/**
 * Sell prices of the price list from a formula in words («закупка × 3», «цена_среза × ндс × коэффициент»; owner 18.12).
 * One formula per SUPPLIER (applied to all its rows at once) or one per row. Pure: browser and server. The words are the registry's
 * context words (formula-ctx.ts): закупка, цена_рулона, цена_среза, ндс, коэффициент. The calculation of an estimate (calc.ts) is
 * not touched: it reads the catalog's `price` as always; this module only decides what the price of a row IS.
 *
 * Row data (estimate_catalog.data): `supplier` (key), `rollBuyCents`, `cutBuyCents` (the supplier's price list, null = not given),
 * `rollSellCents`, `cutSellCents` (the formula's result for each, kept so an estimate can switch cut ↔ roll), `priceFormula` (the
 * row's own formula), `priceManual` (the price was typed by hand: the supplier rule does not overwrite it).
 */
import { checkFormula, evalFormula, FormulaError, type EvalVars } from "../formula";
import { eurToCents } from "../formulas/registry";

export type SupplierRule = { text: string; coef: number; label?: string };
/** VAT as a multiplier for the word «ндс» (the same 1.21 as the supplier formulas of the registry). */
export const FORMULA_VAT = 1.21;
/** Angelo Decor and Ridex: sell = purchase × 3, the VAT is already inside the 3 (owner 18.12). */
export const DEFAULT_SUPPLIER_RULE: SupplierRule = { text: "закупка × коэффициент", coef: 3 };

export type RowPrice = {
  /** What the estimates use: the cut's price, the roll's when the cut is not given. */
  price: number | null;
  cutSell: number | null;
  rollSell: number | null;
  /** The price list has no cut for this row: the roll was taken. */
  cutMissing: boolean;
};

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** The formula's result for one purchase price, euros → cents. null when the formula does not read / does not evaluate. */
export function sellOf(text: string, vars: EvalVars): number | null {
  try { const v = evalFormula(text, vars); return v >= 0 ? eurToCents(v) : null; } catch { return null; }
}

/** An error text for the formula field (null = reads). Words are checked against the price words. */
export function formulaProblem(text: string): string | null {
  if (!text.trim()) return "empty";
  try { checkFormula(text); evalFormula(text, { pur: 10, roll: 10, cut: 10, vat: FORMULA_VAT, coef: 1 }); return null; } catch (e) { return e instanceof FormulaError ? e.message : "syntax"; }
}

/**
 * The prices of a row: `data` (roll / cut purchase), `cost` (the row's purchase price, for rows without a supplier price list), the formula
 * in force and the supplier's coefficient. A row without roll / cut: «закупка» is its cost price.
 */
export function priceRow(data: Record<string, unknown>, cost: number | null, text: string | null | undefined, coef: number): RowPrice {
  const roll = num(data.rollBuyCents), cut = num(data.cutBuyCents);
  if (!text) return { price: null, cutSell: null, rollSell: null, cutMissing: false };
  const at = (pur: number | null): number | null => {
    if (pur === null) return null;
    const vars: EvalVars = { pur: pur / 100, vat: FORMULA_VAT, coef, ...(roll !== null ? { roll: roll / 100 } : {}), ...(roll !== null || cut !== null ? { cut: (cut ?? roll)! / 100 } : {}) };
    return sellOf(text, vars);
  };
  if (roll === null && cut === null) { const p = at(cost); return { price: p, cutSell: null, rollSell: null, cutMissing: false }; }
  // no roll price in the list: there is no roll sell price (nothing to switch to)
  const cutSell = at(cut ?? roll), rollSell = roll !== null ? at(roll) : null;
  return { price: cutSell, cutSell, rollSell, cutMissing: cut === null && roll !== null };
}

/** The formula of a row: its own, else its supplier's. */
export function formulaFor(data: Record<string, unknown>, rules: Record<string, SupplierRule>): { text: string; coef: number; own: boolean } | null {
  const own = typeof data.priceFormula === "string" && data.priceFormula.trim() ? data.priceFormula : null;
  const sup = typeof data.supplier === "string" ? rules[data.supplier] : undefined;
  const coef = sup?.coef ?? 1;
  if (own) return { text: own, coef, own: true };
  return sup ? { text: sup.text, coef: sup.coef, own: false } : null;
}

export type PlanRow = { id: string; name: string; from: number | null; to: number | null; state: "change" | "same" | "manual" | "ownFormula" | "error" };
export type PlanInput = { id: string; name: string; price: number | null; cost: number | null; data: Record<string, unknown> };

/** «Было → стало» for a supplier rule: every row of the supplier; hand prices and rows with their own formula are not rewritten. */
export function planSupplier(rows: readonly PlanInput[], supplier: string, rule: SupplierRule): PlanRow[] {
  return rows.filter((r) => r.data.supplier === supplier).map((r): PlanRow => {
    const base = { id: r.id, name: r.name, from: r.price };
    if (r.data.priceManual === true) return { ...base, to: r.price, state: "manual" };
    if (typeof r.data.priceFormula === "string" && r.data.priceFormula.trim()) return { ...base, to: r.price, state: "ownFormula" };
    const p = priceRow(r.data, r.cost, rule.text, rule.coef);
    if (p.price === null) return { ...base, to: r.price, state: "error" };
    return { ...base, to: p.price, state: p.price === r.price && sameSells(r.data, p) ? "same" : "change" };
  });
}
const sameSells = (d: Record<string, unknown>, p: RowPrice) => num(d.cutSellCents) === p.cutSell && num(d.rollSellCents) === p.rollSell;

/** The data keys a recalculated row gets (merged over the row's data). */
export const sellData = (p: RowPrice): Record<string, unknown> => ({ cutSellCents: p.cutSell, rollSellCents: p.rollSell });

/** The two sell prices of a supplier fabric when both differ (the editor's «срез / рулон» switch); null = nothing to switch. */
export function cutRollOf(data: Record<string, unknown> | undefined): { cut: number; roll: number } | null {
  const cut = num(data?.cutSellCents), roll = num(data?.rollSellCents);
  return cut !== null && roll !== null && cut !== roll ? { cut, roll } : null;
}
