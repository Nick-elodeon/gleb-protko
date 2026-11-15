/**
 * Watchers of an entity (contract 0A.7 → implemented by wave 1B).
 *   subscribe(tx, userId, entity, reason) — idempotent; an existing (possibly muted) subscription is kept as is.
 *   subscribersOf(entity)                 — user ids that are subscribed and not muted.
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { SubscriptionReason } from "../db/schema";
import type { Tx } from "../mutate";

export type EntityKey = { type: string; id: string };

export async function subscribe(tx: Tx, userId: string, entity: EntityKey, reason: SubscriptionReason): Promise<void> {
  await tx.insert(schema.subscriptions).values({ userId, entityType: entity.type, entityId: entity.id, reason }).onConflictDoNothing();
}

export async function subscribersOf(entity: EntityKey): Promise<string[]> {
  const s = schema.subscriptions;
  const rows = await db().select({ userId: s.userId }).from(s)
    .where(and(eq(s.entityType, entity.type), eq(s.entityId, entity.id), eq(s.muted, false)));
  return rows.map((r) => r.userId);
}
