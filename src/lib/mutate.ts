/**
 * Audit + domain events in the caller's transaction (SPEC §4.2).
 *
 * - `mutate(tx, …)` writes one `audit_log` row (and optionally a domain event) — service functions are the only callers.
 * - `emit(tx, name, payload)` writes one `domain_events` row. Wave 0–1: nobody reads them; wave 2: the engine dispatcher.
 *
 * Both take a `Tx` (a drizzle transaction). Passing `db()` is a type error: a rolled back change never leaves an audit
 * row or an event behind.
 */
import type { PgTransaction } from "drizzle-orm/pg-core";
import type { PostgresJsQueryResultHKT } from "drizzle-orm/postgres-js";
import type { ExtractTablesWithRelations } from "drizzle-orm";
import { db, schema } from "./db";
import type { ActorKind, AuditAction, Business } from "./db/schema";

type FullSchema = typeof schema;
/** A drizzle transaction. `db()` is not assignable (it has no `rollback`). */
export type Tx = PgTransaction<PostgresJsQueryResultHKT, FullSchema, ExtractTablesWithRelations<FullSchema>>;

/** Run `fn` in a transaction. */
export function withTx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db().transaction(fn);
}

export type Actor = { kind: ActorKind; id?: string | null };
export const SYSTEM: Actor = { kind: "system" };
export const userActor = (id: string | null | undefined): Actor => (id ? { kind: "user", id } : SYSTEM);

/** Changed fields: `{field: [old, new]}`. */
export type Changes = Record<string, [unknown, unknown]>;

// ------------------------------------------------------------------ events

/**
 * Event catalog (SPEC §5). Data shapes are fixed for events produced in waves 0–1; later waves extend the map.
 * An event exists only if it has a consumer (D-03).
 */
