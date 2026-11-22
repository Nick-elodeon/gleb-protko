/**
 * Engine dispatcher (ROADMAP 2A, SPEC §4.4–4.5).
 *
 *  - Reads `domain_events` with `dispatched_at is null and failed_at is null`, `for update skip locked` (several workers never
 *    take the same event), oldest first.
 *  - For each event: every matching rule whose switch is on (`engine`), enabled, and not stale → one `automation_runs` row
 *    keyed by `idempotency_key` (unique). A second delivery of the same event — or a second event about the same object when the
 *    rule has a natural key — finds the run and does nothing: one event twice → one run.
 *  - A failing rule fails its run and the event: the event is retried (attempts + 1) on the next poll; succeeded runs are not
 *    repeated. After 5 attempts the event gets `failed_at`, the run stays `failed`, and `event.dispatch_failed` /
 *    `automation.run_failed` are written (owner notification, «Решения → Сбои»).
 *  - Consumers (notifications) run for the same events; they are idempotent through notification dedupe keys.
 *
 * `ENGINE_INLINE=1` (tests, a laptop without the worker): `kickEngine()` drains the queue right after the producer's
 * transaction; otherwise the worker polls every 2 s.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { RuleLevel, RunStep } from "../db/schema";
import { withTx, type Tx } from "../mutate";
import { emitEvent } from "./events";
import { allRules, getRule, ruleConfig, rulesFor, type EventRow, type RuleDef, type RunOutcome, type SweepHit, type SweepContext } from "./registry";
import { consumersFor } from "./consumers";

export const MAX_ATTEMPTS = 5;
export const POLL_MS = 2000;
const DEFAULT_STALE_MIN = 3 * 24 * 60;

import { kickEngine, ENGINE_INLINE, draining } from "./kick";
export { kickEngine, ENGINE_INLINE };

const nowIso = () => new Date().toISOString();
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 1000);

type RunKey = { rule: RuleDef; idempotencyKey: string; triggerKind: "event" | "sweep"; eventId?: number | null; entity?: { type: string; id: string } | null; contactId?: string | null; correlationId?: string | null };

/**
 * Claim a run by its idempotency key. Returns the run id to execute, or null when the key already has a run that must not be
 * repeated (succeeded / skipped / running elsewhere / out of attempts).
 */
async function claimRun(k: RunKey, level: RuleLevel): Promise<string | null> {
  const R = schema.automationRuns;
  const [created] = await db().insert(R).values({
    ruleKey: k.rule.key, business: k.rule.business, eventId: k.eventId ?? null, triggerKind: k.triggerKind,
    entityType: k.entity?.type ?? null, entityId: k.entity?.id ?? null, contactId: k.contactId ?? null,
    status: "running", level, idempotencyKey: k.idempotencyKey, correlationId: k.correlationId ?? null, attempts: 1,
  }).onConflictDoNothing({ target: R.idempotencyKey }).returning({ id: R.id });
  if (created) return created.id;
  // Existing run: only a failed one is retried (atomically: one retrier wins).
  const [retry] = await db().update(R).set({ status: "running", attempts: sql`${R.attempts} + 1`, error: null, startedAt: new Date() })
    .where(and(eq(R.idempotencyKey, k.idempotencyKey), eq(R.status, "failed"), sql`${R.attempts} < ${MAX_ATTEMPTS}`))
    .returning({ id: R.id });
  return retry?.id ?? null;
}

/**
 * Запуск, оставшийся `running` после падения процесса, считается упавшим: переводим в `failed` — тогда `claimRun` его повторит
 * (до MAX_ATTEMPTS). Идемпотентно: второй вызов ничего не находит. Вызывается при старте воркера и сборщиком каждую минуту.
 */
export const STALE_RUN_MIN = 10;
export async function requeueStaleRuns(now = new Date(), staleMin = STALE_RUN_MIN): Promise<number> {
  const R = schema.automationRuns;
  const rows = await db().update(R).set({
    status: "failed", error: "Процесс прервался: запуск завис в «выполняется»", finishedAt: now,
    steps: sql`${R.steps} || ${JSON.stringify([{ action: "run", status: "failed", error: "Процесс прервался", at: now.toISOString() }])}::jsonb`,
  }).where(and(eq(R.status, "running"), sql`${R.startedAt} < ${new Date(now.getTime() - staleMin * 60_000).toISOString()}::timestamptz`)).returning({ id: R.id });
  return rows.length;
}

/** S4: a run that queued a message (`tasks.send_after` in the future) gets the undo window in the journal. */
async function undoWindowOf(out: RunOutcome): Promise<Date | null> {
  const ids = new Set<string>();
  if (out.entity?.type === "task") ids.add(out.entity.id);
  for (const st of out.steps ?? []) {
    const o = st.output as { taskId?: unknown } | undefined;
    if (o && typeof o.taskId === "string") ids.add(o.taskId);
  }
  if (!ids.size) return null;
  const rows = await db().select({ at: schema.tasks.sendAfter }).from(schema.tasks).where(inArray(schema.tasks.id, [...ids]));
  const now = Date.now();
  const at = rows.map((r) => r.at?.getTime() ?? 0).filter((t) => t > now);
  return at.length ? new Date(Math.max(...at)) : null;
}

