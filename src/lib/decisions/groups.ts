/**
 * Groups of «Ждут вас» — ONE grouping for the header sheet, /decisions (sections and filter chips), «Сегодня» (heading, parts, chips).
 * Round 2 (13.12): posts, manual AI steps and data housekeeping were one list. Round 6 (14.12): the header sheet said
 * «Решения (4)» (the plan + 3 assignments) while /decisions said «Решения (1)» and had separate «Шаг для вас 5» and
 * «Упоминания и назначения 3» — two groupings of the same rows. Now every row has exactly one group, by this rule only:
 *
 *   posts       — «Посты ждут одобрения (N)»: approval cards `post.publish` (the posts of awaiting-approval.ts);
 *   decisions   — «Решения (N)»: approvals that are a business decision (plan, money, clients, ads…) and «Проверить задачу»;
 *   tasks       — «Задачи (N)»: work for a person — manual AI steps (`ai_step`), failures of automation, «Отправить вручную»
 *                 (outbox) and data housekeeping (`data.*`);
 *   assignments — «Назначения (N)»: mentions and assignments from people (and «Для сведения» in the «Все» tab).
 */
export type FeedGroup = "posts" | "decisions" | "tasks" | "assignments";
export const FEED_GROUP_ORDER: readonly FeedGroup[] = ["posts", "decisions", "tasks", "assignments"];

/** Approval kinds that are housekeeping, not a business decision. */
export const isTechnicalApprovalKind = (kind: string): boolean => kind.startsWith("data.");

/** `kind` = the feed kind (approval, ai_step, failure, outbox…); `approvalKind` = the approval's own kind (post.publish, data.retention…). */
export function feedGroupOf(item: { kind: string; approvalKind?: string | null }): FeedGroup {
  if (item.kind === "approval" || item.approvalKind) {
    const k = item.approvalKind ?? "";
    if (k === "post.publish") return "posts";
    if (isTechnicalApprovalKind(k)) return "tasks";
    return "decisions";
  }
  if (item.kind === "ai_step" || item.kind === "failure" || item.kind === "outbox") return "tasks";
  if (item.kind === "mention" || item.kind === "assignment" || item.kind === "info") return "assignments";
  return "decisions"; // review («Проверить задачу»: принять или вернуть)
}

/** Items split by group, in the order of the list; empty groups are left out. */
export function groupFeed<T>(items: readonly T[], keyOf: (item: T) => { kind: string; approvalKind?: string | null }): { group: FeedGroup; items: T[] }[] {
  const by = new Map<FeedGroup, T[]>();
  for (const it of items) { const g = feedGroupOf(keyOf(it)); (by.get(g) ?? by.set(g, []).get(g)!).push(it); }
  return FEED_GROUP_ORDER.filter((g) => by.has(g)).map((g) => ({ group: g, items: by.get(g)! }));
}

export const emptyGroups = (): Record<FeedGroup, number> => ({ posts: 0, decisions: 0, tasks: 0, assignments: 0 });

/** Counts per group (the header sheet shows «Посты ждут одобрения (N)» before the list loads). */
export function groupCounts(items: readonly { kind: string; approvalKind?: string | null }[]): Record<FeedGroup, number> {
  const out = emptyGroups();
  for (const it of items) out[feedGroupOf(it)] += 1;
  return out;
}

/**
 * Round 4 (14.12): ONE number «Ждут вас» — the header «✓ N», the badge of «Сегодня», the title and the tab of /decisions and the
 * heading on «Сегодня» are all `mineSummary().total` (the rows of the list). The parts say what it is made of, in the list order:
 * «Ждут вас: 14 — 3 поста, 1 решение, 7 задач, 3 назначения». The cards on «Сегодня» are the approvals of it; the rest opens in «Ждут вас».
 */
export function waitingParts(groups: Record<FeedGroup, number>): { group: FeedGroup; n: number }[] {
  return FEED_GROUP_ORDER.filter((g) => (groups[g] ?? 0) > 0).map((g) => ({ group: g, n: groups[g] }));
}

/** The filter chips of «Ждут вас» (/decisions and «Сегодня»): «Все 14 · Посты 3 · Решения 1 · Задачи 7 · Назначения 3», empty groups left out. */
export function groupChips(groups: Record<FeedGroup, number>): { value: FeedGroup | "all"; n: number }[] {
  const total = FEED_GROUP_ORDER.reduce((s, g) => s + (groups[g] ?? 0), 0);
  return [{ value: "all" as const, n: total }, ...waitingParts(groups).map((p) => ({ value: p.group, n: p.n }))];
}
