/**
 * «Решения» v1 (1C.2, SPEC §3.2): one queue of what waits for the user.
 *
 *   decisionsFeed(session, tab, filters) — items of a tab; filters: { kind?, business? }
 *   decisionsCount(session)              — the menu badge: size of «Ждут меня»
 *
 * Sources (wave 1): «Отправить вручную» = open tasks kind='outbox' (assignee = me, or nobody for owner/manager);
 * «Проверить задачу» = tasks review_state='requested' created by me; «Упоминания и назначения» = my unresolved
 * notifications kind mentioned/assigned. «Все» adds the rest of my unresolved notifications (FYI); «Решено» = 30 days.
 * Wave 2B extends the union with approvals and failures.
 */
import { and, desc, eq, gt, inArray, isNotNull, isNull, notInArray, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Session } from "@/lib/auth";
import type { Business, NotificationAction, NotificationKind } from "@/lib/db/schema";
import { scopeQuery } from "@/lib/auth/can";
import { notificationHref } from "@/lib/notify/telegram";

export type DecisionTab = "mine" | "mentions" | "all" | "resolved";
export type DecisionKind = "outbox" | "review" | "mention" | "assignment" | "approval" | "failure" | "info";

/** Contract fields (id, kind, title, at, href, entity) + optional display data for the page and Telegram. */
export type DecisionItem = {
  id: string;
  kind: "outbox" | "review" | "mention" | "assignment" | "approval" | "failure" | "info";
  title: string;
  at: Date;
  href: string;
  entity?: { type: string; id: string };
  body?: string;
  business?: Business | null;
  actorName?: string | null;
  notificationId?: string;
  actions?: NotificationAction[];
  dueAt?: Date | null;
  overdue?: boolean;
  resolvedAt?: Date | null;
  /** «К отправке»: everything OutboxCard needs. */
  outbox?: { draft: string; channel: string | null; contactId: string | null; name: string | null; phone: string | null; email: string | null };
};

export type DecisionFilters = { kind?: string; business?: string };

const MENTION_KINDS: NotificationKind[] = ["mentioned", "assigned"];
/** Covered by a task-derived item (review) — not shown twice. */
const HIDDEN_KINDS: NotificationKind[] = ["review_requested"];

const bizOf = (f: DecisionFilters): Business[] | null =>
  f.business === "polar" || f.business === "homestory" ? [f.business] : null;

function taskScope(s: Session, biz: Business[] | null): SQL | undefined {
  const t = schema.tasks;
  const allowed = biz ? biz.filter((b) => s.businesses.includes(b)) : s.businesses;
  return and(scopeQuery(s, "task"), allowed.length ? or(isNull(t.business), inArray(t.business, allowed)) : isNull(t.business));
}

async function outboxItems(s: Session, f: DecisionFilters, resolved = false): Promise<DecisionItem[]> {
  const t = schema.tasks, c = schema.contacts;
  const mine = s.role === "owner" || s.role === "manager" ? or(eq(t.assigneeId, s.userId), isNull(t.assigneeId)) : eq(t.assigneeId, s.userId);
  if (s.role === "viewer") return [];
  const rows = await db().select({ t, name: c.name, phone: c.phone, email: c.email }).from(t).leftJoin(c, eq(c.id, t.contactId))
    .where(and(eq(t.kind, "outbox"), resolved ? and(eq(t.done, true), gt(t.doneAt, new Date(Date.now() - 30 * 86400_000))) : eq(t.done, false), mine, taskScope(s, bizOf(f))))
    .orderBy(resolved ? desc(t.doneAt) : sql`${t.dueAt} asc nulls last`).limit(resolved ? 50 : 200);
  const now = new Date();
  return rows.map(({ t: x, name, phone, email }) => ({
    id: `outbox:${x.id}`, kind: "outbox" as const, title: x.title, at: x.createdAt, href: `/tasks?task=${x.id}`,
    entity: { type: "task", id: x.id }, business: x.business, dueAt: x.dueAt, overdue: !!x.dueAt && x.dueAt < now && !x.done,
    resolvedAt: x.doneAt,
    outbox: { draft: x.draft ?? "", channel: x.channel, contactId: x.contactId, name, phone, email },
  }));
}

async function reviewItems(s: Session, f: DecisionFilters): Promise<DecisionItem[]> {
  const t = schema.tasks, u = schema.users;
  const rows = await db().select({ t, assignee: u.name }).from(t).leftJoin(u, eq(u.id, t.assigneeId))
    .where(and(eq(t.reviewState, "requested"), eq(t.createdBy, s.userId), notInArray(t.status, ["done", "cancelled"]), taskScope(s, bizOf(f))))
    .orderBy(desc(t.updatedAt)).limit(100);
  return rows.map(({ t: x, assignee }) => ({
    id: `review:${x.id}`, kind: "review" as const, title: `Проверить: ${x.title}`, at: x.updatedAt, href: `/tasks?task=${x.id}`,
    entity: { type: "task", id: x.id }, business: x.business, actorName: assignee, body: assignee ? `Выполнил(а): ${assignee}` : "",
    actions: [{ key: "accept", label: "Принять" }, { key: "return", label: "Вернуть" }],
  }));
}

