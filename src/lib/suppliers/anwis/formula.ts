/**
 * The owner's ANWIS formula (15.12), pure (browser and server): sell = price-list price × (1 − discount) × markup; the transport
 * 15 € is added ONCE PER ESTIMATE as the fee line «Transports» (supplier kept inside) (rule `anwis.transport`), never per line.
 */
import type { Fx } from "../../estimates/formula";
import { slot, type FormulaSet } from "../../estimates/formulas/registry";
import { fxOfFormula } from "../../estimates/formulas/display";
import { TRANSPORT_FEE, syncTransport } from "../transport";


/** sell = price-list price × (1 − discount) × markup; transport once per estimate (a fee line «Transports»). */
export type AnwisRules = { discount: number; markup: number; transport: number };
export const DEFAULT_ANWIS_RULES: AnwisRules = { discount: 0.3, markup: 1.7, transport: 1500 };

export function anwisRulesOf(v: unknown): AnwisRules {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const num = (x: unknown, d: number, min: number, max: number) => (typeof x === "number" && Number.isFinite(x) && x >= min && x <= max ? x : d);
  return { discount: num(o.discount, DEFAULT_ANWIS_RULES.discount, 0, 0.95), markup: num(o.markup, DEFAULT_ANWIS_RULES.markup, 0.1, 20), transport: Math.round(num(o.transport, DEFAULT_ANWIS_RULES.transport, 0, 1_000_000)) };
}

const r6 = (x: number) => Math.round(x * 1e6) / 1e6;
/** Purchase after the buyer's discount, cents: 100 € → 70 €. */
export const anwisPurchase = (listCents: number, r: AnwisRules = DEFAULT_ANWIS_RULES) => Math.round(r6((listCents / 100) * (1 - r.discount)) * 100);
/** Sell price of one line, cents: 100 € × 0.7 × 1.7 = 119 € (transport is a separate fee line, once per estimate). */
export const anwisSell = (listCents: number, r: AnwisRules = DEFAULT_ANWIS_RULES) => Math.round(r6((listCents / 100) * (1 - r.discount) * r.markup) * 100);
/** «Правила расчёта» (16.12): the sell price by the slot «supplier.anwis» (version 1 = anwisSell); a changed formula gives its own fx. */
export function anwisSellBy(listCents: number, r: AnwisRules, formulas?: FormulaSet): { sell: number; fx: Fx } {
  const vars = { list: listCents / 100, disc: r.discount, mk: r.markup };
  const res = slot(formulas, "supplier.anwis", vars, r6((listCents / 100) * (1 - r.discount) * r.markup));
  return { sell: Math.round(res.value * 100), fx: res.custom ? fxOfFormula(res.custom.text, vars, true) : anwisFx(listCents, r) };
}

/** The formula in euros: «{p} × {d} × {m}» (p — price-list price, d = 1 − discount, m — markup). */
export function anwisFx(listCents: number, r: AnwisRules = DEFAULT_ANWIS_RULES): Fx {
  return { t: "{p} × {d} × {m}", v: { p: listCents / 100, d: r6(1 - r.discount), m: r.markup }, k: { m: "rules:anwis.markup" }, unit: "eur" };
}

/** The one fee line of an estimate with Anwis blinds: «Transports» (the supplier is kept inside the fee, never printed). */
export const ANWIS_FEE_NAME = TRANSPORT_FEE;

/** Anwis's transport fee kept in step with its lines (the generic per-supplier code in ../transport.ts). */
export function syncAnwisTransport<D extends NonNullable<Parameters<typeof syncTransport>[1]>>(before: D | null, after: D, transportCents: number): void {
  syncTransport("anwis", before, after, transportCents);
}