async function finishRun(id: string, out: RunOutcome, level: RuleLevel) {
  const steps: RunStep[] = (out.steps ?? []).map((s) => ({ ...s, at: nowIso() }));
  const undoUntil = await undoWindowOf(out).catch(() => null);
  await db().update(schema.automationRuns).set({
    ...(undoUntil ? { undoUntil } : {}),
    status: out.status, effectiveLevel: out.effectiveLevel ?? level, reason: out.reason ?? null, steps, finishedAt: new Date(), error: null,
    ...(out.entity ? { entityType: out.entity.type, entityId: out.entity.id } : {}),
    ...(out.contactId ? { contactId: out.contactId } : {}),
  }).where(eq(schema.automationRuns.id, id));
}

async function failRun(id: string, e: unknown): Promise<{ attempts: number }> {
  const [r] = await db().update(schema.automationRuns).set({
    status: "failed", error: errText(e), finishedAt: new Date(),
    steps: sql`${schema.automationRuns.steps} || ${JSON.stringify([{ action: "run", status: "failed", error: errText(e), at: nowIso() }])}::jsonb`,
  }).where(eq(schema.automationRuns.id, id)).returning({ attempts: schema.automationRuns.attempts });
  return { attempts: r?.attempts ?? MAX_ATTEMPTS };
}

/** Final failure of a run: one event per run (dedupe), consumed by the owner notification. */
async function reportRunFailed(rule: RuleDef, runId: string, error: string, entity?: { type: string; id: string } | null) {
  await withTx((tx) => emitEvent(tx, "automation.run_failed", {
    data: { ruleKey: rule.key, runId, error }, entity: entity ?? { type: "automation_run", id: runId }, business: rule.business,
    dedupeKey: `automation.run_failed:${runId}`,
  }));
}

const isStale = (rule: RuleDef, ev: EventRow, now: Date) => now.getTime() - ev.occurredAt.getTime() > (rule.staleAfterMin ?? DEFAULT_STALE_MIN) * 60_000;

/** Execute one rule for one event. Throws when the rule failed (the event is retried). */
async function runRuleForEvent(rule: RuleDef, ev: EventRow, now: Date): Promise<void> {
  if (!rule.run) return;
  if (rule.match && !rule.match(ev)) return;
  const cfg = await ruleConfig(rule.key);
  if (!cfg.engine || (!cfg.enabled && !rule.runsWhenDisabled?.includes(ev.name))) return; // legacy owns it / switched off
  if (isStale(rule, ev, now)) return;
  const entity = ev.entityType && ev.entityId ? { type: ev.entityType, id: ev.entityId } : null;
  // 0029: while Altegio sends the messages to Polar clients, the panel stays silent about its records and clients (no run: after the switch to
  // «панель» the next sweep / event is handled as usual)
  if (await altegioOwns(rule.key, { entity, contactId: (ev.payload as { contactId?: string } | null)?.contactId ?? null })) return;
  const id = await claimRun({
    rule, idempotencyKey: rule.idempotencyKey ? rule.idempotencyKey(ev) : `${rule.key}:event:${ev.id}`, triggerKind: "event",
    eventId: ev.id, entity, correlationId: ev.correlationId,
  }, cfg.level);
  if (!id) return;
  try {
    await finishRun(id, await rule.run({ rule, cfg, event: ev, now }), cfg.level);
  } catch (e) {
    const { attempts } = await failRun(id, e);
    if (attempts >= MAX_ATTEMPTS) await reportRunFailed(rule, id, errText(e), entity);
    throw e;
  }
}

/** Handle one event: rules, then consumers. */
async function handleEvent(ev: EventRow, now: Date): Promise<void> {
  const errors: unknown[] = [];
  for (const rule of rulesFor(ev.name)) {
    try { await runRuleForEvent(rule, ev, now); } catch (e) { errors.push(e); }
  }
  for (const c of consumersFor(ev.name)) {
    try { await c.run(ev); } catch (e) { errors.push(e); }
  }
  if (errors.length) throw errors[0];
}

async function markFailedAttempt(tx: Tx, ev: EventRow, e: unknown) {
  const attempts = ev.attempts + 1;
  const final = attempts >= MAX_ATTEMPTS;
  await tx.update(schema.domainEvents).set({ attempts, error: errText(e), ...(final ? { failedAt: new Date() } : {}) })
    .where(eq(schema.domainEvents.id, ev.id));
  if (final && ev.name !== "event.dispatch_failed" && ev.name !== "automation.run_failed") {
    await emitEvent(tx, "event.dispatch_failed", {
      data: { eventId: ev.id, name: ev.name, error: errText(e) }, entity: ev.entityType && ev.entityId ? { type: ev.entityType, id: ev.entityId } : undefined,
      business: ev.business, dedupeKey: `event.dispatch_failed:${ev.id}`, causationId: ev.id, depth: ev.depth + 1,
    });
  }
}