async function notificationItems(s: Session, opts: { kinds?: NotificationKind[]; resolved?: boolean }): Promise<DecisionItem[]> {
  const n = schema.notifications, u = schema.users;
  const rows = await db().select({ n, actorName: u.name }).from(n).leftJoin(u, sql`${u.id}::text = ${n.actorId}`)
    .where(and(eq(n.userId, s.userId), notInArray(n.kind, HIDDEN_KINDS), opts.kinds ? inArray(n.kind, opts.kinds) : undefined,
      opts.resolved ? and(isNotNull(n.resolvedAt), gt(n.resolvedAt, new Date(Date.now() - 30 * 86400_000))) : isNull(n.resolvedAt)))
    .orderBy(opts.resolved ? desc(n.resolvedAt) : desc(n.createdAt)).limit(200);
  return rows.map(({ n: x, actorName }) => ({
    id: `n:${x.id}`, notificationId: x.id,
    kind: x.kind === "mentioned" || x.kind === "commented" ? "mention" as const : x.kind === "assigned" ? "assignment" as const : "info" as const,
    title: x.title, body: x.body, at: x.createdAt, href: notificationHref(x), actorName,
    entity: x.entityType && x.entityId ? { type: x.entityType, id: x.entityId } : undefined,
    actions: x.actions, resolvedAt: x.resolvedAt,
  }));
}

const byKind = (items: DecisionItem[], kind?: string) => (kind ? items.filter((i) => i.kind === kind) : items);

/** Urgent first: overdue outbox, then reviews, then the rest by time. */
function sortMine(items: DecisionItem[]): DecisionItem[] {
  const rank = (i: DecisionItem) => (i.overdue ? 0 : i.kind === "review" ? 1 : i.kind === "outbox" ? 2 : 3);
  return [...items].sort((a, b) => rank(a) - rank(b) || (a.kind === "outbox" && b.kind === "outbox"
    ? (a.dueAt?.getTime() ?? Infinity) - (b.dueAt?.getTime() ?? Infinity)
    : b.at.getTime() - a.at.getTime()));
}

export async function decisionsFeed(s: Session, tab: DecisionTab, filters: DecisionFilters = {}): Promise<DecisionItem[]> {
  if (tab === "mentions") return byKind(await notificationItems(s, { kinds: MENTION_KINDS }), filters.kind);
  if (tab === "resolved") {
    const [a, b] = await Promise.all([notificationItems(s, { resolved: true }), outboxItems(s, filters, true)]);
    return byKind([...a, ...b], filters.kind).sort((x, y) => (y.resolvedAt?.getTime() ?? 0) - (x.resolvedAt?.getTime() ?? 0));
  }
  const [out, rev, notes] = await Promise.all([
    outboxItems(s, filters), reviewItems(s, filters), notificationItems(s, tab === "all" ? {} : { kinds: MENTION_KINDS }),
  ]);
  return byKind(sortMine([...out, ...rev, ...notes]), filters.kind);
}

/** Badge «Решения»: everything in «Ждут меня» (send by hand, review, mentions and assignments). */
export async function decisionsCount(s: Session, filters: DecisionFilters = {}): Promise<number> {
  const t = schema.tasks, n = schema.notifications;
  const cnt = sql<number>`count(*)::int`;
  const mine = s.role === "owner" || s.role === "manager" ? or(eq(t.assigneeId, s.userId), isNull(t.assigneeId)) : eq(t.assigneeId, s.userId);
  const [[a], [b], [c]] = await Promise.all([
    s.role === "viewer" ? Promise.resolve([{ n: 0 }]) : db().select({ n: cnt }).from(t).where(and(eq(t.kind, "outbox"), eq(t.done, false), mine, taskScope(s, bizOf(filters)))),
    db().select({ n: cnt }).from(t).where(and(eq(t.reviewState, "requested"), eq(t.createdBy, s.userId), notInArray(t.status, ["done", "cancelled"]), taskScope(s, bizOf(filters)))),
    db().select({ n: cnt }).from(n).where(and(eq(n.userId, s.userId), inArray(n.kind, MENTION_KINDS), isNull(n.resolvedAt))),
  ]);
  return (a?.n ?? 0) + (b?.n ?? 0) + (c?.n ?? 0);
}

/** Counts per tab for the tab bar. */
export async function decisionsTabCounts(s: Session, filters: DecisionFilters = {}): Promise<{ mine: number; mentions: number }> {
  const n = schema.notifications;
  const [mine, [m]] = await Promise.all([
    decisionsCount(s, filters),
    db().select({ n: sql<number>`count(*)::int` }).from(n).where(and(eq(n.userId, s.userId), inArray(n.kind, MENTION_KINDS), isNull(n.resolvedAt))),
  ]);
  return { mine, mentions: m?.n ?? 0 };
}