export type DomainEvents = {
  "comment.created": { commentId: string; parentId?: string | null };
  "mention.created": { commentId: string; userIds: string[] };
  "attachment.added": { attachmentId: string; tag?: string | null };
  "task.created": { assigneeId?: string | null; createdBy?: string | null; kind: string };
  "task.assigned": { from: string | null; to: string | null };
  "task.status_changed": { from: string; to: string };
  "task.review_requested": { result?: null };
  "task.reviewed": { result: "accepted" | "returned" };
  "checklist.out_of_range": { metricKey: string; value: number };
  "deal.stage_changed": { from: string; to: string };
  "order.stage_changed": { from: string; to: string };
  /** «Замер готов» (SPEC §3.9): `items` — число позиций в таблице замера. */
  "order.measurement_recorded": { orderId: string; items: number };
  "quote.sent": { quoteId: string; version: number };
  "payment.recorded": { amountCents: number; orderId?: string | null; bookingId?: string | null };
  "booking.created": { origin: string };
  "booking.moved": { origin: string };
  "booking.cancelled": { origin: string };
  "booking.attended": { passId?: string | null };
  "booking.no_show": Record<string, never>;
  "debt.reminder_requested": { orderId: string; text?: string };
  "conversation.message_received": { conversationId: string; channel: string; lang?: string; first?: boolean };
  // ---- wave 2 (2A sweeps / engine, 2B approvals)
  /** sweep: −1 h before due_at or at remind_at */
  "task.due_soon": { dueAt: string | null; remindAt?: string | null };
  /** sweep: due_at passed; `escalate` = +24 h (owner) */
  "task.overdue": { hoursOverdue: number; escalate?: boolean };
  /** sweep: SLA 100 % (level 1) / 200 % (level 2) */
  "conversation.sla_breached": { minutes: number; level: 1 | 2 };
  "deal.stale": { days: number };
  "booking.upcoming": { startsAt: string };
  "pass.expiring": { remaining: number | null; endsAt: string | null };
  "contact.inactive": { days: number };
  "automation.run_failed": { ruleKey: string; runId: string; error: string };
  "event.dispatch_failed": { eventId: number; name: string; error: string };
  "approval.requested": { risk?: string; amountCents?: number | null; [k: string]: unknown };
  "approval.decided": { decision: string; via?: string; batchKey?: string; [k: string]: unknown };
  "approval.expired": Record<string, unknown>;
  // ---- wave 3 (3B lab; written by `emitLab`, src/lib/lab/core.ts). 3A (ai.*) and 3C (metrics.*) emit no domain events yet.
  "lab.idea.created": { itemId: string; source: string };
  "lab.experiment.accepted": { itemId: string };
  "lab.experiment.started": { itemId: string };
  "lab.experiment.finished": { itemId: string; early: boolean };
  "lab.report.accepted": { itemId: string };
  "lab.experiment.closed": { itemId: string; decision: string };
  "lab.decision.applied": { itemId: string; decision?: string };
  "lab.learning.saved": { itemId: string };
  // ---- wave 4 (4-0 public zone, src/lib/links). Entity = the linked object (order, quote…), actor = client_link.
  /** A client opened a link page (reloads within 10 min are not counted). `views` = counted opens so far. */
  "link.viewed": { linkId: string; purpose: string; views: number; first: boolean };
  /** A public POST was accepted (after link, rate limit, honeypot and zod). Packages emit their own event next to it. */
  "link.submitted": { linkId: string | null; purpose: string | null; action: string };
  // ---- wave 4A (quote and order links; entity = quote / order / deal, actor = client_link).
  "quote.accepted": { quoteId: string; orderId: string | null; number: string; acceptedBy: string; totalCents: number };
  "quote.question_asked": { quoteId: string; orderId: string | null; number: string; commentId: string };
  "order.question_asked": { orderId: string; commentId: string };
  "measure.request_submitted": { orderId: string | null; dealId: string | null; taskId: string; slots: number };
  // ---- wave 4B (feedback). Entity = feedback.
  "feedback.received": { feedbackId: string; rating: number; channel: "link" | "manual"; updated: boolean };
  // ---- wave 4C (consents and health). Payloads never carry health answers.
  "waiver.signed": { waiverId: string; result: "ok" | "needs_review" | "blocked" };
  "booking.requested": { contactId: string; taskId: string };
  // ---- wave 5 «Контент» (package A contract, requests-w5.md §6). Entity = the object; payloads never carry tokens,
  // C3 data or image bytes. An event is emitted only once its consumer exists (D-03).
  /** B/C: a new post version (ai | edit | manual | revert). */
  "post.version_created": { postId: string; version: number; source: "ai" | "edit" | "manual" | "revert" };
  /** E: `post.publish` approved → the consumer creates `publication_deliveries`. */
  "post.approved": { postId: string; version: number; channels: string[]; format: "feed" | "story"; when: string };
  /** E: a delivery changed status (`unknown` is final until a person decides). */
  "delivery.status_changed": { deliveryId: string; postId: string; from: string; to: string };
  /** D: a plan run finished (AI or manual). */
  "content.plan_ready": { planRunId: string; ideas: number; mode: "ai" | "manual" };
  /** C/F: ≥3 similar signals → a lesson candidate (consumer requests `content.lesson`). */
  "content.lesson_candidate": { lessonId: string; area: string; signals: number };
  /** E: an account was connected / revoked / broke. */
  "social.connection_changed": { connectionId: string; channel: string; status: string };
  /** F: ads analysis finished → hypotheses for the lab. */
  "ads.analysis_finished": { runId: string; hypotheses: number; mode: "ai" | "rules" };
  /** F: SEO audit finished. */
  "seo.audit_finished": { runId: string; score: number | null; findings: number };
  // ---- wave 5C «Деньги-минимум». Entity = invoice / expense; payloads carry no client data (no names, no addresses).
  "invoice.issued": { invoiceId: string; number: string; totalCents: number; kind: "invoice" | "credit" };
  "invoice.sent": { invoiceId: string; number: string; via: "channel" | "manual" | "approval" };
  "invoice.paid": { invoiceId: string; number: string; totalCents: number };
  "invoice.voided": { invoiceId: string; number: string; creditId: string };
  "expense.recorded": { expenseId: string; amountCents: number; category: string; viaReceipt: boolean };
  // ---- wave 5 (package E) «Данные клиента». Entity = data_request / retention_report. Payloads: counts only, never personal data.
  /** The owner logged a client's export / erasure request (the 30-day term starts). */
  "data.request_received": { requestId: string; kind: string; dueAt: string };
  /** A client's ZIP export was built (counts per table). */
  "data.exported": { requestId: string | null; tables: number; files: number; health: boolean };
  /** An erasure was carried out after the approval `data.delete`. */
  "data.erased": { requestId: string | null; contactStays: boolean; steps: number };
  /** The daily dry run found something older than the retention rules (nothing is deleted before the approval). */
  "data.retention_reported": { reportId: string; contacts: number; waivers: number };
  /** The owner approved a report and the deletion ran. */
  "data.retention_executed": { reportId: string; erased: number; messagesDeleted: number; waiversPurged: number };
  // ---- wave 6B «P&L, закрытие месяца, пакет бухгалтеру». Entity = month_close; payloads carry no amounts and no client data.
  /** The owner approved `month.close`: documents of the month are frozen. */
  "month.closed": { period: string; forced: boolean };
  /** The owner reopened a closed month (the reason is in the audit and the row history). */
  "month.reopened": { period: string; reason: string };
  /** An accountant package / report file was downloaded (counts only). */
  "report.exported": { period: string; kind: string; business: string; files: number };
};
export type DomainEventName = keyof DomainEvents;

