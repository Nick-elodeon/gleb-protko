/**
 * Collectors (sweeps) instead of time windows (automation-architecture §2.1 p.4). Each collector selects «everything that is due
 * now and not older than its age limit» and writes a catalog event with a dedupe key per object and occasion — a second sweep
 * (or a sweep after the worker was down) writes nothing new, and the rule's run key makes a second run impossible anyway.
 *
 * Age limits: a visit reminder only for visits that have not started yet; overdue tasks up to 7 days; SLA up to 2 days;
 * stale deals up to 60 days; inactive clients within 30 days after the threshold.
 */
import { and, eq, gt, gte, isNotNull, lte, lt, notInArray, or, sql } from "drizzle-orm";
import { db, schema } from "../db";
import { withTx } from "../mutate";
import { emitEvent, type AnyEventName, type EventPayload } from "./events";
import { CLOSED_STATUSES } from "../crm/tasks";
import { inSendingHours } from "../crm/automations";
import { listPasses } from "../crm/passes";
import { ruleConfig, getRule } from "./registry";
import { runRuleSweeps, requeueStaleRuns } from "./dispatcher";
import { sweepDeletedFiles } from "./files";

const MIN = 60_000, H = 60 * MIN, D = 24 * H;

let sweepNow: Date | null = null;
async function put<N extends AnyEventName>(name: N, p: EventPayload<N>): Promise<boolean> {
  return Boolean(await withTx((tx) => emitEvent(tx, name, { occurredAt: sweepNow ?? undefined, ...p })));
}

/** Is the consuming rule switched on in the engine? (no consumer → no event, D-03) */
async function live(ruleKey: string) {
  if (!getRule(ruleKey)) return false;
  const c = await ruleConfig(ruleKey);
  return c.engine && c.enabled;
}

/** booking.upcoming: booked visits that start within the next `hours` (reminder_24h param) and have not started yet. */
export async function sweepUpcomingBookings(now: Date): Promise<number> {
  if (!(await live("polar.reminder_24h")) || !inSendingHours(now)) return 0;
  const cfg = await ruleConfig("polar.reminder_24h");
  const hours = Number(cfg.params.param) || 24;
  const rows = await db().select({ id: schema.bookings.id, startsAt: schema.bookings.startsAt }).from(schema.bookings)
    .where(and(eq(schema.bookings.status, "booked"), isNotNull(schema.bookings.contactId),
      gt(schema.bookings.startsAt, now), lte(schema.bookings.startsAt, new Date(now.getTime() + hours * H))));
  let n = 0;
  for (const r of rows) {
    const startsAt = r.startsAt.toISOString();
    if (await put("booking.upcoming", { data: { startsAt }, entity: { type: "booking", id: r.id }, business: "polar", dedupeKey: `booking.upcoming:${r.id}:${startsAt}` })) n++;
  }
  return n;
}

/**
 * 0028: дела, перенесённые из Bitrix (метка `bitrix`), и перенесённые сделки не будят напоминаний и эскалаций: пока идёт зеркало,
 * источник правды — Bitrix. После переключения метку снимают одной командой.
 */
const notMirrored = (T: typeof schema.tasks) => sql`not (${T.labels} @> array['bitrix']::text[])`;

/** task.due_soon (−1 h before due_at, or remind_at reached) and task.overdue (+24 h → escalate to the owner). */
export async function sweepTasks(now: Date): Promise<number> {
  const T = schema.tasks;
  let n = 0;
  if (await live("team.task_due_reminder")) {
    const rows = await db().select({ id: T.id, dueAt: T.dueAt, remindAt: T.remindAt, business: T.business }).from(T).where(and(
      notInArray(T.status, CLOSED_STATUSES), isNotNull(T.assigneeId), sql`${T.archivedAt} is null`, notMirrored(T),
      or(and(gt(T.dueAt, now), lte(T.dueAt, new Date(now.getTime() + H))), and(lte(T.remindAt, now), gt(T.remindAt, new Date(now.getTime() - D)))),
    ));
    for (const r of rows) {
      const remind = r.remindAt && r.remindAt <= now ? r.remindAt : null;
      const stamp = (remind ?? r.dueAt)!.toISOString();
      if (await put("task.due_soon", {
        data: { dueAt: r.dueAt?.toISOString() ?? null, remindAt: remind?.toISOString() ?? null }, entity: { type: "task", id: r.id }, business: r.business,
        dedupeKey: `task.due_soon:${r.id}:${remind ? "remind" : "due"}:${stamp}`,
      })) n++;
    }
  }
  if (await live("team.task_overdue")) {
    const rows = await db().select({ id: T.id, dueAt: T.dueAt, business: T.business, assigneeId: T.assigneeId }).from(T).where(and(
      notInArray(T.status, CLOSED_STATUSES), sql`${T.archivedAt} is null`, notMirrored(T), lt(T.dueAt, now), gt(T.dueAt, new Date(now.getTime() - 7 * D)),
    ));
    for (const r of rows) {
      const hours = (now.getTime() - r.dueAt!.getTime()) / H;
      const due = r.dueAt!.toISOString();
      if (r.assigneeId && await put("task.overdue", { data: { hoursOverdue: hours }, entity: { type: "task", id: r.id }, business: r.business, dedupeKey: `task.overdue:${r.id}:${due}` })) n++;
      if (hours >= 24 && await put("task.overdue", { data: { hoursOverdue: hours, escalate: true }, entity: { type: "task", id: r.id }, business: r.business, dedupeKey: `task.overdue:${r.id}:${due}:24h` })) n++;
    }
  }
  return n;
}

