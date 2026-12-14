/**
 * «Решения» v1 (1C.2, SPEC §3.2): one queue of what waits for the user.
 *
 *   decisionsFeed(session, tab, filters) — items of a tab; filters: { kind?, business? }
 *   decisionsCount(session)              — the menu badge: size of «Ждут меня»
 *
 * Sources (wave 1): «Отправить вручную» = open tasks kind='outbox' (assignee = me, or nobody for owner/manager);
 * «Проверить задачу» = tasks review_state='requested' created by me; «Упоминания и назначения» = my unresolved
 * notifications kind mentioned/assigned. «Все» adds the rest of my unresolved notifications (FYI); «Решено» = 30 days.
 * Wave 3 (3A/3B): open `ai_step` tasks of mine («Шаг для вас») — a lab card opens on /lab/<id>, any other on the task card.
 * Wave 2B (this file): the union gets approvals (`approvals.status='pending'` on me / my role / my delegation, snoozed ones hidden)
 * and failures of automation (owner only); «Решено» gets decided approvals, the new tab «Истекло» the expired ones with the reason.
 */
import { plainTitle } from "./plain-title";
import { humanizeIsoText } from "./human-time";
import { and, desc, eq, gt, inArray, isNotNull, isNull, notInArray, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Session } from "@/lib/auth";
import type { Business, NotificationAction, NotificationKind } from "@/lib/db/schema";
import { scopeQuery } from "@/lib/auth/can";
import { notificationHref } from "@/lib/notify/telegram";
import { approvalViews, decidedApprovals, expiredApprovals, failureItems, pendingApprovalsFor, sortApprovals, type ApprovalView, type FailureItem } from "@/lib/approvals/views";
import { syncPostApprovals, countUnsyncedPosts } from "@/lib/approvals/posts";
import { holdsAuthority } from "@/lib/approvals/policy";
import { chipOf, dedupeByEntity, rankFeed, unmetReason, unmetRequirement } from "./rank";
import { groupCounts, type FeedGroup } from "./groups";
import { foldFeed } from "./fold";

export type DecisionTab = "mine" | "mentions" | "all" | "resolved" | "expired";
export type DecisionKind = "outbox" | "review" | "mention" | "assignment" | "approval" | "failure" | "info" | "ai_step";

/** Contract fields (id, kind, title, at, href, entity) + optional display data for the page and Telegram. */
export type DecisionItem = {
  id: string;
  kind: DecisionKind;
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
  /** Approval items (kind "approval"): everything ApprovalCard needs. */
  approval?: ApprovalView;
  /** Failure items (kind "failure"). */
  failure?: Pick<FailureItem, "source" | "body" | "retry">;
  /** Round 7: identical rows folded into this one («×3», fold.ts) and their ids. */
  count?: number;
  folded?: string[];
  /** «К отправке»: everything OutboxCard needs. */
  outbox?: { draft: string; channel: string | null; contactId: string | null; name: string | null; phone: string | null; email: string | null };
};

/** `hideUnmet`: cards whose mandatory condition is not met («✗ Файлы готовы (0)») or whose object changed do not enter the feed (03-spec §4.3). */
export type DecisionFilters = { kind?: string; business?: string; hideUnmet?: boolean };

export type Blocked = { id: string; title: string; reason: string; href: string };
/** The ONE filter of the feed: what can be decided now, and what waits for a person to finish the object. */
export function partitionReady(views: ApprovalView[]): { ready: ApprovalView[]; blocked: Blocked[] } {
  const ready: ApprovalView[] = [], blocked: Blocked[] = [];
  for (const v of views) {
    if (v.shadow) continue; // «тень» ИИ владельцу не показывается (03-spec §7.4)
    const href = v.entity?.href ?? `/?open=${v.id}`;
    if (v.stale) { blocked.push({ id: v.id, title: v.title, reason: "объект изменили после предложения", href: `/?open=${v.id}` }); continue; }
    const unmet = unmetRequirement(v);
    if (unmet) { blocked.push({ id: v.id, title: v.title, reason: unmetReason(unmet), href }); continue; }
    ready.push(v);
  }
  return { ready, blocked };
}

const MENTION_KINDS: NotificationKind[] = ["mentioned", "assigned", "team_handover"];
/** Covered by a task-derived item (review) — not shown twice. */
const HIDDEN_KINDS: NotificationKind[] = ["review_requested", "approval_requested", "run_failed"];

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

