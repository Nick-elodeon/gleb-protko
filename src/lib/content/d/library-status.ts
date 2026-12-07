/**
 * Library: what a card and the status filter show, and the order of the list (SA `libraryStatus`, `sortPosts`, `isDeletablePost`).
 * Pure (no DB): the stored status stays as it is for the whole publication life; the latest deliveries tell the truth.
 */
export type LibrarySort = "new" | "old" | "attention" | "date";
export const LIBRARY_SORTS: readonly LibrarySort[] = ["new", "old", "attention", "date"] as const;

/** Per post: what its (not cancelled) deliveries say. */
export type DeliverySum = { total: number; published: number; failed: number; unknown: number; sending: number; queued: number };
export const NO_DELIVERIES: DeliverySum = { total: 0, published: 0, failed: 0, unknown: 0, sending: 0, queued: 0 };

/** Statuses a card can show: the post's own plus the ones only deliveries know about. */
export const SHOWN_STATUSES = ["draft", "generating", "ready", "pending_approval", "approved", "scheduled", "publishing", "published", "published_partial", "uncertain", "failed", "creation_failed", "rejected"] as const;
export type ShownStatus = (typeof SHOWN_STATUSES)[number];

/** Statuses the filter row hides while no card has them (the chosen one always stays). */
export const HIDDEN_WHEN_EMPTY: readonly ShownStatus[] = ["draft", "generating", "ready", "publishing", "failed", "creation_failed", "uncertain", "approved", "scheduled", "published_partial", "rejected"];

/**
 * SA PUB-02: «Опубликована частично» / «Неясно» / «Не опубликована» come from the latest delivery; a post that failed before it had
 * any slide or delivery is `creation_failed` («Не создалась»), not a failed publication.
 */
export function shownStatus(status: string, hasOutput: boolean, d: DeliverySum = NO_DELIVERIES): ShownStatus | string {
  if (d.total > 0) {
    if (d.unknown) return "uncertain";
    if (d.failed) return d.published ? "published_partial" : "failed";
    if (d.sending) return "publishing";
    if (d.queued) return status;
    if (d.published === d.total) return "published";
  }
  if (status === "failed" && !hasOutput && !d.total) return "creation_failed";
  return status;
}

const RANK: Record<string, number> = { pending_approval: 0, ready: 0, failed: 1, creation_failed: 1, uncertain: 1, draft: 2, generating: 2, rejected: 2, approved: 3, scheduled: 4, publishing: 5, published_partial: 6, published: 7 };
/** «Сначала требующие внимания»: review first, then what failed, drafts, approved, scheduled, published last (unknown status last). */
export const attentionRank = (shown: string) => RANK[shown] ?? 9;

export type SortRow = { shown: string; at: number; scheduleAt: number };
/** Stable: equal keys keep the incoming order. «date» = by the day it is planned or went out (the calendar's order). */
export function sortRows<T extends SortRow>(rows: readonly T[], sort: LibrarySort): T[] {
  const indexed = rows.map((row, index) => ({ row, index }));
  indexed.sort((a, b) => {
    if (sort === "attention") { const r = attentionRank(a.row.shown) - attentionRank(b.row.shown); if (r) return r; }
    const delta = sort === "old" ? a.row.at - b.row.at : sort === "date" ? b.row.scheduleAt - a.row.scheduleAt : b.row.at - a.row.at;
    return delta || a.index - b.index;
  });
  return indexed.map((x) => x.row);
}

/** Posts the bulk «Удалить» removes (the server rule: never published, no live delivery). */
export const DELETABLE_STATUSES = ["draft", "rejected", "failed"] as const;
export const isDeletableStatus = (status: string) => (DELETABLE_STATUSES as readonly string[]).includes(status);

/** «Сделать ещё одну такую»: a finished carousel with a request to repeat. */
export const MAKE_ANOTHER_STATUSES = ["ready", "pending_approval", "approved", "scheduled", "published"] as const;
export const canMakeAnother = (it: { format: string; status: string; shown: string; brief: string; hasOutput: boolean }) =>
  it.format === "carousel" && it.hasOutput && it.brief.trim().length > 0 && ((MAKE_ANOTHER_STATUSES as readonly string[]).includes(it.status) || it.shown === "published_partial");

/** Progress of a building carousel: the phases its events have reached (brief → compose → images → checks → done). */
export const BUILD_PHASES = ["brief", "compose", "images", "checks", "done"] as const;
export function buildPercent(reached: readonly string[]): number {
  const n = BUILD_PHASES.filter((p) => reached.includes(p)).length;
  return Math.min(95, Math.round((n / BUILD_PHASES.length) * 100));
}