/**
 * conversation.sla_breached: «напомнить» (level 1, `slaDueAt` уже посчитан в рабочих минутах) и «ещё через N минут — владельцу»
 * (level 2, минуты эскалации бизнеса, тоже только рабочее время), not older than 2 days. Настройки — «Распределение».
 */
export async function sweepSla(now: Date): Promise<number> {
  if (!(await live("crm.sla_escalation"))) return 0;
  const C = schema.conversations;
  const rows = await db().select({ id: C.id, slaDueAt: C.slaDueAt, business: C.business }).from(C)
    .where(and(eq(C.status, "open"), lte(C.slaDueAt, now), gt(C.slaDueAt, new Date(now.getTime() - 2 * D))));
  let n = 0;
  const { routingSettings } = await import("../crm/routing");
  const { addWorkingMinutes, workingMinutesBetween } = await import("../crm/working-hours");
  for (const r of rows) {
    const due = r.slaDueAt!;
    const cfg = await routingSettings(r.business);
    const minutes = cfg.reminderMin + workingMinutesBetween(due, now, cfg.hours);
    if (await put("conversation.sla_breached", { data: { minutes, level: 1 }, entity: { type: "conversation", id: r.id }, business: r.business, dedupeKey: `sla:${r.id}:${due.toISOString()}:1` })) n++;
    if (now.getTime() >= addWorkingMinutes(due, cfg.escalationMin, cfg.hours).getTime()
      && await put("conversation.sla_breached", { data: { minutes, level: 2 }, entity: { type: "conversation", id: r.id }, business: r.business, dedupeKey: `sla:${r.id}:${due.toISOString()}:2` })) n++;
  }
  return n;
}

/** deal.stale: open deals without movement for `staleDays` (rule param), up to 60 days back. */
export async function sweepDeals(now: Date): Promise<number> {
  if (!(await live("crm.deal_stale"))) return 0;
  const days = Number((await ruleConfig("crm.deal_stale")).params.staleDays) || 7;
  const Dl = schema.deals;
  const rows = await db().select({ id: Dl.id, at: Dl.stageChangedAt, business: Dl.business }).from(Dl)
    .where(and(eq(Dl.status, "open"), sql`${Dl.externalSystem} is null`, lt(Dl.stageChangedAt, new Date(now.getTime() - days * D)), gt(Dl.stageChangedAt, new Date(now.getTime() - 60 * D))));
  let n = 0;
  for (const r of rows) {
    if (await put("deal.stale", { data: { days }, entity: { type: "deal", id: r.id }, business: r.business, dedupeKey: `deal.stale:${r.id}:${r.at.toISOString()}` })) n++;
  }
  return n;
}

/** pass.expiring: ≤1 session or ≤14 days left (status «Заканчивается»). One event per pass. */
export async function sweepPasses(now: Date): Promise<number> {
  if (!(await live("polar.pass_expiring")) || !inSendingHours(now)) return 0;
  let n = 0;
  for (const p of await listPasses({ limit: 2000 })) {
    if (p.status !== "ending") continue;
    if (await put("pass.expiring", { data: { remaining: p.remaining, endsAt: p.validUntil }, entity: { type: "pass", id: p.id }, business: "polar", dedupeKey: `pass.expiring:${p.id}` })) n++;
  }
  return n;
}

/** contact.inactive: Polar clients with ≥2 visits and no visit for `days` (winback param, ≥30), within 30 days after the threshold. */
export async function sweepInactive(now: Date): Promise<number> {
  if (!(await live("polar.winback")) || !inSendingHours(now)) return 0;
  const days = Math.max(30, Number((await ruleConfig("polar.winback")).params.param) || 30);
  const Ct = schema.contacts;
  const rows = await db().select({ id: Ct.id, last: Ct.lastVisitAt }).from(Ct).where(and(
    sql`${Ct.businesses} @> '["polar"]'::jsonb`, gte(Ct.visits, 2),
    lt(Ct.lastVisitAt, new Date(now.getTime() - days * D)), gte(Ct.lastVisitAt, new Date(now.getTime() - (days + 30) * D)),
  ));
  let n = 0;
  for (const r of rows) {
    const daysSince = Math.floor((now.getTime() - r.last!.getTime()) / D);
    if (await put("contact.inactive", { data: { days: daysSince }, entity: { type: "contact", id: r.id }, business: "polar", dedupeKey: `contact.inactive:${r.id}:${r.last!.toISOString().slice(0, 10)}` })) n++;
  }
  return n;
}

/** One engine tick (worker: every minute). Each collector is independent: one failing never stops the others. */
export async function runSweeps(now = new Date()): Promise<Record<string, number | string>> {
  const out: Record<string, number | string> = {};
  const steps: [string, () => Promise<number>][] = [
    ["booking.upcoming", () => sweepUpcomingBookings(now)],
    ["tasks", () => sweepTasks(now)],
    ["sla", () => sweepSla(now)],
    ["deal.stale", () => sweepDeals(now)],
    ["pass.expiring", () => sweepPasses(now)],
    ["contact.inactive", () => sweepInactive(now)],
    ["stale runs", () => requeueStaleRuns(now)],
    ["rule sweeps", () => runRuleSweeps(now)],
    ["files", () => sweepDeletedFiles(now)],
  ];
  sweepNow = now;
  try {
    for (const [k, f] of steps) {
      try { out[k] = await f(); } catch (e) { out[k] = `error: ${(e as Error).message}`; console.error(`[engine] sweep ${k}`, e); }
    }
  } finally { sweepNow = null; }
  return out;
}
