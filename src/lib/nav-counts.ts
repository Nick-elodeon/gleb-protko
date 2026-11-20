import { and, eq, inArray, lt, sql, gt, or, isNotNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { outboxCount } from "@/lib/outbox-count";
import { getSession, type Session } from "@/lib/auth";
import { decisionsCount } from "@/lib/decisions/feed";
import { loadFeatureFlags } from "@/lib/auth/flags";
import type { Counts } from "@/components/nav-config";

type Biz = ("polar" | "homestory")[];

/**
 * Бейджи навигации. Одна функция для layout и /more.
 * `decisions` — личный счётчик «Ждут меня» (1C): нужна сессия; без неё (скрипты, тесты) берётся из cookies, иначе не считается.
 */
export async function navCounts(biz: Biz, session?: Session | null): Promise<Counts> {
  const n = sql<number>`count(*)::int`;
  const taskScope = sql`(${schema.tasks.business} is null or ${schema.tasks.business} in ${biz})`;
  const s = session !== undefined ? session : await getSession().catch(() => null);
  const business = biz.length === 1 ? biz[0] : undefined;
  const v2 = (await loadFeatureFlags().catch(() => ({} as Record<string, unknown>)))["ui.owner_v2"] === true;
  const [[inbox], [tasks], [overdue], [approvals], [orders], outbox, decisions] = await Promise.all([
    db().select({ n }).from(schema.conversations).where(and(inArray(schema.conversations.business, biz), or(gt(schema.conversations.unread, 0), isNotNull(schema.conversations.slaDueAt)), eq(schema.conversations.status, "open"))),
    db().select({ n }).from(schema.tasks).where(and(eq(schema.tasks.done, false), taskScope)),
    db().select({ n }).from(schema.tasks).where(and(eq(schema.tasks.done, false), lt(schema.tasks.dueAt, new Date()), taskScope)),
    db().select({ n }).from(schema.posts).where(and(inArray(schema.posts.status, ["pending_approval", "ready"]), inArray(schema.posts.business, biz))),
    biz.includes("homestory") ? db().select({ n }).from(schema.orders).where(eq(schema.orders.stage, "new")) : Promise.resolve([{ n: 0 }]),
    outboxCount(biz),
    s ? decisionsCount(s, { business, hideUnmet: v2 }).catch(() => undefined) : Promise.resolve(undefined),
  ]);
  return { inbox: inbox.n, tasks: tasks.n, overdue: overdue.n, approvals: approvals.n, orders: orders.n, outbox, ...(decisions !== undefined ? { decisions } : {}) };
}
