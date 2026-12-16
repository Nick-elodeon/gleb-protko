/**
 * Notifications interface (0A.7). Contract for waves 1–2:
 *   notify(tx, { to, kind, entity, title, body, actorId, actions, dedupeKey }) — writes `notifications` in the transaction.
 *   deliver(notificationId)                                                     — delivery hook; wave 1C implements Telegram.
 *
 * Rules fixed here: the author of an action never notifies themselves; the same (user, dedupeKey) is written once.
 */
import { schema } from "../db";
import type { NotificationAction, NotificationKind } from "../db/schema";
import type { Tx } from "../mutate";

export type NotifyInput = {
  /** One or more user ids. */
  to: string | string[];
  kind: NotificationKind;
  entity?: { type: string; id: string } | null;
  title: string;
  body?: string;
  /** Who caused it (user id, or `system`/`automation:<key>`). A recipient equal to the actor is skipped. */
  actorId?: string | null;
  actions?: NotificationAction[];
  /** Unique per recipient: a second notify with the same key is a no-op. */
  dedupeKey?: string | null;
};

/** Delivery hook, called after the transaction commits. Wave 1C: Telegram by notify_mode and quiet hours (./telegram.ts). */
export type Deliver = (notificationId: string) => Promise<void>;
let deliverImpl: Deliver = async (id) => {
  await (await import("./telegram")).deliverTelegram(id).catch(() => undefined);
  // 0058: web push to the phone for the push-eligible kinds (new_message, conversation_assigned, lead…); a no-op for the rest
  await (await import("../push/deliver")).deliverPush(id).catch(() => undefined);
};
export function setDeliver(fn: Deliver) {
  deliverImpl = fn;
}
export function deliver(notificationId: string): Promise<void> {
  return deliverImpl(notificationId);
}

/** Contract name from ROADMAP (wave 1): deliver one notification to Telegram. */
export async function deliverTelegram(notificationId: string) {
  return (await import("./telegram")).deliverTelegram(notificationId);
}

/** After commit: deliver every id returned by notify()/fan-out. Never throws. */
export async function deliverMany(ids: string[]): Promise<void> {
  for (const id of ids) await deliver(id).catch(() => undefined);
}

/** Write notifications for each recipient. Returns the ids created (deduplicated and self-notifications skipped). */
export async function notify(tx: Tx, n: NotifyInput): Promise<string[]> {
  const to = [...new Set(Array.isArray(n.to) ? n.to : [n.to])].filter((u) => u && u !== n.actorId);
  if (!to.length) return [];
  const rows = await tx.insert(schema.notifications).values(to.map((userId) => ({
    userId, kind: n.kind, entityType: n.entity?.type ?? null, entityId: n.entity?.id ?? null, title: n.title, body: n.body ?? "",
    actorId: n.actorId ?? null, actions: n.actions ?? [], dedupeKey: n.dedupeKey ?? null,
  }))).onConflictDoNothing().returning({ id: schema.notifications.id });
  return rows.map((r) => r.id);
}
