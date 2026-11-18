/**
 * «Намеренное состояние» объекта (M3-11, critic P1-1). One table for pauses, autopauses, the kill switch and returns:
 *   - every successful action writes what is wanted of the object now (`desired`), by whom (human 3 > stop 2 > protect 1) and, for a
 *     timed pause, ONE term `revert_at` (= the confirmation window of an autopause, «Пауза до утра»);
 *   - a newer action on the object supersedes the older intent: an autopause made at 14:00 and a human «пауза до утра» at 15:00 →
 *     at 18:00 nothing is resumed (the protect intent is superseded);
 *   - an automatic return runs only when (1) no other action happened on the object or its parents after the intent, (2) the stop
 *     is off, (3) the object still has the fingerprint we left it with (nobody changed it in the cabinet); otherwise a person is asked;
 *   - the kill switch cancels pending returns at once; after it is released they do NOT fire in a batch (they are cancelled).
 * A protect source never overrides an active human intent of the last 24 hours (`mayOverride`).
 */
import { and, eq, gt, inArray, isNotNull, lte, ne, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { AdPlatform, AdsAction, AdsIntendedState, Business, IntentSource } from "@/lib/db/schema";
import { isStopped } from "./killswitch";

const I = schema.adsIntendedState;
const A = schema.adsActions;
export const PRIORITY: Record<IntentSource, number> = { human: 3, stop: 2, protect: 1 };
export const HUMAN_GUARD_MS = 24 * 3_600_000;

const sourceOf = (a: Pick<AdsAction, "initiator">): IntentSource => (a.initiator === "protect" ? "protect" : a.initiator === "stop" ? "stop" : "human");

/** May an action of `source` change an object whose active intents are `active`? */
export function mayOverride(source: IntentSource, active: (Pick<AdsIntendedState, "source" | "createdAt"> & { revertAt?: Date | null })[], now: Date): boolean {
  // a higher source wins while it is fresh (24 h) or while its own term is still running («пауза до утра» of a person)
  return !active.some((x) => PRIORITY[x.source] > PRIORITY[source] && (now.getTime() - x.createdAt.getTime() < HUMAN_GUARD_MS || (!!x.revertAt && x.revertAt.getTime() > now.getTime())));
}

export async function activeIntents(platform: AdPlatform, targetExternalId: string): Promise<AdsIntendedState[]> {
  return db().select().from(I).where(and(eq(I.platform, platform), eq(I.targetExternalId, targetExternalId), inArray(I.state, ["active", "asked"])));
}

/**
 * After an action became `ok` (executor / reconciler): supersede what was wanted before and record the new wish. A return action
 * (`revert_of` set, initiator system) closes its intent instead of opening a new one.
 */
export async function recordIntentAfterOk(a: AdsAction, fingerprintAfter: string | null, now = new Date()): Promise<AdsIntendedState | null> {
  if (a.kind === "negative_add" || a.kind === "ip_exclude") return null; // a negative / an IP block is not a state of the object
  // «человек > стоп > защита»: an automatic action never supersedes the wish of a higher source (its term and return stay)
  const src = a.intentId ? null : sourceOf(a);
  const prev = await db().update(I).set({ state: "superseded", closedAt: now })
    .where(and(eq(I.platform, a.platform), eq(I.targetExternalId, a.targetExternalId), inArray(I.state, ["active", "asked"]), a.intentId ? ne(I.id, a.intentId) : sql`true`,
      src ? lte(I.priority, PRIORITY[src]) : sql`true`)).returning();
  if (a.intentId) {
    await db().update(I).set({ state: "done", closedAt: now }).where(eq(I.id, a.intentId));
    return null;
  }
  const source = sourceOf(a);
  const [row] = await db().insert(I).values({
    business: a.business, platform: a.platform, accountId: a.accountId, targetLevel: a.targetLevel, targetExternalId: a.targetExternalId,
    campaignExternalId: a.campaignExternalId, desired: a.after, source, priority: PRIORITY[source], actionId: a.id, fingerprintAfter,
    revertTo: a.revertAt ? returnState(a, prev) : null, revertAt: a.revertAt ?? null, state: "active", reason: a.revertAt ? "пауза со сроком" : "", createdBy: a.decidedBy ?? a.requestedBy ?? null,
  }).returning();
  return row;
}

/**
 * What a timed pause comes back to: the state before it — or, when it only took over an existing pause (an autopause, a pause of the
 * kill switch), the state that pause would have returned to (otherwise «пауза до утра» over an autopause would «return» to PAUSED).
 */
function returnState(a: AdsAction, superseded: AdsIntendedState[]) {
  const same = JSON.stringify(a.before.status ?? null) === JSON.stringify(a.after.status ?? null) && a.before.budgetDailyCents === a.after.budgetDailyCents;
  const inherited = superseded.find((x) => x.revertTo)?.revertTo;
  return same && inherited ? inherited : a.before;
}

/** Kill switch on → pending returns of the business (null = every business) are cancelled. */
export async function cancelPendingReturns(business: Business | null, reason: string, now = new Date()): Promise<number> {
  const rows = await db().update(I).set({ state: "cancelled", reason, closedAt: now, revertAt: null })
    .where(and(eq(I.state, "active"), isNotNull(I.revertAt), business ? eq(I.business, business) : sql`true`)).returning({ id: I.id });
  return rows.length;
}

/** Actions on the object or its parents after the intent was made (any that may have changed it). */
async function laterActions(it: AdsIntendedState, after: Date): Promise<AdsAction[]> {
  const targets = [it.targetExternalId, it.campaignExternalId].filter((x): x is string => !!x);
  const [obj] = await db().select({ parent: schema.adsObjects.parentExternalId }).from(schema.adsObjects)
    .where(and(eq(schema.adsObjects.platform, it.platform), eq(schema.adsObjects.externalId, it.targetExternalId)));
  if (obj?.parent) targets.push(obj.parent);
  return db().select().from(A).where(and(
    eq(A.platform, it.platform), inArray(A.targetExternalId, [...new Set(targets)]), gt(A.createdAt, after),
    inArray(A.status, ["queued", "sent", "ok", "unknown"]), it.actionId ? ne(A.id, it.actionId) : sql`true`,
  ));
}

export type ReturnOutcome = { intentId: string; result: "returned" | "superseded" | "stopped" | "changed_outside" | "failed" | "unknown" | "skipped"; message: string };

/**
 * Due returns (every 5 minutes, and once at worker start for the overdue ones: the same rules apply, critic P0-1 (3)).
 * Each return is an `ads_actions` row with key `return:<intent>` — a second sweep cannot send it twice.
 */
export async function runDueReturns(now = new Date()): Promise<ReturnOutcome[]> {
  const due = await db().select().from(I).where(and(eq(I.state, "active"), isNotNull(I.revertAt), lte(I.revertAt, now)));
  const out: ReturnOutcome[] = [];
  for (const it of due) out.push(await runReturn(it, now));
  return out;
}

async function close(it: AdsIntendedState, state: AdsIntendedState["state"], reason: string, now: Date) {
  await db().update(I).set({ state, reason, closedAt: state === "asked" ? null : now, revertAt: state === "asked" ? null : it.revertAt }).where(and(eq(I.id, it.id), eq(I.state, "active")));
}

async function runReturn(it: AdsIntendedState, now: Date): Promise<ReturnOutcome> {
  const res = (result: ReturnOutcome["result"], message: string): ReturnOutcome => ({ intentId: it.id, result, message });
  if (!it.revertTo) { await close(it, "done", "нечего возвращать", now); return res("skipped", "нечего возвращать"); }
  // M4: the return of an AUTOPAUSE is the process `ads.protect.revert` (default level 4 «Сам»); below 4 a person decides
  if (it.source === "protect") {
    const { processLevel } = await import("../protect/settings");
    if ((await processLevel("ads.protect.revert")) < 4) { await close(it, "asked", "Возврат после автопаузы решает человек (процесс ниже уровня 4)", now); await notifyAsk(it, now).catch(() => undefined); return res("skipped", "возврат решает человек"); }
  }
  if (await isStopped(it.business)) { await close(it, "cancelled", "Включён аварийный стоп", now); return res("stopped", "стоп включён: возврат отменён"); }
  const [orig] = it.actionId ? await db().select().from(A).where(eq(A.id, it.actionId)) : [];
  const later = await laterActions(it, orig?.createdAt ?? it.createdAt);
  if (later.length) { await close(it, "superseded", "После паузы было другое решение по объекту", now); return res("superseded", "после паузы было другое решение: возврата нет"); }
  const { prepareReturn, executeAction } = await import("./executor");
  const action = await prepareReturn(it, now);
  if (!action) { await close(it, "superseded", "объект не найден", now); return res("skipped", "объект не найден"); }
  const r = await executeAction(action.id, { now, expectFingerprint: it.fingerprintAfter });
  if (r.status === "ok") return res("returned", r.message);
  if (r.status === "cancelled" && r.reason === "stale") {
    await close(it, "asked", "Объект менялся вне панели: решите вручную", now);
    await notifyAsk(it, now).catch(() => undefined);
    return res("changed_outside", r.message);
  }
  if (r.status === "unknown") return res("unknown", r.message);
  if (r.status === "cancelled" && r.reason === "stopped") { await close(it, "cancelled", "Включён аварийный стоп", now); return res("stopped", r.message); }
  await close(it, "asked", `Возврат не удался: ${r.message}`.slice(0, 300), now);
  await notifyAsk(it, now).catch(() => undefined);
  return res("failed", r.message);
}

async function notifyAsk(it: AdsIntendedState, now: Date) {
  const { sendMarketing } = await import("@/lib/marketing/notify/send");
  const T = await import("@/lib/marketing/notify/templates");
  const [o] = await db().select({ name: schema.adsObjects.name }).from(schema.adsObjects).where(and(eq(schema.adsObjects.platform, it.platform), eq(schema.adsObjects.externalId, it.targetExternalId)));
  const r = T.attention(it.business ?? "polar", `«${o?.name ?? it.targetExternalId}»: автоматический возврат не выполнен — объект менялся вне панели или кабинет не ответил. Решите в панели.`);
  await sendMarketing({ ...r, business: it.business, campaignKey: `${it.platform}:${it.targetExternalId}`, dedupeKey: `mkt:ask:${it.id}`, now });
}

/** «Оставить на паузе» (autopause confirmation): the pause becomes the person's, no return. */
export async function keepPaused(intentId: string, userId: string, now = new Date()): Promise<boolean> {
  const rows = await db().update(I).set({ source: "human", priority: PRIORITY.human, revertAt: null, revertTo: null, reason: "оставлено на паузе человеком", createdBy: userId, createdAt: now })
    .where(and(eq(I.id, intentId), or(eq(I.state, "active"), eq(I.state, "asked")))).returning({ id: I.id });
  return rows.length > 0;
}
