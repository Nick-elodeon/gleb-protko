/**
 * Library: what a card and the status filter show, and the order of the list (SA `libraryStatus`, `sortPosts`, `isDeletablePost`).
 * Pure (no DB): the stored status stays as it is for the whole publication life; the latest deliveries tell the truth.
 */
export type LibrarySort = "new" | "old" | "attention" | "date";
export const LIBRARY_SORTS: readonly LibrarySort[] = ["new", "old", "attention", "date"] as const;

/** Statuses a card can show: the post's own plus the ones only deliveries know about. */
export const SHOWN_STATUSES = ["draft", "generating", "ready", "pending_approval", "approved", "scheduled", "publishing", "published", "published_partial", "uncertain", "failed", "creation_failed", "rejected"] as const;
export type ShownStatus = (typeof SHOWN_STATUSES)[number];

/** Statuses the filter row hides while no card has them (the chosen one always stays). */
export const HIDDEN_WHEN_EMPTY: readonly ShownStatus[] = ["draft", "generating", "ready", "publishing", "failed", "creation_failed", "uncertain", "approved", "scheduled", "published_partial", "rejected"];

const RANK: Record<string, number> = { pending_approval: 0, ready: 0, failed: 1, creation_failed: 1, uncertain: 1, draft: 2, generating: 2, rejected: 2, approved: 3, scheduled_due: 1, scheduled: 4, publishing: 5, published_partial: 6, published: 7 };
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

/**
 * «Сделать ещё одну такую»: round 4 — on EVERY carousel that has its slides (a draft too, a carousel made from photos without a typed
 * request too: the carousel screen takes the post itself as the example), so no card lacks it. Not while it is made or after it failed.
 */
export const MAKE_ANOTHER_STATUSES = ["draft", "ready", "pending_approval", "approved", "scheduled", "published"] as const;
export const canMakeAnother = (it: { format: string; status: string; shown: string; brief: string; hasOutput: boolean }) =>
  it.format === "carousel" && it.hasOutput && ((MAKE_ANOTHER_STATUSES as readonly string[]).includes(it.status) || it.shown === "published_partial");

/** Progress of a building carousel: the phases its events have reached (brief → compose → images → checks → done). */
export const BUILD_PHASES = ["brief", "compose", "images", "checks", "done"] as const;
export function buildPercent(reached: readonly string[]): number {
  const n = BUILD_PHASES.filter((p) => reached.includes(p)).length;
  return Math.min(95, Math.round((n / BUILD_PHASES.length) * 100));
}

/**
 * Slides of a card (owner 13.12: «11 слайдов» on a 5-slide carousel — the sources and the outputs were summed).
 * A carousel counts the slides of its CURRENT version: the composition's slides, else its rendered outputs, else its sources.
 * Other formats: the outputs, else the sources. Never the union of both, never old versions.
 */
export function slideCountOf(p: { format: string; composition?: Record<string, unknown> | null; outputAssetIds?: readonly string[] | null; sourceAssetIds?: readonly string[] | null }): number {
  const out = new Set(p.outputAssetIds ?? []).size, src = new Set(p.sourceAssetIds ?? []).size;
  if (p.format === "carousel") {
    const slides = (p.composition as { slides?: unknown } | null | undefined)?.slides;
    if (Array.isArray(slides) && slides.length) return slides.length;
  }
  return out || src;
}

/** Quick actions of a Library card («⋯», owner 13.12). Published / out on a network → only «В архив», never «Удалить». */
export type CardAction = "open" | "edit" | "duplicate" | "download" | "archive" | "unarchive" | "delete";
export function cardActions(it: { canWrite: boolean; deletable: boolean; archived: boolean; canEdit: boolean; canDuplicate: boolean; canDownload: boolean }): CardAction[] {
  const out: CardAction[] = ["open"];
  if (it.canEdit && it.canWrite) out.push("edit");
  if (it.canDuplicate && it.canWrite) out.push("duplicate");
  if (it.canDownload) out.push("download");
  if (it.canWrite) out.push(it.archived ? "unarchive" : "archive");
  if (it.canWrite && it.deletable) out.push("delete");
  return out;
}
