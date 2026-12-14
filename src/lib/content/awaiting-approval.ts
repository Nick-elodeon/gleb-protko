/**
 * ONE definition of «пост ждёт одобрения» (round 2, 13.12: the Library filter said 0, the calendar 0, the Queue 3, the header 8).
 *
 *   a post waits for approval  ⇔  it is not deleted AND (status = pending_approval OR (status = ready AND its approval card is open))
 *
 * «Its approval card is open» = an `approvals` row kind `post.publish` on that post with status `pending` (lib/approvals/posts.ts keeps
 * one per post). A `ready` post without a card is not waiting for anyone: a Reels that still needs montage, a post whose card was
 * closed by another path. Every screen counts with these helpers: Library chips and filter, calendar summary and chips, Queue
 * «Ждёт одобрения», the Marketing/Content badge, «Ваша работа» on the home, «Ждут меня» posts group. The business filter is always applied.
 */
import { and, eq, exists, inArray, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { livePost } from "@/lib/content/live-posts";

/** The statuses a waiting post can have; `ready` only together with an open card. */
export const AWAITING_STATUSES = ["pending_approval", "ready"] as const;

/** Pure: does this post wait for approval, given whether its approval card is open. */
export function awaitsApproval(p: { status: string; deletedAt?: Date | null }, cardOpen: boolean): boolean {
  if (p.deletedAt) return false;
  return p.status === "pending_approval" || (p.status === "ready" && cardOpen);
}

/**
 * Round 7: the status a person sees for a post — a «ready» post whose approval card is open IS «Ждёт одобрения» (`pending_approval`) on
 * every screen: the Library, «Посты», /decisions and «Сегодня → Последние посты» (it said «Готов» there while the rest said «Ждёт одобрения»).
 */
export const shownPostStatus = (status: string, cardOpen: boolean): string => (status === "ready" && cardOpen ? "pending_approval" : status);

/** `where` part: the open approval card of the post row in the query. */
export const openCardOfPost = (): SQL => {
  const A = schema.approvals;
  return exists(db().select({ x: sql`1` }).from(A).where(and(eq(A.kind, "post.publish"), eq(A.entityType, "post"), eq(A.entityId, sql`${schema.posts.id}::text`), eq(A.status, "pending"))));
};

/** `where` part of `posts`: the post waits for approval (not deleted). */
export const awaitingApprovalCond = (): SQL => and(livePost(), or(eq(schema.posts.status, "pending_approval"), and(eq(schema.posts.status, "ready"), openCardOfPost())))!;

/** How many posts of these businesses wait for approval (archived ones too: archiving does not close a card). */
export async function countAwaitingApproval(businesses: readonly Business[]): Promise<number> {
  if (!businesses.length) return 0;
  const [r] = await db().select({ n: sql<number>`count(*)::int` }).from(schema.posts).where(and(inArray(schema.posts.business, [...businesses]), awaitingApprovalCond()));
  return r?.n ?? 0;
}

/** Of these posts, the ones whose approval card is open (one query; empty input → empty set). */
export async function openCardPostIds(postIds: readonly string[]): Promise<Set<string>> {
  const ids = [...new Set(postIds)];
  if (!ids.length) return new Set();
  const A = schema.approvals;
  const out = new Set<string>();
  for (let i = 0; i < ids.length; i += 2000) {
    const rows = await db().selectDistinct({ id: A.entityId }).from(A).where(and(eq(A.kind, "post.publish"), eq(A.entityType, "post"), eq(A.status, "pending"), inArray(A.entityId, ids.slice(i, i + 2000))));
    for (const r of rows) if (r.id) out.add(r.id);
  }
  return out;
}
