import { and, eq, inArray, notInArray, type SQL } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business, Task, TaskStatus } from "../db/schema";
import { mutate, withTx, SYSTEM, type Actor, type Tx } from "../mutate";
import { getSetting } from "../settings";
import { nextSendingTime } from "../time";
import { logActivity } from "./activity";

type Channel = Task["channel"];

/** A due time that never falls outside the sending window (Riga): evening events wait until 09:00 instead of being lost. */
export async function inWindow(from: Date): Promise<Date> {
  return nextSendingTime(from, await getSetting("sendingWindow"));
}

export type AutoTaskInput = {
  /** Idempotency key: the same key never creates a second task. */
  refKey: string;
  title: string;
  dueAt: Date | null;
  business?: Business | null;
  contactId?: string | null;
  dealId?: string | null;
  orderId?: string | null;
  /** Ready-to-send text: makes the task an item of «К отправке». */
  draft?: string | null;
  channel?: Channel;
};

/** Create a task once per refKey. Returns the task, or null when it already exists (also after it was completed). */
export async function createAutoTask(p: AutoTaskInput): Promise<Task | null> {
  const [t] = await db().insert(schema.tasks).values({
    refKey: p.refKey, title: p.title, dueAt: p.dueAt, business: p.business ?? null, contactId: p.contactId ?? null,
    dealId: p.dealId ?? null, orderId: p.orderId ?? null, draft: p.draft ?? null, channel: p.channel ?? null,
    kind: p.draft ? "outbox" : "normal",
  }).onConflictDoNothing().returning();
  if (!t) return null;
  if (t.contactId) await logActivity(t.contactId, "task", `${t.draft ? "К отправке" : "Задача"}: ${t.title}`, { business: t.business, ref: `task:${t.id}` });
  return t;
}

export const CLOSED_STATUSES: TaskStatus[] = ["done", "cancelled"];
export const isClosed = (s: TaskStatus) => CLOSED_STATUSES.includes(s);

/**
 * The only writer of `tasks.status` (and therefore of the derived `done`) and of `done_at`.
 * Writes the audit row and `task.status_changed` in the same transaction.
 * `onlyIfOpen`: atomic claim — returns null when the task is already done/cancelled (a double click has one winner).
 * Returns the task (unchanged when the status is the same), or null when not found / not claimed.
 */
export async function setTaskStatus(tx: Tx, id: string, status: TaskStatus, actor: Actor = SYSTEM, opts: { onlyIfOpen?: boolean } = {}): Promise<Task | null> {
  const t = schema.tasks;
  const [cur] = await tx.select().from(t).where(eq(t.id, id)).for("update");
  if (!cur) return null;
  if (opts.onlyIfOpen && isClosed(cur.status)) return null;
  if (cur.status === status) return cur;
  const closing = isClosed(status);
  const [row] = await tx.update(t).set({
    status,
    // Re-closing (done → cancelled) keeps the original time; reopening clears it.
    doneAt: closing ? (isClosed(cur.status) ? cur.doneAt : new Date()) : null,
    updatedAt: new Date(),
  }).where(and(eq(t.id, id), opts.onlyIfOpen ? notInArray(t.status, CLOSED_STATUSES) : undefined)).returning();
  if (!row) return null;
  await mutate(tx, {
    entityType: "task", entityId: id, action: "status", actor, changes: { status: [cur.status, status] },
    event: { name: "task.status_changed", data: { from: cur.status, to: status }, business: row.business },
  });
  return row;
}

/** Close every open task matching `where` (each through setTaskStatus). Returns the ids closed. */
export async function closeOpenTasks(where: SQL | undefined, actor: Actor = SYSTEM): Promise<string[]> {
  const t = schema.tasks;
  const ids = await db().select({ id: t.id }).from(t).where(and(notInArray(t.status, CLOSED_STATUSES), where));
  if (!ids.length) return [];
  return withTx(async (tx) => {
    const closed: string[] = [];
    for (const { id } of ids) if (await setTaskStatus(tx, id, "done", actor, { onlyIfOpen: true })) closed.push(id);
    return closed;
  });
}

/** Mark the task with this refKey as done (the situation it was waiting for has resolved). */
export async function completeByRefKey(refKey: string, actor: Actor = SYSTEM): Promise<boolean> {
  return (await closeOpenTasks(eq(schema.tasks.refKey, refKey), actor)).length > 0;
}

/** Ids helper for callers that already know which tasks to close. */
export async function closeTasks(ids: string[], actor: Actor = SYSTEM) {
  return ids.length ? closeOpenTasks(inArray(schema.tasks.id, ids), actor) : [];
}

/**
 * Rule «новая заявка»: a call-back task N minutes (working time) after the first message of a new dialog.
 * Called by ingestInbound; the rule can be switched off or retimed in Settings (settings.rules.new_lead).
 */
export async function newLeadTask(p: { conversationId: string; contactId: string; contactName: string; business: Business; at: Date }) {
  const cfg = (await getSetting("rules")).new_lead;
  if (!cfg.enabled) return null;
  return createAutoTask({
    refKey: `rule:new_lead:${p.conversationId}`, title: `${cfg.text}: ${p.contactName}`.slice(0, 300),
    dueAt: await inWindow(new Date(p.at.getTime() + cfg.offsetMin * 60_000)), business: p.business, contactId: p.contactId,
  });
}
