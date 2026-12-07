/**
 * One generation run of a carousel and its cancellation (SA: the job's `signal`, checked between slides and passed into every paid call).
 * A run starts with its `carousel.brief` event (database time = `since`). «Остановить» (another process: the API) writes `carousel.cancelled`;
 * the run's watcher sees it within a second and aborts the run's AbortSignal, which stops the provider request in flight (ai/cancel.ts)
 * and every next step. The commit of a version re-checks the database inside its transaction, so a cancel always wins over a late result.
 * A new run of the same post waits until the previous one in this process has stopped: never two paid runs of one carousel.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { and, desc, eq, gte } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { withCancel, RunCancelled } from "@/lib/ai/cancel";

export const CANCEL_EVENT = "carousel.cancelled";
const WATCH_MS = 1000;

type Run = { postId: string; since: Date; signal: AbortSignal };
const scope = new AsyncLocalStorage<Run>();
/** Runs alive in this process, by post (a new run waits for the old one). */
const alive = new Map<string, Promise<unknown>>();

type Tx = Pick<ReturnType<typeof db>, "select">;
/** «Остановить» was pressed after this run started. */
export async function cancelledSince(postId: string, since: Date, tx: Tx = db()): Promise<boolean> {
  const [row] = await tx.select({ id: schema.postEvents.id }).from(schema.postEvents)
    .where(and(eq(schema.postEvents.postId, postId), eq(schema.postEvents.type, CANCEL_EVENT), gte(schema.postEvents.createdAt, since))).limit(1);
  return Boolean(row);
}

export const currentRun = (): Run | undefined => scope.getStore();

/** Inside a commit transaction: throw when the current run of this post was cancelled (cancel wins over a late result). */
export async function assertRunAlive(postId: string, tx: Tx): Promise<void> {
  const run = currentRun();
  if (!run || run.postId !== postId) return;
  if (run.signal.aborted || await cancelledSince(postId, run.since, tx)) throw new RunCancelled();
}

/**
 * Run `fn` as the carousel's generation run: waits for a previous run of the post in this process, writes the `carousel.brief`
 * event, watches for a cancel and aborts the signal. `fn` gets the run's start time.
 */
export async function carouselRun<T>(postId: string, fn: (since: Date) => Promise<T>, skip?: () => Promise<T | null>): Promise<T> {
  const prev = alive.get(postId);
  if (prev) await prev.catch(() => undefined);
  const p = (async () => {
    // a queued job that was stopped or replaced before it started does nothing (no brief, no paid call)
    const skipped = skip ? await skip() : null;
    if (skipped !== null) return skipped;
    const [ev] = await db().insert(schema.postEvents).values({ postId, type: "carousel.brief", message: "", actor: "system" }).returning({ at: schema.postEvents.createdAt });
    const since = ev!.at;
    const ac = new AbortController();
    let checking = false;
    const timer = setInterval(() => {
      if (checking || ac.signal.aborted) return;
      checking = true;
      cancelledSince(postId, since).then((c) => { if (c) ac.abort(); }).catch(() => undefined).finally(() => { checking = false; });
    }, WATCH_MS);
    try {
      return await scope.run({ postId, since, signal: ac.signal }, () => withCancel(ac.signal, () => fn(since)));
    } finally { clearInterval(timer); }
  })();
  alive.set(postId, p);
  try { return await p; } finally { if (alive.get(postId) === p) alive.delete(postId); }
}

export const QUEUED_EVENT = "carousel.queued";
/** The job with `token` is still the one to run: it is the latest queued for the post and nobody pressed «Остановить» since. */
export async function jobStillWanted(postId: string, token: string): Promise<boolean> {
  const [q] = await db().select({ message: schema.postEvents.message, at: schema.postEvents.createdAt }).from(schema.postEvents)
    .where(and(eq(schema.postEvents.postId, postId), eq(schema.postEvents.type, QUEUED_EVENT))).orderBy(desc(schema.postEvents.createdAt)).limit(1);
  if (!q || q.message !== token) return false;
  return !(await cancelledSince(postId, q.at));
}

/** A new job was queued after this run started («Создать заново»): the post's status now belongs to it. */
export async function queuedSince(postId: string, since: Date): Promise<boolean> {
  const [row] = await db().select({ id: schema.postEvents.id }).from(schema.postEvents)
    .where(and(eq(schema.postEvents.postId, postId), eq(schema.postEvents.type, QUEUED_EVENT), gte(schema.postEvents.createdAt, since))).limit(1);
  return Boolean(row);
}

/** Test hook: whether a run of the post is alive in this process. */
export const runAlive = (postId: string) => alive.has(postId);
