/**
 * Round 7: Threads texts that wait for approval in «Лента Threads» (a written text, not approved, not sent, not removed, its day not
 * past). «Ждут вас → Посты» names them in one line «Threads: 7 ждут одобрения в Ленте Threads →» — they are approved there, not here.
 */
import { and, gte, inArray, notInArray, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";

export async function threadsAwaitingCount(businesses: readonly Business[], now = new Date()): Promise<number> {
  if (!businesses.length) return 0;
  const C = schema.contentIdeas;
  const dayStart = new Date(now.getTime() - 12 * 3_600_000);
  const [r] = await db().select({ n: sql<number>`count(*)::int` }).from(C).where(and(
    inArray(C.business, [...businesses]), notInArray(C.status, ["dropped", "done"]), gte(C.plannedAt, dayStart),
    sql`${C.details}->'threads' is not null`,
    sql`coalesce(${C.details}->'threads'->>'status', 'draft') <> 'approved'`,
    sql`coalesce(${C.details}->'threads'->>'text', '') <> ''`,
    sql`${C.details}->'threads'->'publish' is null`,
  ));
  return r?.n ?? 0;
}
