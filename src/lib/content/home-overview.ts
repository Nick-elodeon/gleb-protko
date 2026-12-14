/**
 * «Ваша работа», «Ближайшие публикации», «Недавние материалы» of the home composer: SA `buildWorkspaceOverview`
 * (workspace-overview.ts) + DESIGN6 G2 `published { week, prevWeek }`, read from the panel's posts and content plan.
 * Only the person's businesses, narrowed to the one chosen in the header (brands are never mixed in one count).
 */
import { and, asc, desc, eq, gte, inArray, isNull, lt, notInArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import type { Session } from "@/lib/auth";
import { notThreadsFeedRow } from "./d/threads-sql";
import { livePost } from "@/lib/content/live-posts";
import { awaitingApprovalCond, openCardPostIds, shownPostStatus } from "@/lib/content/awaiting-approval";

const item = z.object({
  id: z.string().min(1), business: z.enum(["polar", "homestory"]), format: z.string(), title: z.string().min(1), status: z.string().min(1),
  scheduledAt: z.string().datetime().nullable(), updatedAt: z.string().datetime(), coverUrl: z.string().regex(/^\/api\/files\/[\w./-]+$/u).nullable(),
});
export const contentOverviewSchema = z.object({
  reviewCount: z.number().int().nonnegative(), ideaCount: z.number().int().nonnegative(), scheduledCount: z.number().int().nonnegative(),
  published: z.object({ week: z.number().int().nonnegative(), prevWeek: z.number().int().nonnegative() }),
  upcoming: z.array(item).max(4), recent: z.array(item).max(4),
});
export type ContentOverview = z.infer<typeof contentOverviewSchema>;

/** Statuses SA counts as «на проверке» (REVIEW / pending_review). The count itself uses `awaitingApprovalCond` (a ready post with an open card too). */
export const REVIEW_STATUSES = ["pending_approval"] as const;
const DAY = 86_400_000;

/** Post title as everywhere in the panel (library, queue): the first caption line, else the brief. */
export const postTitle = (p: { caption: string | null; brief: string | null }) => ((p.caption ?? "").trim().split("\n")[0] || (p.brief ?? "").trim()).replace(/\s+/gu, " ").slice(0, 180);

export async function contentOverview(s: Session, only: Business | "all", now = new Date()): Promise<ContentOverview> {
  const biz = (only === "all" ? s.businesses : s.businesses.filter((b) => b === only));
  if (!biz.length) return { reviewCount: 0, ideaCount: 0, scheduledCount: 0, published: { week: 0, prevWeek: 0 }, upcoming: [], recent: [] };
  const P = schema.posts, I = schema.contentIdeas;
  const inBiz = and(inArray(P.business, biz), livePost())!;
  const count = sql<number>`count(*)::int`;
  const weekAgo = new Date(now.getTime() - 7 * DAY), twoWeeksAgo = new Date(now.getTime() - 14 * DAY);
  const [[review], [scheduled], [week], [prevWeek], [ideas], upcomingRows, recentRows] = await Promise.all([
    // «ждёт одобрения»: the one definition of awaiting-approval.ts (pending_approval, or ready with an open approval card)
    db().select({ n: count }).from(P).where(and(inBiz, awaitingApprovalCond())),
    db().select({ n: count }).from(P).where(and(inBiz, eq(P.status, "scheduled"), gte(P.scheduledAt, now))),
    db().select({ n: count }).from(P).where(and(inBiz, eq(P.status, "published"), gte(P.publishedAt, weekAgo), lt(P.publishedAt, now))),
    db().select({ n: count }).from(P).where(and(inBiz, eq(P.status, "published"), gte(P.publishedAt, twoWeeksAgo), lt(P.publishedAt, weekAgo))),
    // Ideas in the plan: not done or dropped; ideas without a business only for a person who sees both (as in the plan list).
    db().select({ n: count }).from(I).where(and(
      or(inArray(I.business, biz), only === "all" && s.businesses.length > 1 ? isNull(I.business) : sql`false`),
      notInArray(I.status, ["done", "dropped"]), eq(I.used, false), notThreadsFeedRow,
    )),
    db().select().from(P).where(and(inBiz, eq(P.status, "scheduled"), gte(P.scheduledAt, now))).orderBy(asc(P.scheduledAt), asc(P.id)).limit(4),
    db().select().from(P).where(inBiz).orderBy(desc(P.updatedAt), asc(P.id)).limit(4),
  ]);
  // A cover the browser may load: a public rendered/uploaded picture (the same rule as the library thumbnails).
  const thumbOf = (p: typeof P.$inferSelect) => p.coverAssetId ?? p.outputAssetIds?.[0] ?? p.sourceAssetIds?.[0] ?? null;
  const ids = [...new Set([...upcomingRows, ...recentRows].map(thumbOf).filter((x): x is string => Boolean(x)))];
  const assets = ids.length ? await db().select({ id: schema.assets.id, key: schema.assets.storageKey, kind: schema.assets.kind, vis: schema.assets.visibility }).from(schema.assets).where(inArray(schema.assets.id, ids)) : [];
  // round 7: the one rule of awaiting-approval.ts — a «ready» post with an open card is «Ждёт одобрения» here too, not «Готов»
  const cards = await openCardPostIds([...upcomingRows, ...recentRows].filter((p) => p.status === "ready").map((p) => p.id));
  const project = (p: typeof P.$inferSelect) => {
    const a = assets.find((x) => x.id === thumbOf(p));
    return {
      id: p.id, business: p.business, format: p.format, title: postTitle(p) || "—", status: shownPostStatus(p.status, cards.has(p.id)),
      scheduledAt: p.scheduledAt ? p.scheduledAt.toISOString() : null, updatedAt: p.updatedAt.toISOString(),
      coverUrl: a && a.kind === "image" && a.vis === "public" && /^[\w./-]+$/u.test(a.key) ? `/api/files/${a.key}` : null,
    };
  };
  return contentOverviewSchema.parse({
    reviewCount: review?.n ?? 0, ideaCount: ideas?.n ?? 0, scheduledCount: scheduled?.n ?? 0,
    published: { week: week?.n ?? 0, prevWeek: prevWeek?.n ?? 0 },
    upcoming: upcomingRows.map(project), recent: recentRows.map(project),
  });
}
