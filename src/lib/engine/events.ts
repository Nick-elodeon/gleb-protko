/**
 * Wave 2 events (SPEC §5) that are not yet in `DomainEvents` of src/lib/mutate.ts (owned by wave 0; request in
 * docs/council/requests-w2.md). `emitEvent()` writes them to `domain_events` exactly like `emit(tx, …)` does.
 * Once mutate.ts includes these names, `emitEvent` becomes a thin alias.
 */
import { schema } from "../db";
import type { Business } from "../db/schema";
import { emit, type Actor, type DomainEvents, type Tx } from "../mutate";

export type EngineEvents = {
  /** sweep: −1 h before due_at or at remind_at */
  "task.due_soon": { dueAt: string | null; remindAt?: string | null };
  /** sweep: due_at passed; `escalate` = +24 h (owner) */
  "task.overdue": { hoursOverdue: number; escalate?: boolean };
  /** sweep: SLA 100 % (level 1) / 200 % (level 2) */
  "conversation.sla_breached": { minutes: number; level: 1 | 2 };
  /** sweep: deal without movement N days */
  "deal.stale": { days: number };
  /** sweep: T−24 h before a booked visit */
  "booking.upcoming": { startsAt: string };
  /** sweep: ≤1 session or ≤14 days left */
  "pass.expiring": { remaining: number | null; endsAt: string | null };
  /** sweep: no visit for longer than the usual interval (≥30 days) */
  "contact.inactive": { days: number };
  /** engine: a run failed for good / an event could not be dispatched after 5 attempts */
  "automation.run_failed": { ruleKey: string; runId: string; error: string };
  "event.dispatch_failed": { eventId: number; name: string; error: string };
  /** 16.12 «Входящие»: диалог передан человеку («Передать другому», «Принять»). */
  "conversation.assigned": { assigneeId: string; previousId: string | null };
  /** 16.12 «Входящие»: новое сообщение клиента (для пуша ответственному / владельцам; без текста клиента). */
  "inbox.new_message": { conversationId: string; messageId: string; assigneeId: string | null };
};
export type AnyEvents = DomainEvents & EngineEvents;
export type AnyEventName = keyof AnyEvents;

export type EventPayload<N extends AnyEventName> = {
  data: AnyEvents[N];
  entity?: { type: string; id: string };
  business?: Business | null;
  actor?: Actor;
  dedupeKey?: string;
  correlationId?: string;
  causationId?: number;
  depth?: number;
  /** Logical time of the event (collectors pass the sweep time); default now(). */
  occurredAt?: Date;
};

/** Write any catalog event (wave 0–1 names go through mutate.emit unchanged). Returns the id, or null when deduplicated. */
export async function emitEvent<N extends AnyEventName>(tx: Tx, name: N, p: EventPayload<N>): Promise<number | null> {
  const [row] = await tx.insert(schema.domainEvents).values({
    name, v: 1, entityType: p.entity?.type ?? null, entityId: p.entity?.id ?? null, business: p.business ?? null,
    actorKind: p.actor?.kind ?? "system", actorId: p.actor?.id ?? null, payload: p.data as Record<string, unknown>,
    correlationId: p.correlationId ?? null, causationId: p.causationId ?? null, depth: p.depth ?? 0, dedupeKey: p.dedupeKey ?? null,
    ...(p.occurredAt ? { occurredAt: p.occurredAt } : {}),
  }).onConflictDoNothing().returning({ id: schema.domainEvents.id });
  return row?.id ?? null;
}

/** Re-export for producers: the wave 0 typed emitter. */
export { emit };
