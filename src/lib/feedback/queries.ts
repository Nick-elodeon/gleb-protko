/** Reads for «Маркетинг → Отзывы»: the list with filters, period statistics and the card. Server-only. */
import { and, desc, eq, gte, inArray, lt, sql, type SQL } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { FeedbackRow, FeedbackStatus } from "../db/schema/feedback";
import { FEEDBACK_STATUSES } from "../db/schema/feedback";
import type { Session } from "../auth";
import { entityRef } from "../entities";
import { parseRigaLocal } from "../time";
import { isLow, LOW_RATING_MAX } from "./types";

const F = schema.feedback;

export type Filters = {
  business: Business | "";
  /** "low" = ≤3, "high" = 4–5, "1".."5" = exact */
  rating: "" | "low" | "high" | "1" | "2" | "3" | "4" | "5";
  status: FeedbackStatus | "";
  /** "7" | "30" | "90" | "all" | "custom" */
  period: "7" | "30" | "90" | "all" | "custom";
  from: string;
  to: string;
};

export const DEFAULT_FILTERS: Filters = { business: "", rating: "", status: "", period: "30", from: "", to: "" };

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Filters from a page's search params; anything unknown falls back to the default. */
export function parseFilters(sp: Record<string, string | string[] | undefined>): Filters {
  const one = (k: string) => (Array.isArray(sp[k]) ? sp[k]![0] : (sp[k] as string | undefined)) ?? "";
  const b = one("business");
  const r = one("rating");
  const st = one("status");
  const p = one("period");
  const from = DATE.test(one("from")) ? one("from") : "";
  const to = DATE.test(one("to")) ? one("to") : "";
  return {
    business: b === "polar" || b === "homestory" ? b : "",
    rating: (["low", "high", "1", "2", "3", "4", "5"] as const).find((x) => x === r) ?? "",
    status: (FEEDBACK_STATUSES as readonly string[]).includes(st) ? (st as FeedbackStatus) : "",
    period: from || to ? "custom" : (["7", "30", "90", "all"] as const).find((x) => x === p) ?? "30",
    from, to,
  };
}

function periodRange(f: Filters, now: Date): { from: Date | null; to: Date | null } {
  if (f.period === "all") return { from: null, to: null };
  if (f.period === "custom") {
    return { from: f.from ? parseRigaLocal(f.from) : null, to: f.to ? new Date(parseRigaLocal(f.to).getTime() + 86_400_000) : null };
  }
  return { from: new Date(now.getTime() - Number(f.period) * 86_400_000), to: null };
}

function scope(s: Session, f: Filters): SQL[] {
  const biz = f.business && s.businesses.includes(f.business) ? [f.business] : s.businesses;
  return [inArray(F.business, biz)];
}

function periodWhere(f: Filters, now: Date): SQL[] {
  const { from, to } = periodRange(f, now);
  return [...(from ? [gte(F.createdAt, from)] : []), ...(to ? [lt(F.createdAt, to)] : [])];
}

function ratingWhere(r: Filters["rating"]): SQL[] {
  if (!r) return [];
  if (r === "low") return [sql`${F.rating} <= ${LOW_RATING_MAX}`];
  if (r === "high") return [sql`${F.rating} > ${LOW_RATING_MAX}`];
  return [eq(F.rating, Number(r))];
}

export type FeedbackListItem = FeedbackRow & { contactName: string };

export async function listFeedback(s: Session, f: Filters, now = new Date(), limit = 200): Promise<FeedbackListItem[]> {
  const rows = await db().select({ f: F, contactName: schema.contacts.name }).from(F)
    .leftJoin(schema.contacts, eq(schema.contacts.id, F.contactId))
    .where(and(...scope(s, f), ...periodWhere(f, now), ...ratingWhere(f.rating), f.status ? eq(F.status, f.status) : undefined))
    .orderBy(desc(F.createdAt)).limit(limit);
  return rows.map((r) => ({ ...r.f, contactName: r.contactName ?? "" }));
}

export type FeedbackStats = { count: number; avg: number | null; lowCount: number; lowShare: number | null; byRating: number[]; open: number };

/** Average rating and the share of bad ones (≤3) over the business and period of the filters (rating/status filters do not apply). */
export async function feedbackStats(s: Session, f: Filters, now = new Date()): Promise<FeedbackStats> {
  const rows = await db().select({ rating: F.rating, n: sql<number>`count(*)::int`, open: sql<number>`count(*) filter (where ${F.status} <> 'closed')::int` })
    .from(F).where(and(...scope(s, f), ...periodWhere(f, now))).groupBy(F.rating);
  const byRating = [0, 0, 0, 0, 0];
  let open = 0;
  for (const r of rows) { byRating[r.rating - 1] = r.n; open += r.open; }
  const count = byRating.reduce((a, b) => a + b, 0);
  const lowCount = byRating.slice(0, LOW_RATING_MAX).reduce((a, b) => a + b, 0);
  const sum = byRating.reduce((a, n, i) => a + n * (i + 1), 0);
  return { count, avg: count ? Math.round((sum / count) * 10) / 10 : null, lowCount, lowShare: count ? Math.round((lowCount / count) * 100) : null, byRating, open };
}

export type FeedbackCard = {
  row: FeedbackRow;
  contact: { id: string; name: string } | null;
  ref: { label: string; title: string; href: string } | null;
  task: { id: string; href: string; title: string; status: string } | null;
  idea: { id: string; href: string; title: string } | null;
  post: { id: string; href: string; status: string } | null;
  handledByName: string | null;
  low: boolean;
};

export async function loadCard(s: Session, id: string): Promise<FeedbackCard | null> {
  const [row] = await db().select().from(F).where(eq(F.id, id));
  if (!row || !s.businesses.includes(row.business)) return null;
  const [contact] = row.contactId ? await db().select({ id: schema.contacts.id, name: schema.contacts.name }).from(schema.contacts).where(eq(schema.contacts.id, row.contactId)) : [];
  const ref = row.refType && row.refId ? await entityRef(row.refType, row.refId).catch(() => null) : null;
  const [task] = row.taskId ? await db().select({ id: schema.tasks.id, number: schema.tasks.number, title: schema.tasks.title, status: schema.tasks.status }).from(schema.tasks).where(eq(schema.tasks.id, row.taskId)) : [];
  const [idea] = row.labItemId ? await db().select({ id: schema.labItems.id, title: schema.labItems.title }).from(schema.labItems).where(eq(schema.labItems.id, row.labItemId)) : [];
  const [post] = row.postId ? await db().select({ id: schema.posts.id, status: schema.posts.status }).from(schema.posts).where(eq(schema.posts.id, row.postId)) : [];
  const [by] = row.handledBy ? await db().select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, row.handledBy)) : [];
  return {
    row, contact: contact ?? null,
    ref: ref ? { label: ref.label, title: ref.title, href: ref.href } : null,
    task: task ? { id: task.id, href: `/tasks/${task.number}`, title: task.title, status: task.status } : null,
    idea: idea ? { id: idea.id, href: `/lab/${idea.id}`, title: idea.title } : null,
    post: post ? { id: post.id, href: `/content/posts/${post.id}`, status: post.status } : null,
    handledByName: by?.name ?? null, low: isLow(row.rating),
  };
}
