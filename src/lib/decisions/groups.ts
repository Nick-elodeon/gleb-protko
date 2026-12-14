/**
 * Groups of «Ждут меня» (round 2, 13.12: the client saw posts, «Собрать слайды карусели вручную», «Разобрать рекламу вручную» and the
 * data-retention «Сухой прогон» in one list and could not tell what to approve). Pure, one rule for the header sheet, /decisions and «Сегодня»:
 *
 *   posts     — «Посты ждут одобрения (N)»: approval cards `post.publish` (the posts of awaiting-approval.ts);
 *   tasks     — «Задачи (N)»: technical work for a person — manual AI steps (`ai_step`), failures of automation, data housekeeping (`data.*`);
 *   decisions — everything else (money, clients, ads, plan, mentions…).
 */
export type FeedGroup = "posts" | "decisions" | "tasks";
export const FEED_GROUP_ORDER: readonly FeedGroup[] = ["posts", "decisions", "tasks"];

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
  if (item.kind === "ai_step" || item.kind === "failure") return "tasks";
  return "decisions";
}

/** Items split by group, in the order of the list; empty groups are left out. */
export function groupFeed<T>(items: readonly T[], keyOf: (item: T) => { kind: string; approvalKind?: string | null }): { group: FeedGroup; items: T[] }[] {
  const by = new Map<FeedGroup, T[]>();
  for (const it of items) { const g = feedGroupOf(keyOf(it)); (by.get(g) ?? by.set(g, []).get(g)!).push(it); }
  return FEED_GROUP_ORDER.filter((g) => by.has(g)).map((g) => ({ group: g, items: by.get(g)! }));
}

/** Counts per group (the header sheet shows «Посты ждут одобрения (N)» before the list loads). */
export function groupCounts(items: readonly { kind: string; approvalKind?: string | null }[]): Record<FeedGroup, number> {
  const out: Record<FeedGroup, number> = { posts: 0, decisions: 0, tasks: 0 };
  for (const it of items) out[feedGroupOf(it)] += 1;
  return out;
}

/**
 * Round 4 (14.12): ONE number «Ждут вас» — the header «✓ N», the badge of «Сегодня», the title and the tab of /decisions and the
 * heading on «Сегодня» are all `mineSummary().total` (the rows of the list). The parts say what it is made of, in the list order:
 * «Ждут вас: 13 — 3 поста, 5 решений, 5 задач». The cards on «Сегодня» are the approvals of it; the rest opens in «Ждут вас».
 */
export function waitingParts(groups: Record<FeedGroup, number>): { group: FeedGroup; n: number }[] {
  return FEED_GROUP_ORDER.filter((g) => groups[g] > 0).map((g) => ({ group: g, n: groups[g] }));
}