/** Wave 3 (3A): «Шаг для вас» — open `kind='ai_step'` tasks of mine. A lab card opens on /lab/<id> (the step is done right there), the rest on the task card. */
async function aiStepItems(s: Session, f: DecisionFilters): Promise<DecisionItem[]> {
  if (s.role === "viewer") return [];
  const t = schema.tasks;
  const mine = s.role === "owner" || s.role === "manager" ? or(eq(t.assigneeId, s.userId), isNull(t.assigneeId)) : eq(t.assigneeId, s.userId);
  const rows = await db().select().from(t).where(and(eq(t.kind, "ai_step"), eq(t.done, false), mine, taskScope(s, bizOf(f)))).orderBy(sql`${t.dueAt} asc nulls last`).limit(100);
  const now = new Date();
  return rows.map((x) => ({
    id: `ai_step:${x.id}`, kind: "ai_step" as const, title: x.title, at: x.createdAt,
    href: x.subjectType === "lab_item" && x.subjectId ? `/lab/${x.subjectId}` : `/tasks?task=${x.id}`,
    entity: { type: "task", id: x.id }, business: x.business, dueAt: x.dueAt, overdue: !!x.dueAt && x.dueAt < now,
    body: "Шаг для вас: заполните форму, ИИ можно подключить позже.",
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
  // round 7: an assignment of a task says when the task was due («просрочено с 3 дек»): the task's own due time, while it is open
  const taskIds = [...new Set(rows.filter((r) => r.n.entityType === "task" && r.n.entityId && /^[0-9a-f-]{36}$/i.test(r.n.entityId)).map((r) => r.n.entityId!))];
  const due = new Map<string, Date>();
  if (taskIds.length) {
    const T = schema.tasks;
    for (const t of await db().select({ id: T.id, dueAt: T.dueAt, done: T.done }).from(T).where(inArray(T.id, taskIds))) if (t.dueAt && !t.done) due.set(t.id, t.dueAt);
  }
  const now = new Date();
  return rows.map(({ n: x, actorName }) => ({
    id: `n:${x.id}`, notificationId: x.id,
    ...(x.entityType === "task" && x.entityId && due.has(x.entityId) && !opts.resolved ? { dueAt: due.get(x.entityId)!, overdue: due.get(x.entityId)! < now } : {}),
    kind: x.kind === "mentioned" || x.kind === "commented" ? "mention" as const : x.kind === "assigned" || x.kind === "team_handover" ? "assignment" as const : "info" as const,
    title: x.title, body: x.body, at: x.createdAt, href: notificationHref(x), actorName,
    entity: x.entityType && x.entityId ? { type: x.entityType, id: x.entityId } : undefined,
    actions: x.actions, resolvedAt: x.resolvedAt,
  }));
}

/** `kind` is a feed kind (outbox, approval…) or an approval kind (post.publish, quote.send…). */
const byKind = (items: DecisionItem[], kind?: string) => (kind ? items.filter((i) => i.kind === kind || i.approval?.kind === kind) : items);

async function approvalItems(s: Session, f: DecisionFilters, mode: "pending" | "decided" | "expired", now = new Date()): Promise<DecisionItem[]> {
  const rows = mode === "pending" ? sortApprovals(await pendingApprovalsFor(s, { business: f.business, now }))
    : mode === "decided" ? await decidedApprovals(s, now, { business: f.business }) : await expiredApprovals(s, now, { business: f.business });
  const all = await approvalViews(s, rows, undefined, now);
  // hideUnmet: the same cards as the «Сегодня» feed (readyApprovalCounts): decidable now, one card per object
  const views = mode === "pending" && f.hideUnmet ? dedupeByEntity(partitionReady(all).ready).kept : all;
  return views.map((v): DecisionItem => ({
    // round 8: «Предложения ИИ: N на {даты}» leads to the proposals block under the calendar (the plan is taken idea by idea there)
    id: `approval:${v.id}`, kind: "approval", title: v.title, body: v.summary, at: new Date(v.decidedAt ?? v.createdAt), href: v.kind === "content.plan" && v.status === "pending" && v.entity ? v.entity.href : `/?open=${v.id}`,
    entity: { type: "approval", id: v.id }, business: v.business, approval: v, resolvedAt: v.decidedAt ? new Date(v.decidedAt) : null,
    dueAt: v.expiresAt ? new Date(v.expiresAt) : null, actorName: v.requestedByName,
  }));
}

async function failureFeed(s: Session, f: DecisionFilters): Promise<DecisionItem[]> {
  if (f.business) return [];
  return (await failureItems(s)).map((x): DecisionItem => ({
    id: `failure:${x.id}`, kind: "failure", title: x.title, body: x.body, at: x.at, href: x.href, entity: x.entity, failure: { source: x.source, body: x.body, retry: x.retry },
  }));
}

/** Urgent first: overdue outbox, red approvals, reviews, failures, yellow approvals, outbox, green approvals, the rest by time. */
function sortMine(items: DecisionItem[]): DecisionItem[] {
  const rank = (i: DecisionItem) => {
    if (i.overdue) return 0;
    if (i.kind === "approval") return i.approval?.risk === "high" ? 1 : i.approval?.risk === "medium" ? 4 : 6;
    return i.kind === "review" ? 2 : i.kind === "failure" ? 3 : i.kind === "ai_step" ? 4 : i.kind === "outbox" ? 5 : 7;
  };
  return [...items].sort((a, b) => rank(a) - rank(b) || (a.kind === "outbox" && b.kind === "outbox" || a.kind === "approval" && b.kind === "approval"
    ? (a.dueAt?.getTime() ?? Infinity) - (b.dueAt?.getTime() ?? Infinity)
    : b.at.getTime() - a.at.getTime()));
}

/** Round 3: no raw ISO moment reaches a person — «до 2026-12-03T07:05:22.966Z» → «до 3 дек, 09:05» (human-time.ts). */
// round 4: no internal task numbers («T-646») and no technical words in the rows (plain-title.ts)
const human = (items: DecisionItem[]): DecisionItem[] => items.map((i) => ({ ...i, title: plainTitle(humanizeIsoText(i.title)), ...(i.body ? { body: plainTitle(humanizeIsoText(i.body)) } : {}) }));

export async function decisionsFeed(s: Session, tab: DecisionTab, filters: DecisionFilters = {}): Promise<DecisionItem[]> {
  const items = human(await rawFeed(s, tab, filters));
  // round 7: the same task three times is one row «×3»; an assignment of a task already under «Ваши задачи» is not listed again
  return tab === "mine" || tab === "all" ? foldFeed(items) : items;
}
async function rawFeed(s: Session, tab: DecisionTab, filters: DecisionFilters = {}): Promise<DecisionItem[]> {
  if (tab === "mentions") return byKind(await notificationItems(s, { kinds: MENTION_KINDS }), filters.kind);
  if (tab === "expired") return byKind(await approvalItems(s, filters, "expired"), filters.kind);
  if (tab === "resolved") {
    const [a, b, c] = await Promise.all([notificationItems(s, { resolved: true }), outboxItems(s, filters, true), approvalItems(s, filters, "decided")]);
    return byKind([...a, ...b, ...c], filters.kind).sort((x, y) => (y.resolvedAt?.getTime() ?? 0) - (x.resolvedAt?.getTime() ?? 0));
  }
  await syncPostApprovals().catch(() => undefined); // posts that became «ready» by any path get their approval
  const [out, rev, rawNotes, apprs, fails, steps] = await Promise.all([
    outboxItems(s, filters), reviewItems(s, filters), notificationItems(s, tab === "all" ? {} : { kinds: MENTION_KINDS }),
    approvalItems(s, filters, "pending"), failureFeed(s, filters), aiStepItems(s, filters),
  ]);
  // the «assigned» notification of a step is the same thing as the step item: show it once
  const stepTasks = new Set(steps.map((i) => i.entity!.id));
  const notes = rawNotes.filter((i) => !(i.kind === "assignment" && i.entity?.type === "task" && stepTasks.has(i.entity.id)));
  return byKind(sortMine([...out, ...rev, ...steps, ...notes, ...apprs, ...fails]), filters.kind);
}

/** Badge «Решения»: everything in «Ждут меня» (send by hand, review, mentions and assignments, approvals, failures). */
/**
 * Ждущие и решаемые сейчас предложения (то, что видно в ленте «Ждёт вас» на «Сегодня») с разбивкой по чипам.
 * Одно место для числа в меню у «Сегодня» и у «Рекламы»: бейдж равен числу карточек в ленте.
 */
export async function readyApprovalCounts(s: Session, business?: Business): Promise<{ total: number; byChip: Record<string, number> }> {
  const now = new Date();
  const rows = await pendingApprovalsFor(s, { business, now });
  const kept = dedupeByEntity(rankFeed(partitionReady(await approvalViews(s, rows, undefined, now)).ready, now)).kept;
  const byChip: Record<string, number> = {};
  for (const v of kept) { const c = chipOf(v); byChip[c] = (byChip[c] ?? 0) + 1; }
  return { total: kept.length, byChip };
}

export async function decisionsCount(s: Session, filters: DecisionFilters = {}): Promise<number> {
  // `hideUnmet` (ui.owner_v2): the SAME definition as the feed on «Сегодня»: approvals that wait AND can be decided now (03-spec §4.3).
  const hide = filters.hideUnmet === true;
  if (hide) {
    // One number everywhere: «Ждёт вас N» on «Сегодня», the badge of the menu, «ИИ за сутки — ждёт шага N».
    return (await readyApprovalCounts(s, filters.business as Business | undefined)).total;
  }
  const t = schema.tasks, n = schema.notifications;
  const biz = bizOf(filters) ?? s.businesses;
  const [apprs, fails, unsynced] = await Promise.all([
    pendingApprovalsFor(s, { business: filters.business }), filters.business ? Promise.resolve([]) : failureItems(s),
    holdsAuthority(s, {}) ? countUnsyncedPosts(biz.filter((b) => s.businesses.includes(b))) : Promise.resolve(0),
  ]);
  const apprCount = apprs.length;
  const cnt = sql<number>`count(*)::int`;
  const mine = s.role === "owner" || s.role === "manager" ? or(eq(t.assigneeId, s.userId), isNull(t.assigneeId)) : eq(t.assigneeId, s.userId);
  const steps = await aiStepItems(s, filters);
  const stepTasks = steps.map((i) => i.entity!.id);
  const [[a], [b], [c]] = await Promise.all([
    s.role === "viewer" ? Promise.resolve([{ n: 0 }]) : db().select({ n: cnt }).from(t).where(and(eq(t.kind, "outbox"), eq(t.done, false), mine, taskScope(s, bizOf(filters)))),
    db().select({ n: cnt }).from(t).where(and(eq(t.reviewState, "requested"), eq(t.createdBy, s.userId), notInArray(t.status, ["done", "cancelled"]), taskScope(s, bizOf(filters)))),
    db().select({ n: cnt }).from(n).where(and(eq(n.userId, s.userId), inArray(n.kind, MENTION_KINDS), isNull(n.resolvedAt),
      stepTasks.length ? sql`not (${n.kind} = 'assigned' and ${n.entityType} = 'task' and ${n.entityId} in ${stepTasks})` : undefined)),
  ]);
  return (a?.n ?? 0) + (b?.n ?? 0) + (c?.n ?? 0) + steps.length + apprCount + fails.length + unsynced;
}

/**
 * «Ждут меня» (header «✓ N», its sheet, the tab of /decisions): round 2 (13.12) — the header said «8 Ждут меня» and its sheet listed 11 rows.
 * The number IS the rows of the list, split into groups (groups.ts): «Посты ждут одобрения», other decisions, «Задачи».
 * `hideUnmet` (ui.owner_v2): decidable approvals only, one per object — the cards of «Сегодня».
 */
export async function mineSummary(s: Session, filters: DecisionFilters = {}): Promise<{ total: number; groups: Record<FeedGroup, number>; items: DecisionItem[] }> {
  const items = await decisionsFeed(s, "mine", filters);
  return { total: items.length, groups: groupCounts(items.map(groupKey)), items };
}
/** What groups.ts needs of a feed item. */
export const groupKey = (i: Pick<DecisionItem, "kind" | "approval">) => ({ kind: i.kind, approvalKind: i.approval?.kind ?? null });

/** Counts per tab for the tab bar. «Ждут меня» = the rows of the list (mineSummary). */
export async function decisionsTabCounts(s: Session, filters: DecisionFilters = {}): Promise<{ mine: number; mentions: number }> {
  const n = schema.notifications;
  const [mine, [m]] = await Promise.all([
    mineSummary(s, filters).then((r) => r.total),
    db().select({ n: sql<number>`count(*)::int` }).from(n).where(and(eq(n.userId, s.userId), inArray(n.kind, MENTION_KINDS), isNull(n.resolvedAt))),
  ]);
  return { mine, mentions: m?.n ?? 0 };
}
