/**
 * Posts ↔ approvals (wave 2B): «на согласовании» is an approval `post.publish`; the Telegram buttons and the post editor keep
 * working and close it from the side. `syncPostApprovals()` backfills posts that became `ready` by any path.
 */
import { reelNeedsMontage } from "@/lib/content/reel-state";
import { and, eq, inArray, notExists, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { withTx } from "@/lib/mutate";
import { describePost } from "./describe";
import { requestApproval } from "./service";
import { livePost } from "@/lib/content/live-posts";

const A = schema.approvals;
const OPEN_POST = ["ready", "pending_approval"] as const;

/** Ask for the approval of a post (idempotent: one live approval per post). Never throws into the caller's flow. */
export async function ensurePostApproval(postId: string): Promise<string | null> {
  try {
    const d = await describePost(postId);
    if (!d) return null;
    const [p] = await db().select().from(schema.posts).where(eq(schema.posts.id, postId));
    // a Reels that is only the trimmed source footage never gets a card (reel-state.ts): the montage export makes it ready first
    if (p && reelNeedsMontage(p)) return null;
    // The planned time of the post goes into the card (the approver decides «в это время»); without one — the next free slot.
    const planned = p?.scheduledAt && p.scheduledAt.getTime() > Date.now() + 60_000 ? p.scheduledAt.toISOString() : "slot";
    const channels = p ? await (await import("@/lib/content/publish/deliveries")).defaultChannels(p) : ["instagram"];
    // The owner decides everything himself: his own posts are not «his request» (can() would forbid him to approve them).
    let author: string | null = p?.createdBy ?? null;
    if (author) {
      const [u] = await db().select({ role: schema.users.role }).from(schema.users).where(eq(schema.users.id, author));
      if (!u || u.role === "owner") author = null;
    }
    const r = await withTx((tx) => requestApproval(tx, {
      kind: "post.publish", entity: { type: "post", id: postId }, title: d.title, summary: d.summary, payload: { when: planned, channels }, preview: d.preview, checks: d.checks,
      risk: d.risk, requestedBy: author, business: d.business, reversible: d.reversible, entityVersion: d.entityVersion, notify: false,
    }));
    return r.id;
  } catch (e) {
    console.error("[approvals] ensurePostApproval", e);
    return null;
  }
}

/** The post was approved/rejected by another path (Telegram button, editor): close its approval. */
export async function closePostApproval(postId: string, decision: "approved" | "rejected", by: { name: string; via: "web" | "telegram" }): Promise<void> {
  try {
    await db().update(A).set({
      status: decision, decidedVia: by.via, decidedAt: new Date(), executedAt: new Date(), comment: `Решено кнопкой поста: ${by.name}`,
      ...(decision === "rejected" ? { rejectReason: "Отклонено кнопкой поста" } : {}),
    }).where(and(eq(A.kind, "post.publish"), eq(A.entityType, "post"), eq(A.entityId, postId), eq(A.status, "pending")));
  } catch (e) {
    console.error("[approvals] closePostApproval", e);
  }
}

/** Backfill and tidy: every ready/pending_approval post has one live approval; approvals of posts that moved on are closed. */
export async function syncPostApprovals(): Promise<{ created: number; closed: number }> {
  const missing = await db().select({ id: schema.posts.id }).from(schema.posts).where(and(
    inArray(schema.posts.status, [...OPEN_POST]), livePost(),
    notExists(db().select({ x: sql`1` }).from(A).where(and(eq(A.kind, "post.publish"), eq(A.entityType, "post"), eq(A.entityId, sql`${schema.posts.id}::text`), eq(A.status, "pending")))),
  )).limit(100);
  let created = 0;
  for (const m of missing) if (await ensurePostApproval(m.id)) created++;
  const gone = await db().select({ id: A.id }).from(A).leftJoin(schema.posts, sql`${schema.posts.id}::text = ${A.entityId}`)
    .where(and(eq(A.kind, "post.publish"), eq(A.status, "pending"), sql`(${schema.posts.id} is null or ${schema.posts.status} not in ('ready','pending_approval'))`));
  if (gone.length) {
    await db().update(A).set({ status: "superseded", closedReason: "Пост уже обработан вне очереди", decidedAt: new Date(), decidedVia: "system" })
      .where(inArray(A.id, gone.map((g) => g.id)));
  }
  return { created, closed: gone.length };
}

/** Posts waiting for approval that have no approval row yet (the badge counts them before the first sync). */
export async function countUnsyncedPosts(businesses: ("polar" | "homestory")[]): Promise<number> {
  if (!businesses.length) return 0;
  const [r] = await db().select({ n: sql<number>`count(*)::int` }).from(schema.posts).where(and(
    inArray(schema.posts.status, [...OPEN_POST]), inArray(schema.posts.business, businesses), livePost(),
    notExists(db().select({ x: sql`1` }).from(A).where(and(eq(A.kind, "post.publish"), eq(A.entityType, "post"), eq(A.entityId, sql`${schema.posts.id}::text`), eq(A.status, "pending")))),
  ));
  return r?.n ?? 0;
}
