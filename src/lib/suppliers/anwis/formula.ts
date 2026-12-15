/**
 * The owner's ANWIS formula (15.12), pure (browser and server): sell = price-list price × (1 − discount) × markup; the transport
 * 15 € is added ONCE PER ESTIMATE as the fee line «Transports (Anwis)» (rule `anwis.transport`), never per line.
 */
import type { Fx } from "../../estimates/formula";


/** sell = price-list price × (1 − discount) × markup; transport once per estimate (a fee line «Transports (Anwis)»). */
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
/** The formula in euros: «{p} × {d} × {m}» (p — price-list price, d = 1 − discount, m — markup). */
export function anwisFx(listCents: number, r: AnwisRules = DEFAULT_ANWIS_RULES): Fx {
  return { t: "{p} × {d} × {m}", v: { p: listCents / 100, d: r6(1 - r.discount), m: r.markup }, k: { m: "rules:anwis.markup" }, unit: "eur" };
}

/** The one fee line of an estimate with Anwis blinds. */
export const ANWIS_FEE_NAME = "Transports (Anwis)";

/**
 * Keep the estimate's «Transports (Anwis)» fee in step with its Anwis lines: added (rule price) when the first Anwis line appears,
 * removed when the last one goes. A fee the user edited stays as edited while Anwis lines remain.
 */
export function syncAnwisTransport<D extends { positions: { extras: { supplier?: { supplier: string } | null }[] }[]; fees: { name: string; price: number }[] }>(before: D | null, after: D, transportCents: number): void {
  const n = (d: D | null) => (d ? d.positions.reduce((a, p) => a + p.extras.filter((e) => e.supplier?.supplier === "anwis").length, 0) : 0);
  const was = n(before), now = n(after);
  const i = after.fees.findIndex((f) => f.name === ANWIS_FEE_NAME);
  if (now > 0 && i < 0 && (was === 0 || before === null) && after.fees.length < 6 && transportCents > 0) after.fees.push({ name: ANWIS_FEE_NAME, price: transportCents });
  if (now === 0 && was > 0 && i >= 0) after.fees.splice(i, 1);
}
