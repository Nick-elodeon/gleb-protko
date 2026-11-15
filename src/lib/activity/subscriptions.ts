/**
 * Watchers of an entity (contract 0A.7 → implemented by wave 1B).
 *   subscribe(tx, userId, entity, reason) — idempotent; an existing (possibly muted) subscription is kept as is.
 *   subscribersOf(entity)                 — user ids that are subscribed and not muted.
 * 1B.7 additions: setWatch (Следить / Не следить / muted), watchState (list of watchers for the avatars).
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import { db, schema } from "../db";
import type { SubscriptionReason } from "../db/schema";
import type { Tx } from "../mutate";
import type { WatchState } from "./types";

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

/** Same as subscribersOf, inside a transaction (sees rows written earlier in it). */
export async function subscribersOfTx(tx: Tx, entity: EntityKey): Promise<string[]> {
  const s = schema.subscriptions;
  const rows = await tx.select({ userId: s.userId }).from(s)
    .where(and(eq(s.entityType, entity.type), eq(s.entityId, entity.id), eq(s.muted, false)));
  return rows.map((r) => r.userId);
}

/**
 * «Следить» → manual subscription (or un-mute an existing one); «Не следить» → muted = true (kept, so an automatic
 * re-subscribe by a later mention or assignment does not silently turn notifications back on).
 */
export async function setWatch(tx: Tx, userId: string, entity: EntityKey, watch: boolean): Promise<void> {
  const s = schema.subscriptions;
  if (watch) {
    await tx.insert(s).values({ userId, entityType: entity.type, entityId: entity.id, reason: "manual", muted: false })
      .onConflictDoUpdate({ target: [s.userId, s.entityType, s.entityId], set: { muted: false } });
  } else {
    await tx.insert(s).values({ userId, entityType: entity.type, entityId: entity.id, reason: "manual", muted: true })
      .onConflictDoUpdate({ target: [s.userId, s.entityType, s.entityId], set: { muted: true } });
  }
}

/** Watchers (not muted first) with names, and the current user's state. */
export async function watchState(userId: string, entity: EntityKey): Promise<WatchState> {
  const s = schema.subscriptions;
  const rows = await db().select({ userId: s.userId, reason: s.reason, muted: s.muted, name: schema.users.name }).from(s)
    .innerJoin(schema.users, eq(schema.users.id, s.userId))
    .where(and(eq(s.entityType, entity.type), eq(s.entityId, entity.id), eq(schema.users.active, true)))
    .orderBy(asc(s.muted), asc(s.createdAt));
  const me = rows.find((r) => r.userId === userId);
  return {
    watching: Boolean(me && !me.muted),
    muted: Boolean(me?.muted),
    watchers: rows.filter((r) => !r.muted).map((r) => ({ id: r.userId, name: r.name || "Сотрудник", reason: r.reason, muted: r.muted })),
  };
}

/** Subscribe several users at once (author + mentioned). */
export async function subscribeMany(tx: Tx, userIds: string[], entity: EntityKey, reason: SubscriptionReason): Promise<void> {
  const ids = [...new Set(userIds.filter(Boolean))];
  if (!ids.length) return;
  await tx.insert(schema.subscriptions).values(ids.map((userId) => ({ userId, entityType: entity.type, entityId: entity.id, reason }))).onConflictDoNothing();
}

export async function usersByIds(ids: string[]): Promise<Map<string, string>> {
  const uniq = [...new Set(ids.filter((x) => x && /^[0-9a-f-]{36}$/i.test(x)))];
  if (!uniq.length) return new Map();
  const rows = await db().select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(inArray(schema.users.id, uniq));
  return new Map(rows.map((r) => [r.id, r.name || "Сотрудник"]));
}
