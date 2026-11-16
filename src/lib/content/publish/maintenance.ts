/** What the worker does every minute for publishing: stuck deliveries, due jobs, reminders for manual packages, accounts. */
import { and, eq, isNull, lte, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { withTx } from "@/lib/mutate";
import { notify, deliverMany } from "@/lib/notify";
import { enqueueDue, recoverStuckDeliveries, deliveryLabel } from "./deliveries";
import { maintainConnections } from "./connections";
import { isManualChannel } from "./types";

const D = schema.publicationDeliveries;

/** Manual packages whose time came: one reminder per delivery (dedupe key), to owners and the author, Telegram by their mode. */
export async function remindManual(now = new Date()): Promise<number> {
  const due = await db().select().from(D).where(and(eq(D.status, "queued"), sql`${D.channel} like 'manual%'`, or(isNull(D.scheduledAt), lte(D.scheduledAt, now))));
  let n = 0;
  for (const d of due) {
    if (!isManualChannel(d.channel)) continue;
    const [post] = await db().select().from(schema.posts).where(eq(schema.posts.id, d.postId));
    if (!post || !["approved", "scheduled", "publishing", "published", "failed"].includes(post.status)) continue;
    const owners = (await db().select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.role, "owner"), eq(schema.users.active, true)))).map((r) => r.id);
    const to = [...new Set([...owners, ...(post.createdBy ? [post.createdBy] : [])])];
    const ids = await withTx((tx) => notify(tx, {
      to, kind: "watcher_update", entity: { type: "publication_delivery", id: d.id }, actorId: null,
      title: `Опубликуйте вручную: ${deliveryLabel(d)}`, body: "Файлы и подпись готовы: откройте пост, скачайте пакет и отметьте, когда опубликуете.",
      actions: [{ key: "open", label: "Открыть" }], dedupeKey: `delivery:${d.id}:manual_due`,
    }));
    if (ids.length) { n++; await deliverMany(ids); }
  }
  return n;
}

export async function publishMaintenance(now = new Date()) {
  const stuck = await recoverStuckDeliveries(now);
  const enqueued = await enqueueDue(now);
  const reminded = await remindManual(now);
  const accounts = await maintainConnections(now);
  return { ...stuck, enqueued, reminded, ...accounts };
}
