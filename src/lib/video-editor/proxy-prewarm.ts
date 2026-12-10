/**
 * Proxies made at upload, not at montage time (owner 10.12, live Polar build after the proxy change: main 18.9 s 4K HEVC → proxy in
 * 146.7 s on the 2-core server, the whole build ≈ 500 s — the full 4K transcode was the bottleneck). When a video lands in the pool
 * (panel upload, Telegram bot, a big Telegram file) its proxy (proxy.ts) is queued here and made in the background, so a montage later
 * finds it ready («proxy: prewarmed» in the build journal) and decodes no 4K at all.
 *
 * Rules (like the background speech queue, whisper-local.ts):
 *  - one proxy at a time on the whole server (queue `proxy-asset`, worker concurrency 1, and one runner per process);
 *  - low priority: ffmpeg at nice 19 and the idle I/O class;
 *  - a person goes first: while an interactive job waits (a montage build, captions — the PRIORITY key), a proxy does not START, and a
 *    running one is PAUSED (SIGSTOP; resumed with SIGCONT when the person is served — nothing decoded so far is lost). After
 *    `PREWARM.maxYieldMs` of yielding in a row it goes on anyway (never starved);
 *  - a one-off backfill of the last 14 days' videos at worker start, newest first, within the proxy cache's size cap.
 */
import type { ChildProcess } from "node:child_process";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { cachedProxy, ensureProxy, PROXY, proxyDir, proxyKey } from "./proxy";

export const PREWARM = {
  /** how often a waiting / running proxy looks whether a person is waiting */
  pollMs: 2000,
  /** a proxy yields at most this long in a row, then runs anyway (at nice 19) */
  maxYieldMs: 10 * 60_000,
  /** a proxy of a long 4K file at low priority on a busy 2-core server: hours, not the build's 20 min */
  timeoutMs: 3 * 3600_000,
  /** backfill: videos of the last N days */
  days: 14,
  /** backfill fills the cache only up to this share of its size cap (room for the builds' own proxies) */
  budgetShare: 0.8,
  /** estimated proxy size per second of video (1080×1920 H.264 crf 20 superfast + AAC) */
  bytesPerSec: 1.2 * 1024 ** 2,
  /** a source whose longer side is at most this is never proxied (proxySize: scale ≥ 0.75) */
  smallSide: 2560,
  dedupeSeconds: 6 * 3600,
} as const;

export type PrewarmState = "waiting" | "running" | "paused" | "resumed" | "done";
type Busy = () => boolean | Promise<boolean>;

const sleep = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));

/**
 * One low-priority job at a time in this process; it waits while `busy()` before it starts and is paused (SIGSTOP of the process it
 * reports through `onProcess`) while `busy()` during the run, resumed (SIGCONT) after. Yielding stops after `maxYieldMs` in a row.
 */
export class LowPriorityRunner {
  private chain: Promise<unknown> = Promise.resolve();
  constructor(private busy: Busy, private o: { pollMs?: number; maxYieldMs?: number; onState?: (s: PrewarmState, tag?: string) => void } = {}) {}

  run<T>(job: (ctl: { onProcess: (p: ChildProcess | null) => void }) => Promise<T>, tag?: string): Promise<T> {
    const next = this.chain.then(() => this.one(job, tag));
    this.chain = next.catch(() => undefined);
    return next;
  }

  private async isBusy(): Promise<boolean> {
    try { return await this.busy(); } catch { return false; } // a failed check never blocks the background for ever
  }

  private async one<T>(job: (ctl: { onProcess: (p: ChildProcess | null) => void }) => Promise<T>, tag?: string): Promise<T> {
    const poll = this.o.pollMs ?? PREWARM.pollMs, maxYield = this.o.maxYieldMs ?? PREWARM.maxYieldMs;
    // 1. do not start while a person waits (at most maxYield in a row)
    let yieldFrom: number | null = null;
    while (await this.isBusy()) {
      yieldFrom ??= Date.now();
      if (Date.now() - yieldFrom >= maxYield) break;
      this.o.onState?.("waiting", tag);
      await sleep(poll);
    }
    this.o.onState?.("running", tag);
    // 2. run; pause the process while a person waits
    let proc: ChildProcess | null = null, paused = false, pausedFrom = 0, stopped = false;
    const setPaused = (on: boolean) => {
      if (!proc || proc.exitCode !== null || paused === on) return;
      try { proc.kill(on ? "SIGSTOP" : "SIGCONT"); paused = on; pausedFrom = on ? Date.now() : 0; this.o.onState?.(on ? "paused" : "resumed", tag); } catch { /* gone */ }
    };
    const watch = (async () => {
      let checking = false;
      while (!stopped) {
        await sleep(poll);
        if (stopped || checking) continue;
        checking = true;
        try {
          const busy = await this.isBusy();
          if (busy && !paused && proc) setPaused(true);
          else if (paused && (!busy || Date.now() - pausedFrom >= maxYield)) setPaused(false);
        } finally { checking = false; }
      }
    })();
    try {
      return await job({ onProcess: (p) => { if (!p && paused) paused = false; proc = p; } });
    } finally {
      stopped = true;
      if (paused) setPaused(false);
      await watch;
      this.o.onState?.("done", tag);
    }
  }
}

/** A person is waiting somewhere on the server (a montage build, captions): the whisper PRIORITY key is held, in any process. */
export async function interactiveBusy(): Promise<boolean> {
  const wl = await import("./whisper-local");
  if (wl.localInteractiveWaiting()) return true;
  if (process.env.WHISPER_NO_DB_LOCK === "1") return false;
  const { db } = await import("@/lib/db");
  return db().transaction((tx) => wl.interactiveWaiting(tx));
}

