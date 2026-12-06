/** The «being analysed» mark of a plan idea (`details.ieQueued`, A6). Pure: shared by the server views and the worker. */

/** A mark older than this is a lost job (worker restarted): the idea can be sent again. */
export const IE_QUEUED_TTL_MS = 30 * 60_000;

export type QueuedMark = { at: string; batch: string };
/** The live mark of an idea, or null (none, or older than the TTL). */
export function queuedMark(details: unknown, now = Date.now()): QueuedMark | null {
  const q = (details && typeof details === "object" ? (details as { ieQueued?: unknown }).ieQueued : null) as Partial<QueuedMark> | null | undefined;
  if (!q || typeof q.at !== "string" || typeof q.batch !== "string") return null;
  const t = Date.parse(q.at);
  return Number.isFinite(t) && now - t < IE_QUEUED_TTL_MS ? { at: q.at, batch: q.batch } : null;
}
