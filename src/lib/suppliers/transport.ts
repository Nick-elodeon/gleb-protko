/**
 * The transport of a supplier as ONE fee line per estimate (owner 15.12): added when the first line of that supplier appears,
 * removed with the last one, a hand-edited amount stays while the supplier's lines remain. Pure (browser and server).
 * ANWIS (15 €) and, when the owner sets a transport rule, ZALUZI.LV and Dextera work the same way.
 */
export type TransportSupplier = "anwis" | "zaluzi" | "dextera";
export const TRANSPORT_SUPPLIERS: readonly TransportSupplier[] = ["anwis", "zaluzi", "dextera"];

/** Fee line names: «Transports (Anwis)», «Transports (ZALUZI.LV)», «Transports (Dextera)». */
export const TRANSPORT_FEE_NAME: Record<TransportSupplier, string> = { anwis: "Transports (Anwis)", zaluzi: "Transports (ZALUZI.LV)", dextera: "Transports (Dextera)" };

type Doc = { positions: { extras: { supplier?: { supplier: string } | null }[] }[]; fees: { name: string; price: number }[] };

/** Keep the estimate's transport fee of ONE supplier in step with that supplier's lines (`transportCents` 0 → never added). */
export function syncTransport<D extends Doc>(supplier: TransportSupplier, before: D | null, after: D, transportCents: number): void {
  const n = (d: D | null) => (d ? d.positions.reduce((a, p) => a + p.extras.filter((e) => e.supplier?.supplier === supplier).length, 0) : 0);
  const was = n(before), now = n(after);
  const name = TRANSPORT_FEE_NAME[supplier];
  const i = after.fees.findIndex((f) => f.name === name);
  if (now > 0 && i < 0 && (was === 0 || before === null) && after.fees.length < 6 && transportCents > 0) after.fees.push({ name, price: transportCents });
  if (now === 0 && was > 0 && i >= 0) after.fees.splice(i, 1);
}

/** All suppliers at once: `cents` is each supplier's transport rule. */
export function syncSupplierTransports<D extends Doc>(before: D | null, after: D, cents: Partial<Record<TransportSupplier, number>>): void {
  for (const s of TRANSPORT_SUPPLIERS) syncTransport(s, before, after, cents[s] ?? 0);
}

/** How many supplier transports could NOT be added just now because the estimate already holds the most fee lines (the editor says so). */
export function transportBlocked<D extends Doc>(before: D | null, after: D, cents: Partial<Record<TransportSupplier, number>>): number {
  const n = (d: D | null, s: TransportSupplier) => (d ? d.positions.reduce((a, p) => a + p.extras.filter((e) => e.supplier?.supplier === s).length, 0) : 0);
  return TRANSPORT_SUPPLIERS.filter((s) => (cents[s] ?? 0) > 0 && n(after, s) > 0 && n(before, s) === 0 && !after.fees.some((f) => f.name === TRANSPORT_FEE_NAME[s])).length;
}
