/**
 * Producers call `kickEngine()` after their transaction committed. With `ENGINE_INLINE=1` (tests, a laptop without the worker)
 * the queue is drained right away; otherwise this is a no-op and the worker picks the event up within 2 s.
 * Imports the engine lazily: producers (crm/service, crm/bookings, quote) are imported by the engine's rules — no cycle.
 */
export const ENGINE_INLINE = () => process.env.ENGINE_INLINE === "1";

/** Drains running in this process. A producer called from inside a rule must not wait for the drain that runs it. */
export const draining = { n: 0 };

let chain: Promise<unknown> = Promise.resolve();
export async function kickEngine(): Promise<void> {
  if (!ENGINE_INLINE() || draining.n > 0) return; // the running drain picks the new events up in its next round
  const p = chain.then(async () => (await import("./index")).drainEngine()).catch((e) => console.error("[engine] inline drain", e));
  chain = p;
  await p;
}
