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
