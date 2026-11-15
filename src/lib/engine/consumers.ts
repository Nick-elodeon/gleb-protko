/**
 * Event consumers that are not autopilot processes (SPEC §5, column «N»): owner notifications about failures and out-of-range
 * checklist values. Notification fan-out runs on the dispatcher (after the producer committed), Telegram delivery right after.
 * Every consumer is idempotent: `notifications (user_id, dedupe_key)` is unique, so a retried event never notifies twice.
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "../db";
import { withTx } from "../mutate";
import { notify, deliverMany, type NotifyInput } from "../notify";
import { alertFailure } from "../tgpult/alerts";
import type { EventRow } from "./registry";

export type Consumer = { key: string; on: string[]; run: (ev: EventRow) => Promise<void> };

const g = globalThis as unknown as { __gpEngineConsumers?: Map<string, Consumer> };
const registry = () => (g.__gpEngineConsumers ??= new Map());

export function defineConsumer(c: Consumer): Consumer {
  registry().set(c.key, c);
  return c;
}
export const consumersFor = (name: string) => [...registry().values()].filter((c) => c.on.includes(name));

/** Active owners (role owner). */
export async function ownerIds(): Promise<string[]> {
  const rows = await db().select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.role, "owner"), eq(schema.users.active, true)));
  return rows.map((r) => r.id);
}

/** Write notifications in one transaction, deliver after commit. */
export async function notifyNow(n: NotifyInput): Promise<string[]> {
  const ids = await withTx((tx) => notify(tx, n));
  await deliverMany(ids);
  return ids;
}

const hourKey = (d: Date) => d.toISOString().slice(0, 13);

defineConsumer({
  key: "notify.run_failed",
  on: ["automation.run_failed", "event.dispatch_failed"],
  run: async (ev) => {
    const p = ev.payload as { ruleKey?: string; name?: string; error?: string };
    const what = p.ruleKey ? `процесс ${p.ruleKey}` : `событие ${p.name}`;
    // Not more than one Telegram message per rule (or event name) per hour: aggregated by the dedupe key.
    await alertFailure({
      title: `Сбой автоматики: ${what}`, body: (p.error ?? "").slice(0, 300),
      entity: ev.entityType && ev.entityId ? { type: ev.entityType, id: ev.entityId } : null,
      dedupeKey: `run_failed:${p.ruleKey ?? p.name}:${hourKey(ev.occurredAt)}`,
    });
  },
});

defineConsumer({
  key: "notify.checklist_out_of_range",
  on: ["checklist.out_of_range"],
  run: async (ev) => {
    const p = ev.payload as { metricKey: string; value: number };
    if (!ev.entityId) return;
    const [t] = await db().select({ title: schema.tasks.title, number: schema.tasks.number }).from(schema.tasks).where(eq(schema.tasks.id, ev.entityId));
    await notifyNow({
      to: await ownerIds(), kind: "watcher_update", entity: { type: "task", id: ev.entityId },
      title: `Значение вне нормы: ${p.value}`, body: t ? `T-${t.number} ${t.title}` : p.metricKey, actorId: ev.actorId ?? "system",
      actions: [{ key: "open", label: "Открыть" }], dedupeKey: `out_of_range:${ev.id}`,
    });
  },
});