/**
 * One poll: take up to `limit` pending events (skip locked) and dispatch them. Returns how many were taken.
 * A failed event waits before the next try: 10 s, 30 s, 70 s, 150 s after it occurred (exponential backoff).
 */
export async function dispatchBatch(limit = 20, now = new Date()): Promise<{ taken: number; failed: number }> {
  return db().transaction(async (tx) => {
    const rows = await tx.select().from(schema.domainEvents)
      .where(sql`${schema.domainEvents.dispatchedAt} is null and ${schema.domainEvents.failedAt} is null
        and (${schema.domainEvents.attempts} = 0
          or ${schema.domainEvents.occurredAt} + (power(2, ${schema.domainEvents.attempts}) - 1) * interval '10 seconds' <= ${now.toISOString()}::timestamptz)`)
      .orderBy(schema.domainEvents.id).limit(limit).for("update", { skipLocked: true });
    let failed = 0;
    for (const ev of rows) {
      try {
        await handleEvent(ev, now);
        await tx.update(schema.domainEvents).set({ dispatchedAt: new Date(), error: null }).where(eq(schema.domainEvents.id, ev.id));
      } catch (e) {
        failed++;
        await markFailedAttempt(tx, ev, e);
      }
    }
    return { taken: rows.length, failed };
  });
}

/** 0029: a client message rule of Polar whose subject belongs to Altegio while Altegio sends the messages. */
async function altegioOwns(ruleKey: string, s: { entity: { type: string; id: string } | null; contactId: string | null }): Promise<boolean> {
  const m = await import("../altegio/messages");
  if (!m.ALTEGIO_OWNED_RULES.has(ruleKey)) return false;
  return m.altegioOwnsMessage(s);
}

/** Run a rule-level sweep (rules with `sweep` + `runHit`): each hit → one run keyed by the hit key. */
async function runRuleSweep(rule: RuleDef, now: Date): Promise<number> {
  if (!rule.sweep || !rule.runHit) return 0;
  const cfg = await ruleConfig(rule.key);
  if (!cfg.engine || !cfg.enabled) return 0;
  const ctx: SweepContext = { rule, cfg, now };
  let n = 0;
  for (const hit of await rule.sweep(ctx)) {
    if (await altegioOwns(rule.key, { entity: hit.entity ?? null, contactId: hit.contactId ?? null })) continue;
    const id = await claimRun({ rule, idempotencyKey: `${rule.key}:${hit.key}`, triggerKind: "sweep", entity: hit.entity, contactId: hit.contactId }, cfg.level);
    if (!id) continue;
    try {
      await finishRun(id, await rule.runHit(ctx, hit as SweepHit), cfg.level);
      n++;
    } catch (e) {
      const { attempts } = await failRun(id, e);
      if (attempts >= MAX_ATTEMPTS) await reportRunFailed(rule, id, errText(e), hit.entity);
    }
  }
  return n;
}

export async function runRuleSweeps(now = new Date()): Promise<number> {
  let n = 0;
  for (const r of allRules()) if (r.sweep) n += await runRuleSweep(r, now);
  return n;
}

/**
 * Process the queue until it is empty (tests, ENGINE_INLINE). Events produced by rules are dispatched in the same drain;
 * `maxRounds` stops a runaway chain. Failed events are retried up to MAX_ATTEMPTS within the drain only when `retry` is set.
 */
export async function drainEngine(opts: { now?: Date; maxRounds?: number; retry?: boolean } = {}): Promise<{ events: number; failed: number }> {
  let events = 0, failed = 0;
  draining.n++;
  try {
    for (let i = 0; i < (opts.maxRounds ?? 50); i++) {
      const r = await dispatchBatch(50, opts.now ?? new Date());
      events += r.taken; failed += r.failed;
      if (!r.taken || (r.failed === r.taken && !opts.retry)) break;
    }
  } finally { draining.n--; }
  return { events, failed };
}

/** Retry a failed run by hand («Повторить» in «Решения → Сбои»). */
export async function retryRun(runId: string): Promise<boolean> {
  const [r] = await db().select().from(schema.automationRuns).where(eq(schema.automationRuns.id, runId));
  if (!r || r.status !== "failed") return false;
  const rule = getRule(r.ruleKey);
  if (!rule) return false;
  await db().update(schema.automationRuns).set({ attempts: 0 }).where(eq(schema.automationRuns.id, runId));
  if (r.eventId) {
    await db().update(schema.domainEvents).set({ failedAt: null, dispatchedAt: null, attempts: 0 }).where(eq(schema.domainEvents.id, r.eventId));
    await kickEngine();
  } else await runRuleSweep(rule, new Date());
  return true;
}
