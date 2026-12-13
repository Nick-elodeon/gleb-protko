/**
 * One generation run of a carousel and its cancellation (SA: the job's `signal`, checked between slides and passed into every paid call).
 * A run starts with its `carousel.brief` event (database time = `since`). «Остановить» (another process: the API) writes `carousel.cancelled`;
 * the run's watcher sees it within a second and aborts the run's AbortSignal, which stops the provider request in flight (ai/cancel.ts)
 * and every next step. The commit of a version re-checks the database inside its transaction, so a cancel always wins over a late result.
 * A new run of the same post waits until the previous one in this process has stopped (its paid calls end at once on the signal),
 * but never longer than PREV_RUN_WAIT_MS: a step that ignores the signal (sharp, the database) must not hold the new job's worker
 * slot for ever. Proceeding is safe because the old run's commit re-checks `carousel.cancelled` under the post's row lock
 * (`assertRunAlive`), so it can never commit after the new run started. Across processes there is no waiting at all: the job token
 * (`jobStillWanted`) and `assertRunAlive` are the guards.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { and, desc, eq, gte, gt, sql, type SQL } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { withCancel, RunCancelled } from "@/lib/ai/cancel";

export const CANCEL_EVENT = "carousel.cancelled";
const WATCH_MS = 1000;
/** How long a new run waits for the previous run of the same post in this process (then it goes on; see above). */
let PREV_RUN_WAIT_MS = 45_000;
/** Test hook: shorten the wait for a hanging previous run. Returns the old value. */
export function setPrevRunWaitMs(ms: number): number { const old = PREV_RUN_WAIT_MS; PREV_RUN_WAIT_MS = ms; return old; }

/** Wait for `prev` to settle, at most `ms`. True when it settled in time. */
async function settleWithin(prev: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), ms); });
  try { return await Promise.race([prev.then(() => true, () => true), timeout]); } finally { clearTimeout(timer); }
}

/** `sinceId`: the event that opened the run. JS dates are truncated to milliseconds, so «after» is compared in the database, on the event row itself (microseconds). */
type Run = { postId: string; since: Date; sinceId?: string; signal: AbortSignal };

/** `created_at` strictly after that of event `eventId` (exact database time); without an id, the millisecond date (`gte`, as before). */
const afterEvent = (since: Date, eventId?: string): SQL =>
  eventId ? gt(schema.postEvents.createdAt, sql`(select ${schema.postEvents.createdAt} from ${schema.postEvents} where ${schema.postEvents.id} = ${eventId})`) : gte(schema.postEvents.createdAt, since);
const scope = new AsyncLocalStorage<Run>();
/** Runs alive in this process, by post (a new run waits for the old one). */
const alive = new Map<string, Promise<unknown>>();

type Tx = Pick<ReturnType<typeof db>, "select">;
/** «Остановить» was pressed after this run started. */
export async function cancelledSince(postId: string, since: Date, tx: Tx = db(), sinceId?: string): Promise<boolean> {
  const [row] = await tx.select({ id: schema.postEvents.id }).from(schema.postEvents)
    .where(and(eq(schema.postEvents.postId, postId), eq(schema.postEvents.type, CANCEL_EVENT), afterEvent(since, sinceId))).limit(1);
  return Boolean(row);
}

export const currentRun = (): Run | undefined => scope.getStore();
/** Test hook: run `fn` as if inside a run that started at `since`. */
export const withRunScopeForTest = <T>(run: Run, fn: () => Promise<T>): Promise<T> => scope.run(run, fn);

/** Inside a commit transaction: throw when the current run of this post was cancelled (cancel wins over a late result). */
export async function assertRunAlive(postId: string, tx: Tx): Promise<void> {
  if (await runSuperseded(postId, tx)) throw new RunCancelled();
}

/** The current run of this post was stopped or replaced (its signal aborted, or «Остановить»/«Создать заново» after its start). */
export async function runSuperseded(postId: string, tx: Tx = db()): Promise<boolean> {
  const run = currentRun();
  if (!run || run.postId !== postId) return false;
  return run.signal.aborted || await cancelledSince(postId, run.since, tx, run.sinceId);
}

/**
 * Run `fn` as the carousel's generation run: waits for a previous run of the post in this process, writes the `carousel.brief`
 * event, watches for a cancel and aborts the signal. `fn` gets the run's start time.
 */
export async function carouselRun<T>(postId: string, fn: (since: Date) => Promise<T>, skip?: () => Promise<T | null>): Promise<T> {
  const prev = alive.get(postId);
  if (prev && !(await settleWithin(prev, PREV_RUN_WAIT_MS))) {
    console.warn(`[carousel] previous run of ${postId} did not stop within ${PREV_RUN_WAIT_MS} ms; the new run goes on (the old one cannot commit)`);
  }
  const p = (async () => {
    // a queued job that was stopped or replaced before it started does nothing (no brief, no paid call)
    const skipped = skip ? await skip() : null;
    if (skipped !== null) return skipped;
    const [ev] = await db().insert(schema.postEvents).values({ postId, type: "carousel.brief", message: "", actor: "system" }).returning({ at: schema.postEvents.createdAt, id: schema.postEvents.id });
    const since = ev!.at;
    const sinceId = ev!.id;
    const ac = new AbortController();
    let checking = false;
    const timer = setInterval(() => {
      if (checking || ac.signal.aborted) return;
      checking = true;
      cancelledSince(postId, since, db(), sinceId).then((c) => { if (c) ac.abort(); }).catch(() => undefined).finally(() => { checking = false; });
    }, WATCH_MS);
    try {
      return await scope.run({ postId, since, sinceId, signal: ac.signal }, () => withCancel(ac.signal, () => fn(since), since));
    } finally { clearInterval(timer); }
  })();
  alive.set(postId, p);
  try { return await p; } finally { if (alive.get(postId) === p) alive.delete(postId); }
}

export const QUEUED_EVENT = "carousel.queued";
/** The job with `token` is still the one to run: it is the latest queued for the post and nobody pressed «Остановить» since. */
export async function jobStillWanted(postId: string, token: string): Promise<boolean> {
  const [q] = await db().select({ message: schema.postEvents.message, at: schema.postEvents.createdAt, id: schema.postEvents.id }).from(schema.postEvents)
    .where(and(eq(schema.postEvents.postId, postId), eq(schema.postEvents.type, QUEUED_EVENT))).orderBy(desc(schema.postEvents.createdAt)).limit(1);
  if (!q || q.message !== token) return false;
  return !(await cancelledSince(postId, q.at, db(), q.id));
}

/** A new job was queued after this run started («Создать заново»): the post's status now belongs to it. */
export async function queuedSince(postId: string, since: Date, sinceId?: string): Promise<boolean> {
  const [row] = await db().select({ id: schema.postEvents.id }).from(schema.postEvents)
    .where(and(eq(schema.postEvents.postId, postId), eq(schema.postEvents.type, QUEUED_EVENT), afterEvent(since, sinceId))).limit(1);
  return Boolean(row);
}

/** Test hook: whether a run of the post is alive in this process. */
export const runAlive = (postId: string) => alive.has(postId);
