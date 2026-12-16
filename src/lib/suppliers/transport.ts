/**
 * The transport of a supplier as ONE fee line per estimate (owner 15.12): added when the first line of that supplier appears,
 * removed with the last one, a hand-edited amount stays while the supplier's lines remain. Pure (browser and server).
 * ANWIS (15 €) and, when the owner sets a transport rule, ZALUZI.LV and Dextera work the same way.
 */
export type TransportSupplier = "anwis" | "zaluzi" | "dextera";
export const TRANSPORT_SUPPLIERS: readonly TransportSupplier[] = ["anwis", "zaluzi", "dextera"];

/**
 * The fee line's name in the estimate and in the client's PDF: just «Transports» (audit 16.12: the supplier's name must not reach the
 * client). The supplier stays INSIDE the fee (`supplier`), so renaming the row keeps the link and the line still leaves with the blinds.
 */
export const TRANSPORT_FEE = "Transports";
/** Supplier names shown next to the fee in the editor only (never printed). */
export const TRANSPORT_SUPPLIER_NAME: Record<TransportSupplier, string> = { anwis: "Anwis", zaluzi: "ZALUZI.LV", dextera: "Dextera" };
/** The old fee names (before 16.12) that carried the supplier: «Transports (Anwis)», «Transports (ZALUZI.LV)», «Transports (Dextera)». */
export const TRANSPORT_FEE_NAME: Record<TransportSupplier, string> = { anwis: "Transports (Anwis)", zaluzi: "Transports (ZALUZI.LV)", dextera: "Transports (Dextera)" };

type Fee = { name: string; price: number; supplier?: TransportSupplier };
type Doc = { positions: { extras: { supplier?: { supplier: string } | null }[] }[]; fees: Fee[] };

/** The supplier whose transport a fee line is: the stable link, or an old fee by its old name. null — an ordinary fee. */
export function transportOf(f: Fee): TransportSupplier | null {
  if (f.supplier) return f.supplier;
  return TRANSPORT_SUPPLIERS.find((s) => f.name.trim() === TRANSPORT_FEE_NAME[s]) ?? null;
}
/** A fee's name as printed for the client: an old «Transports (ZALUZI.LV)» loses the supplier. */
export const feeName = (f: Fee): string => (!f.supplier && transportOf(f) ? TRANSPORT_FEE : f.name);

/** Keep the estimate's transport fee of ONE supplier in step with that supplier's lines (`transportCents` 0 → never added). */
export function syncTransport<D extends Doc>(supplier: TransportSupplier, before: D | null, after: D, transportCents: number): void {
  const n = (d: D | null) => (d ? d.positions.reduce((a, p) => a + p.extras.filter((e) => e.supplier?.supplier === supplier).length, 0) : 0);
  const was = n(before), now = n(after);
  const i = after.fees.findIndex((f) => transportOf(f) === supplier);
  if (now > 0 && i < 0 && (was === 0 || before === null) && after.fees.length < 6 && transportCents > 0) after.fees.push({ name: TRANSPORT_FEE, price: transportCents, supplier });
  if (now === 0 && was > 0 && i >= 0) after.fees.splice(i, 1);
}

/** All suppliers at once: `cents` is each supplier's transport rule. */
export function syncSupplierTransports<D extends Doc>(before: D | null, after: D, cents: Partial<Record<TransportSupplier, number>>): void {
  for (const s of TRANSPORT_SUPPLIERS) syncTransport(s, before, after, cents[s] ?? 0);
}

/** How many supplier transports could NOT be added just now because the estimate already holds the most fee lines (the editor says so). */
export function transportBlocked<D extends Doc>(before: D | null, after: D, cents: Partial<Record<TransportSupplier, number>>): number {
  const n = (d: D | null, s: TransportSupplier) => (d ? d.positions.reduce((a, p) => a + p.extras.filter((e) => e.supplier?.supplier === s).length, 0) : 0);
  return TRANSPORT_SUPPLIERS.filter((s) => (cents[s] ?? 0) > 0 && n(after, s) > 0 && n(before, s) === 0 && !after.fees.some((f) => transportOf(f) === s)).length;
}
