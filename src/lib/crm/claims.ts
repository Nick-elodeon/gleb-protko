import { and, eq } from "drizzle-orm";
import { db, schema } from "../db";

/** One-time claim for an outbound side effect (automation, campaign recipient). Unique on (provider, dedupe_key). */
export async function claim(key: string) {
  const [row] = await db().insert(schema.webhookEvents).values({ provider: "claim", dedupeKey: key, payload: {} }).onConflictDoNothing().returning({ id: schema.webhookEvents.id });
  return Boolean(row);
}
export async function unclaim(key: string) {
  await db().delete(schema.webhookEvents).where(and(eq(schema.webhookEvents.provider, "claim"), eq(schema.webhookEvents.dedupeKey, key)));
}

/**
 * Idempotent "create": the first call with a key runs `fn` and remembers its result; a repeated call (double click, retry after a
 * timeout) with the same key returns the remembered result instead of creating a duplicate. A failed `fn` forgets the key.
 */
export async function once<T extends Record<string, unknown>>(key: string | null | undefined, fn: () => Promise<T>): Promise<T & { duplicate?: boolean }> {
  if (!key) return fn();
  const dedupeKey = `idem:${key}`;
  const [row] = await db().insert(schema.webhookEvents).values({ provider: "idem", dedupeKey, payload: {} }).onConflictDoNothing().returning({ id: schema.webhookEvents.id });
  if (row) {
    try {
      const result = await fn();
      await db().update(schema.webhookEvents).set({ payload: result as Record<string, unknown>, processedAt: new Date() }).where(eq(schema.webhookEvents.id, row.id));
      return result;
    } catch (e) {
      await db().delete(schema.webhookEvents).where(eq(schema.webhookEvents.id, row.id));
      throw e;
    }
  }
  // Another request with the same key: wait briefly for its result.
  for (let i = 0; i < 20; i++) {
    const [r] = await db().select().from(schema.webhookEvents).where(and(eq(schema.webhookEvents.provider, "idem"), eq(schema.webhookEvents.dedupeKey, dedupeKey)));
    if (!r) return fn(); // the first attempt failed and released the key
    if (r.processedAt) return { ...(r.payload as T), duplicate: true };
    await new Promise((res) => setTimeout(res, 150));
  }
  throw new Error("Повторный запрос ещё обрабатывается. Подождите секунду и обновите страницу.");
}