export type EmitPayload<N extends DomainEventName> = {
  data: DomainEvents[N];
  entity?: { type: string; id: string };
  business?: Business | null;
  actor?: Actor;
  /** Same key twice → the second emit is a no-op. */
  dedupeKey?: string;
  correlationId?: string;
  causationId?: number;
  depth?: number;
  v?: number;
};

/** Write a domain event in the transaction. Returns the event id, or null when deduplicated. */
export async function emit<N extends DomainEventName>(tx: Tx, name: N, p: EmitPayload<N>): Promise<number | null> {
  const [row] = await tx.insert(schema.domainEvents).values({
    name, v: p.v ?? 1, entityType: p.entity?.type ?? null, entityId: p.entity?.id ?? null, business: p.business ?? null,
    actorKind: p.actor?.kind ?? "system", actorId: p.actor?.id ?? null, payload: p.data as Record<string, unknown>,
    correlationId: p.correlationId ?? null, causationId: p.causationId ?? null, depth: p.depth ?? 0, dedupeKey: p.dedupeKey ?? null,
  }).onConflictDoNothing().returning({ id: schema.domainEvents.id });
  return row?.id ?? null;
}

// ------------------------------------------------------------------ audit

export type MutateInput = {
  entityType: string;
  entityId: string;
  changes: Changes;
  actor: Actor;
  action?: AuditAction;
  /** Written together with the audit row. */
  event?: { [N in DomainEventName]: { name: N; data: DomainEvents[N]; business?: Business | null; dedupeKey?: string } }[DomainEventName];
  aiRunId?: string | null;
  runId?: string | null;
};

/** Keep only fields whose value really changed (dates compared by time). */
export function diff(before: Record<string, unknown>, after: Record<string, unknown>, fields?: string[]): Changes {
  const out: Changes = {};
  for (const k of fields ?? Object.keys(after)) {
    const a = before[k], b = after[k];
    const norm = (v: unknown) => (v instanceof Date ? v.toISOString() : JSON.stringify(v ?? null));
    if (norm(a) !== norm(b)) out[k] = [a instanceof Date ? a.toISOString() : a ?? null, b instanceof Date ? b.toISOString() : b ?? null];
  }
  return out;
}

/** Audit one change of one entity (and emit its event) in the transaction. A no-op update (no changes, no event) writes nothing. */
export async function mutate(tx: Tx, m: MutateInput): Promise<void> {
  const action = m.action ?? "update";
  if (!Object.keys(m.changes).length && !m.event && action === "update") return;
  await tx.insert(schema.auditLog).values({
    entityType: m.entityType, entityId: m.entityId, action, actorKind: m.actor.kind, actorId: m.actor.id ?? null,
    changes: m.changes, aiRunId: m.aiRunId ?? null, runId: m.runId ?? null,
  });
  if (m.event) {
    await emit(tx, m.event.name, {
      data: m.event.data as never, entity: { type: m.entityType, id: m.entityId }, business: m.event.business ?? null,
      actor: m.actor, dedupeKey: m.event.dedupeKey,
    });
  }
}