let runner: LowPriorityRunner | null = null;
const theRunner = () => (runner ??= new LowPriorityRunner(interactiveBusy, { onState: (s, tag) => { if (s !== "running" && s !== "done") console.log(`[proxy-prewarm] ${tag ?? ""} ${s}`); } }));

/** Could this video need a proxy? From the stored size (unknown → yes: the proxy step probes it). Pure. */
export function mayNeedProxy(a: { kind: string; width?: number | null; height?: number | null }): boolean {
  if (a.kind !== "video") return false;
  if (!a.width || !a.height) return true;
  return Math.max(a.width, a.height) > PREWARM.smallSide;
}

export type PrewarmOutcome = "skip" | "small" | "cached" | "made" | "failed";

/** The job of queue `proxy-asset`: the proxy of one pool video, at low priority (see the file header). */
export async function prewarmAssetProxy(assetId: string, o: { runner?: LowPriorityRunner; dir?: string } = {}): Promise<PrewarmOutcome> {
  const { getAsset } = await import("@/lib/assets");
  const a = await getAsset(assetId);
  if (!a || a.deletedAt || !mayNeedProxy(a) || a.source === "system") return "skip";
  if (await cachedProxy(a.id, a.bytes, o.dir)) return "cached";
  const t0 = Date.now();
  const tmp = await mkdtemp(path.join(tmpdir(), "prewarm-"));
  try {
    const { objectToFile } = await import("@/lib/storage");
    const w = await (o.runner ?? theRunner()).run((ctl) => ensureProxy({
      assetId: a.id, bytes: a.bytes, dir: o.dir, via: "prewarm",
      getSource: () => objectToFile(a.storageKey, tmp),
      run: { lowPriority: true, onProcess: ctl.onProcess, timeoutMs: PREWARM.timeoutMs },
      log: (l) => console.log(`[proxy-prewarm] ${a.id}: ${l}`),
    }), a.id);
    if (!w.proxied) return "small";
    if (!w.cached) console.log(`[proxy-prewarm] ${a.id}: ready in ${((Date.now() - t0) / 1000).toFixed(0)} s (with waits)`);
    return w.cached ? "cached" : "made";
  } catch (e) {
    console.error(`[proxy-prewarm] ${a.id}: failed — ${(e as Error).message.slice(0, 200)}`);
    return "failed";
  } finally { await rm(tmp, { recursive: true, force: true }).catch(() => undefined); }
}

/** Queues the proxy of one video (one job per asset). Never throws: a missed prewarm only means the build reads the source. */
export async function queueProxyPrewarm(a: { id: string; kind: string; width?: number | null; height?: number | null }): Promise<boolean> {
  if (!mayNeedProxy(a)) return false;
  try { proxyKey(a.id, 0); } catch { return false; }
  try {
    const { enqueue, Q } = await import("@/lib/queue");
    return !!(await enqueue(Q.proxyAsset, { assetId: a.id }, { singletonKey: `proxy:${a.id}`, singletonSeconds: PREWARM.dedupeSeconds }));
  } catch (e) { console.error("[proxy-prewarm] queue", (e as Error).message); return false; }
}

/** Bytes of the proxies in the cache now. */
export async function proxyCacheBytes(dir = proxyDir()): Promise<number> {
  let n = 0;
  for (const f of await readdir(dir).catch(() => [] as string[])) if (/\.(mp4|stills\.json)$/u.test(f) && !f.includes(".tmp-")) n += (await stat(path.join(dir, f)).catch(() => null))?.size ?? 0;
  return n;
}

/**
 * Which of these videos the backfill queues: newest first, not proxied yet, while the estimated sizes fit into `budget` bytes. Pure.
 */
export function backfillPlan(rows: ReadonlyArray<{ id: string; kind: string; width: number | null; height: number | null; durationSec: number | null; createdAt: Date }>, ready: ReadonlySet<string>, budget: number): string[] {
  const out: string[] = [];
  let left = budget;
  for (const r of [...rows].sort((x, y) => y.createdAt.getTime() - x.createdAt.getTime())) {
    if (ready.has(r.id) || !mayNeedProxy(r)) continue;
    const est = Math.max(1, r.durationSec ?? 60) * PREWARM.bytesPerSec;
    if (est > left) break;
    left -= est;
    out.push(r.id);
  }
  return out;
}

/** One-off at worker start: the proxies of the last `days` days' pool videos, queued at low priority, within the cache size cap. */
export async function backfillProxies(o: { days?: number; now?: Date; dir?: string } = {}): Promise<number> {
  const { and, eq, gte, isNull, ne } = await import("drizzle-orm");
  const { db, schema } = await import("@/lib/db");
  const A = schema.assets, M = schema.materialItems;
  const since = new Date((o.now ?? new Date()).getTime() - (o.days ?? PREWARM.days) * 86_400_000);
  const rows = await db().select({ id: A.id, kind: A.kind, width: A.width, height: A.height, durationSec: A.durationSec, createdAt: A.createdAt, bytes: A.bytes })
    .from(A).innerJoin(M, eq(M.assetId, A.id))
    .where(and(eq(A.kind, "video"), isNull(A.deletedAt), isNull(M.deletedAt), ne(A.source, "system"), gte(A.createdAt, since)));
  const ready = new Set<string>();
  for (const r of rows) if (await cachedProxy(r.id, r.bytes, o.dir)) ready.add(r.id);
  const budget = PROXY.maxBytes * PREWARM.budgetShare - (await proxyCacheBytes(o.dir));
  const ids = backfillPlan(rows, ready, budget);
  let n = 0;
  for (const id of ids) if (await queueProxyPrewarm({ id, kind: "video" })) n++;
  return n;
}
