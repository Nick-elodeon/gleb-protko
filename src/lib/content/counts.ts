/**
 * ONE definition of «сколько постов» for the whole Content section (audit 21.12: «План», «Список», «Календарь», «Библиотека», «Очередь»
 * showed different numbers for the same thing, because each view counted by itself).
 *
 * How the views counted BEFORE (kept here so nobody re-invents it):
 *  - Библиотека (d/library.ts statusCounts): every non-deleted post of the business, archived ones hidden except those waiting for approval;
 *    chips by the SHOWN status (post status corrected by deliveries: published_partial, uncertain, …); «Все» = sum of the chips.
 *  - Очередь (publish/queue-view.ts buildQueue): only posts that classify() puts in a delivery group (draft/rejected are not there),
 *    max 300 rows, non-active posts only of the last 30 days; the group is DELIVERY-based («Запланировано» = approved + scheduled + queued
 *    deliveries; a late one moves to «Требует внимания»); «Все · N» = rows in groups, not posts.
 *  - Календарь (d/calendar-read.ts): posts of the visible week/month by their planned date; ideas of the plan are NOT in the grid (round 8),
 *    so «Предложения ИИ» were in the plan block but missing in the calendar without a word.
 *  - План (plan-screen / d/plan-proposals.ts): counted ideas (status `new` of an open run) next to posts, under the word «записей»/«идей».
 *  - lib/posts.ts STATUS_LABEL: ten post statuses; «Одобрен» and «Запланирован» are two words, the Queue says «Запланировано» for both,
 *    and «Готов» + an open approval card is «Ждёт одобрения» (awaiting-approval.ts).
 *
 * NOW: a «пост» = a real `posts` row, not soft-deleted, not archived (an archived post that waits for approval still counts: it is a to-do).
 * An AI proposal / idea is NOT a post: it is counted separately (`proposals`) and always labelled «Идеи (не посты)».
 * Buckets (existing status names): scheduled = approved + scheduled, waitingApproval = pending_approval + ready with an open card,
 * preparing = generating, ready = ready without a card, plus draft / publishing / published / failed / rejected as stored.
 */
import { and, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { awaitingApprovalCond, openCardOfPost } from "@/lib/content/awaiting-approval";
import { livePost } from "@/lib/content/live-posts";
import { isPlanIdea } from "@/lib/content/plan-ideas";

export type PostBucket = "draft" | "preparing" | "ready" | "waitingApproval" | "scheduled" | "publishing" | "published" | "failed" | "rejected";
export const POST_BUCKETS: readonly PostBucket[] = ["draft", "preparing", "ready", "waitingApproval", "scheduled", "publishing", "published", "failed", "rejected"];
export type ContentCounts = { total: number; byStatus: Record<PostBucket, number>; proposals: number };

/** Pure: the bucket of one post. `cardOpen` = its approval card is open (awaiting-approval.ts). */
export function bucketOf(status: string, cardOpen: boolean): PostBucket {
  switch (status) {
    case "pending_approval": return "waitingApproval";
    case "ready": return cardOpen ? "waitingApproval" : "ready";
    case "approved": case "scheduled": return "scheduled";
    case "generating": return "preparing";
    case "publishing": case "published": case "failed": case "rejected": case "draft": return status;
    default: return "draft";
  }
}

export const emptyCounts = (): ContentCounts => ({ total: 0, byStatus: Object.fromEntries(POST_BUCKETS.map((b) => [b, 0])) as Record<PostBucket, number>, proposals: 0 });

/** Pure: counts from rows of (status, open card, how many). The ONLY place that turns rows into numbers. */
export function tallyPosts(rows: readonly { status: string; cardOpen: boolean; n: number }[], proposals = 0): ContentCounts {
  const out = emptyCounts();
  for (const r of rows) { out.byStatus[bucketOf(r.status, r.cardOpen)] += r.n; out.total += r.n; }
  out.proposals = proposals;
  return out;
}

/** Pure: proposals among idea rows (an idea of an OPEN plan run with status `new`). */
export const countProposals = (ideas: readonly { status: string; planRunId?: string | null; source: string; details: unknown }[], openRuns: ReadonlySet<string>): number =>
  ideas.filter((i) => i.status === "new" && !!i.planRunId && openRuns.has(i.planRunId) && isPlanIdea(i)).length;

export type CountsPeriod = { from?: Date; to?: Date };

/** The numbers every Content view shows (headline line, tab badges). `period` filters posts by creation day, `[from, to)`. */
export async function contentCounts(business: Business | readonly Business[], period?: CountsPeriod): Promise<ContentCounts> {
  const biz = (Array.isArray(business) ? business : [business]) as Business[];
  if (!biz.length) return emptyCounts();
  const P = schema.posts, I = schema.contentIdeas, R = schema.planRuns;
  const cond = [inArray(P.business, biz), livePost(), or(isNull(P.archivedAt), awaitingApprovalCond())!];
  if (period?.from) cond.push(gte(P.createdAt, period.from));
  if (period?.to) cond.push(lt(P.createdAt, period.to));
  const card = openCardOfPost();
  const grouped = await db().select({ status: P.status, n: sql<number>`count(*)::int`, carded: sql<number>`(count(*) filter (where ${card}))::int` }).from(P).where(and(...cond)).groupBy(P.status);
  // a card is only meaningful for `ready` (bucketOf); split those rows into with / without an open card
  const rows: { status: string; cardOpen: boolean; n: number }[] = grouped.flatMap((g): { status: string; cardOpen: boolean; n: number }[] => g.status === "ready" ? [{ status: g.status, cardOpen: true, n: g.carded }, { status: g.status, cardOpen: false, n: g.n - g.carded }] : [{ status: g.status, cardOpen: false, n: g.n }]);
  const ideas = await db().select({ status: I.status, planRunId: I.planRunId, source: I.source, details: I.details }).from(I).innerJoin(R, eq(R.id, I.planRunId)).where(and(eq(I.status, "new"), eq(R.status, "done"), inArray(I.business, biz)));
  return tallyPosts(rows, countProposals(ideas, new Set(ideas.map((i) => i.planRunId!))));
}
