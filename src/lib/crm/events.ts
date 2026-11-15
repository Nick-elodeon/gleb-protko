import { emit as emitDomain, type Tx, type DomainEventName, type EmitPayload } from "../mutate";

/**
 * Decoupling between packages: producers (orders, quotes, bookings, payments) call `emit()`; consumers (auto-task rules)
 * register with `on()`. Without handlers emit() does nothing. A failing handler never breaks the producer.
 */
export type CrmEvents = {
  quote_sent: { quoteId: string; orderId?: string | null; dealId?: string | null; contactId?: string | null; actor?: string };
  order_stage: { orderId: string; contactId: string; from: string; to: string; actor?: string };
  booking_created: { bookingId: string; contactId?: string | null; origin?: string; actor?: string };
  booking_no_show: { bookingId: string; contactId?: string | null; actor?: string };
  /** The «Напомнить» button on /finance: a ready text goes to «К отправке». `text` overrides the template of the `debt` rule. */
  debt_reminder: { orderId: string; contactId: string; amountCents: number; text?: string; actor?: string };
  payment_recorded: { paymentId: string; contactId: string; orderId?: string | null; amountCents: number; kind: string; actor?: string };
};
export type CrmEventName = keyof CrmEvents;
export type CrmHandler<E extends CrmEventName> = (payload: CrmEvents[E]) => void | Promise<void>;

const g = globalThis as unknown as { __gpHandlers?: Map<string, Set<CrmHandler<never>>> };
const registry = () => (g.__gpHandlers ??= new Map());

/** Register a handler; returns an unsubscribe function. */
export function on<E extends CrmEventName>(event: E, handler: CrmHandler<E>): () => void {
  const set = registry().get(event) ?? new Set();
  set.add(handler as CrmHandler<never>);
  registry().set(event, set);
  return () => { set.delete(handler as CrmHandler<never>); };
}

/**
 * Fire an event.
 * - `emit(event, payload)` — legacy in-process bus: handlers run sequentially; errors are logged and swallowed.
 * - `emit(tx, name, payload)` — writes a `domain_events` row in the transaction (src/lib/mutate.ts). Producers move to
 *   this form in wave 2 and call the legacy bus in parallel until their rule is switched to the engine.
 */
export async function emit<E extends CrmEventName>(event: E, payload: CrmEvents[E]): Promise<void>;
export async function emit<N extends DomainEventName>(tx: Tx, name: N, payload: EmitPayload<N>): Promise<void>;
export async function emit(a: unknown, b: unknown, c?: unknown): Promise<void> {
  if (typeof a !== "string") {
    await emitDomain(a as Tx, b as DomainEventName, c as EmitPayload<DomainEventName>);
    return;
  }
  return emitLegacy(a as CrmEventName, b as CrmEvents[CrmEventName]);
}

async function emitLegacy<E extends CrmEventName>(event: E, payload: CrmEvents[E]): Promise<void> {
  const set = registry().get(event);
  if (!set?.size) return;
  for (const h of [...set]) {
    try { await (h as CrmHandler<E>)(payload); } catch (e) { console.error(`[events] handler for ${event} failed`, e); }
  }
}

/** Test helper. */
export function clearHandlers() {
  registry().clear();
}
