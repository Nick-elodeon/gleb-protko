import { and, eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business, Task } from "../db/schema";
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
  }).onConflictDoNothing().returning();
  if (!t) return null;
  if (t.contactId) await logActivity(t.contactId, "task", `${t.draft ? "К отправке" : "Задача"}: ${t.title}`, { business: t.business, ref: `task:${t.id}` });
  return t;
}

/** Mark the task with this refKey as done (the situation it was waiting for has resolved). */
export async function completeByRefKey(refKey: string): Promise<boolean> {
  const rows = await db().update(schema.tasks).set({ done: true, doneAt: new Date() })
    .where(and(eq(schema.tasks.refKey, refKey), eq(schema.tasks.done, false))).returning({ id: schema.tasks.id });
  return rows.length > 0;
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
