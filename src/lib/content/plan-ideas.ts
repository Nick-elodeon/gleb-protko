/**
 * Round 3 (14.12): ONE definition of «an idea of the plan» — what «Идеи недели» (plan board) and the calendar both show.
 * Pure (no DB), so the calendar's entry builder and tests use the very same rule as the SQL of `listIdeas` (threads-sql.ts).
 *
 *   a plan idea  ⇔  not dropped AND not a feed draft of «Лента Threads» (source `threads` not born in the plan: details.threads.origin ≠ 'plan')
 *
 * A Threads text made from an idea is a plan idea of its own: it never hides («closes») the idea it was made from.
 */
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** A feed draft of «Лента Threads» (not a plan idea). Mirrors `notThreadsFeedRow` (threads-sql.ts). */
export function isThreadsFeedIdea(row: { source: string; details: unknown }): boolean {
  return row.source === "threads" && record(record(row.details).threads).origin !== "plan";
}

/** The idea is on the plan board and on the calendar. */
export function isPlanIdea(row: { source: string; status: string; details: unknown }): boolean {
  return row.status !== "dropped" && !isThreadsFeedIdea(row);
}
