/**
 * Where the editor gets the video from (owner 10.12: a server-built reel opened on «Ищу видеофайл на этом компьютере…» and the automatic
 * montage waited there until a page reload). The copy in this browser (IndexedDB) is only a shortcut: it can hang (a laptop woken from
 * sleep, Safari's IndexedDB), so it is never waited for more than ~2 s when the server has the file — the server download starts at once,
 * in parallel. Every 8 MB part of the download has its own time limit and retries, and a part that hangs across a sleep is restarted as
 * soon as the page is visible again / the network is back. Pure apart from the injected `fetch`, the lookup and the wake events.
 */

export const SOURCE_LOAD = {
  /** the local copy is waited for at most this long when the server has the file */
  localTimeoutMs: 2000,
  /** … and this long when it does not (then the person picks the file) */
  localOnlyTimeoutMs: 8000,
  partBytes: 8 * 1024 * 1024,
  /** one 8 MB part: a slow phone network still makes it, a request frozen by a sleep does not wait forever */
  partTimeoutMs: 90_000,
  attempts: 4,
  /** a wake-up restarts a part that has been running at least this long */
  nudgeAfterMs: 5000,
} as const;

/** `p`, or `fallback` after `ms` (a hanging promise never blocks the caller). */
export function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const t = setTimeout(() => resolve(fallback), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, () => { clearTimeout(t); resolve(fallback); });
  });
}

type FetchLike = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ status: number; headers: { get(name: string): string | null }; blob(): Promise<Blob>; text?(): Promise<string> }>;

/** Subscribes `cb` to «the page is back» (visible again after a sleep, the network is back); returns the unsubscribe. */
export type WakeSource = (cb: () => void) => () => void;

/** The browser's wake events: `visibilitychange` → visible, `online`, `focus`. */
export const browserWake: WakeSource = (cb) => {
  if (typeof window === "undefined") return () => undefined;
  const onVis = () => { if (document.visibilityState === "visible") cb(); };
  document.addEventListener("visibilitychange", onVis);
  window.addEventListener("online", cb);
  window.addEventListener("focus", cb);
  return () => { document.removeEventListener("visibilitychange", onVis); window.removeEventListener("online", cb); window.removeEventListener("focus", cb); };
};

/** How far the background download of the server copy is: bytes so far, the size once known, and whether it waits for the network. */
export type DownloadProgress = { loaded: number; total: number | null; retrying: boolean };

/** Percent of the download (null while the size is unknown), never 100 before the last byte. */
export function downloadPercent(p: Pick<DownloadProgress, "loaded" | "total"> | null | undefined): number | null {
  if (!p || !p.total || p.total <= 0) return null;
  return p.loaded >= p.total ? 100 : Math.min(99, Math.floor((p.loaded / p.total) * 100));
}

/** Status codes worth asking again (a server restart, a proxy hiccup, rate limits); anything else is an answer. */
const retryable = (status: number) => status >= 500 || status === 408 || status === 429;

/**
 * The source file from the panel in 8 MB range requests (one long download of a big video was cut off now and then): each part has a time
 * limit and up to `attempts` tries with a short pause; a wake-up restarts a part that hangs. null = not available (no access, no range).
 * `persistent` (owner 12.12, the background download of a server project): the network failing is never the end — after `attempts`
 * failed tries the download waits (a growing pause up to `maxWaitMs`, or the page waking up / the network coming back) and resumes at
 * the same byte; the parts already here are kept. Only an answer of the server (410 gone, 403/404…) or `signal` stops it.
 */
export async function fetchInParts(url: string, o: { signal?: AbortSignal; fetchImpl?: FetchLike; wake?: WakeSource; partBytes?: number; partTimeoutMs?: number; attempts?: number; pauseMs?: number;
  /** the server says the file is gone (410, owner 12.12: a lost pool original) — its human text, then null */
  onGone?: (message: string) => void;
  /** after every part (and while waiting for the network: `retrying: true`) */
  onProgress?: (p: DownloadProgress) => void;
  /** the server answered with something that is not the file (403, 404, 416…): its status, then null */
  onFail?: (status: number) => void;
  persistent?: boolean;
  /** the longest pause between rounds of a persistent download */
  maxWaitMs?: number } = {}): Promise<Blob | null> {
  const doFetch = o.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const part = o.partBytes ?? SOURCE_LOAD.partBytes;
  const parts: Blob[] = [];
  let type = "video/mp4", size = Infinity, loaded = 0;
  let current: { ac: AbortController; since: number } | null = null;
  let resting: (() => void) | null = null;
  const off = o.wake?.(() => {
    if (current && Date.now() - current.since >= SOURCE_LOAD.nudgeAfterMs) current.ac.abort(new Error("WAKE"));
    resting?.();
  }) ?? (() => undefined);
  const progress = (retrying: boolean) => o.onProgress?.({ loaded, total: Number.isFinite(size) ? size : null, retrying });
  /** a pause that ends early on a wake-up or the outer abort */
  const rest = (ms: number) => new Promise<void>((done) => {
    const finish = () => { clearTimeout(t); resting = null; o.signal?.removeEventListener("abort", finish); done(); };
    const t = setTimeout(finish, ms);
    resting = finish;
    o.signal?.addEventListener("abort", finish, { once: true });
  });
  try {
    for (let start = 0; start < size; start += part) {
      let ok = false;
      for (let round = 0; !ok; round++) {
        if (round) {
          // persistent: the network is down / the laptop sleeps — wait, then the same part again (the parts so far are kept)
          if (!o.persistent) return null;
          progress(true);
          await rest(Math.min(o.maxWaitMs ?? 30_000, (o.pauseMs ?? 500) * 4 * 2 ** Math.min(round, 6)));
        }
        for (let attempt = 0; attempt < (o.attempts ?? SOURCE_LOAD.attempts) && !ok; attempt++) {
          if (o.signal?.aborted) return null;
          if (attempt) await new Promise((r) => setTimeout(r, Math.min(4000, (o.pauseMs ?? 500) * attempt)));
          const ac = new AbortController();
          const onOuter = () => ac.abort(new Error("ABORTED"));
          o.signal?.addEventListener("abort", onOuter, { once: true });
          const timer = setTimeout(() => ac.abort(new Error("TIMEOUT")), o.partTimeoutMs ?? SOURCE_LOAD.partTimeoutMs);
          current = { ac, since: Date.now() };
          try {
            const r = await doFetch(url, { headers: { range: `bytes=${start}-${start + part - 1}` }, signal: ac.signal });
            if (r.status === 200) { // the server ignored the range: the whole file came
              const whole = await r.blob();
              loaded = whole.size; size = whole.size; progress(false);
              return whole;
            }
            if (r.status === 410) {
              let msg = "";
              try { msg = (JSON.parse((await r.text?.()) ?? "{}") as { error?: string }).error ?? ""; } catch { /* no body */ }
              o.onGone?.(msg);
              return null;
            }
            if (retryable(r.status)) throw new Error(`HTTP ${r.status}`);
            if (r.status !== 206) { o.onFail?.(r.status); return null; }
            const total = Number(/\/(\d+)$/u.exec(r.headers.get("content-range") ?? "")?.[1]);
            if (Number.isFinite(total)) size = total;
            type = r.headers.get("content-type") ?? type;
            const b = await r.blob();
            parts.push(b); loaded += b.size;
            ok = true;
            progress(false);
          } catch { /* timed out, woke up, network, a 5xx: this part again */ }
          finally { clearTimeout(timer); o.signal?.removeEventListener("abort", onOuter); current = null; }
        }
        if (o.signal?.aborted) return null;
      }
      if (size === Infinity) break;
    }
    return new Blob(parts, { type });
  } finally { off(); }
}

/**
 * How the editor gets the video of a project (owner 12.12: a server-built reel ended on «Подключить файл» after a slow 197 MB download).
 * With a server copy (`?source=`, the project's pool video): the player streams the server address at once (range requests, the browser
 * buffers as it plays), the whole file downloads in the background for the steps that need it (sound, speech, frames, export), and the
 * copy in this browser is only a ≤2 s shortcut. «Подключить файл» exists only for a project with no server copy.
 */
export type SourcePlan = { stream: string | null; localWaitMs: number; mayPickFile: boolean };
export function sourcePlan(sourceUrl: string | null | undefined): SourcePlan {
  const stream = sourceUrl || null;
  return { stream, localWaitMs: stream ? SOURCE_LOAD.localTimeoutMs : SOURCE_LOAD.localOnlyTimeoutMs, mayPickFile: !stream };
}

/** An abort or a time limit (DOMException AbortError / TimeoutError): not an answer about the file. */
export function isAbortLike(e: unknown): boolean {
  const n = (e as { name?: string } | null | undefined)?.name;
  return n === "AbortError" || n === "TimeoutError";
}

/**
 * What a failed read of the source means (owner 12.12: the realise screen opened the editor and the player said «Действие отменено.
 * Нажмите ещё раз… [Загрузить снова]»; the button then loaded fine). `stopped` = the editor itself stopped it (the effect ran again —
 * StrictMode, the source id arriving after the first render, a route change): nothing to show. Any other abort or time limit (a tab in the
 * background defers loading a video's metadata, a read cut short) is not an answer about the file: read again, silently. Only a real
 * answer (the browser cannot open the file, there is no video in it) is a failure for the retry card.
 */
export function sourceReadFailure(e: unknown, stopped: boolean): "stop" | "retry" | "fail" {
  if (stopped) return "stop";
  return isAbortLike(e) ? "retry" : "fail";
}

/** A read that kept timing out while the page was visible: a human text, never «Действие отменено». */
export class SourceSlowError extends Error {
  constructor(message: string) { super(message); this.name = "SourceSlowError"; }
}

/**
 * Reads the source (`probe`: the video's metadata) with a time limit per try. An abort the editor caused (`signal`) → null, silently; an
 * abort / time limit it did not cause → the same read again (a try that failed while the page was hidden does not count, the next one waits
 * for the page to wake); a real error is thrown as it is; `attempts` visible tries that all time out → SourceSlowError(`slowMessage`).
 */
export async function readSource<T>(probe: (signal: AbortSignal) => Promise<T>, o: { signal?: AbortSignal; wake?: WakeSource; isHidden?: () => boolean;
  timeoutMs?: number; attempts?: number; pauseMs?: number; slowMessage?: string } = {}): Promise<T | null> {
  const hidden = o.isHidden ?? (() => typeof document !== "undefined" && document.visibilityState === "hidden");
  for (let tries = 0; ;) {
    if (o.signal?.aborted) return null;
    const ac = new AbortController();
    const onOuter = () => ac.abort();
    o.signal?.addEventListener("abort", onOuter, { once: true });
    const timer = setTimeout(() => ac.abort(), o.timeoutMs ?? 20_000);
    try {
      return await probe(ac.signal);
    } catch (e) {
      const what = sourceReadFailure(e, !!o.signal?.aborted);
      if (what === "stop") return null;
      if (what === "fail") throw e;
      const wasHidden = hidden();
      if (!wasHidden && ++tries >= (o.attempts ?? 3)) throw new SourceSlowError(o.slowMessage ?? "slow");
      // a pause (or, hidden, until the page is back) that ends early on a wake-up or the editor's own abort
      await new Promise<void>((done) => {
        let off: () => void = () => undefined;
        const finish = () => { clearTimeout(t); off(); o.signal?.removeEventListener("abort", finish); done(); };
        const t = setTimeout(finish, wasHidden && o.wake ? 60_000 : (o.pauseMs ?? 1000));
        off = o.wake?.(finish) ?? off;
        o.signal?.addEventListener("abort", finish, { once: true });
      });
    } finally { clearTimeout(timer); o.signal?.removeEventListener("abort", onOuter); }
  }
}

/** The editor's source states: `gone` = the server says the file is lost (410), `failed` = the server copy cannot be opened right now. */
export type SourceFileState = "loading" | "missing" | "ready" | "mismatch" | "gone" | "failed";
/** What the frame shows instead of the player. A server project never lands on the file picker (`pick`). */
export type SourceScreen = "player" | "finding" | "opening" | "pick" | "mismatch" | "gone" | "failed";
export function sourceScreen(s: { server: boolean; state: SourceFileState }): SourceScreen {
  if (s.state === "ready") return "player";
  if (s.state === "gone") return "gone";
  if (s.server) return s.state === "failed" ? "failed" : s.state === "mismatch" ? "mismatch" : "opening";
  if (s.state === "loading") return "finding";
  if (s.state === "mismatch") return "mismatch";
  return "pick";
}

/**
 * The video of an editor project: the server copy (`server`, a pool video / the build's draft) starts downloading at once; the copy in this
 * browser (`local`) wins only if it answers within `localTimeoutMs` (then the download stops). Without a server copy the local lookup gets
 * `localOnlyTimeoutMs`, then null (the person picks the file). Never hangs on the local lookup.
 */
export async function loadSource(o: {
  local: () => Promise<File | null>;
  server: ((signal: AbortSignal) => Promise<Blob | null>) | null;
  signal?: AbortSignal;
  localTimeoutMs?: number;
  localOnlyTimeoutMs?: number;
}): Promise<{ blob: Blob; from: "local" | "server" } | null> {
  const ac = new AbortController();
  const onOuter = () => ac.abort();
  o.signal?.addEventListener("abort", onOuter, { once: true });
  try {
    const download = o.server ? o.server(ac.signal).catch(() => null) : null;
    const local = await withTimeout(o.local().catch(() => null), download ? (o.localTimeoutMs ?? SOURCE_LOAD.localTimeoutMs) : (o.localOnlyTimeoutMs ?? SOURCE_LOAD.localOnlyTimeoutMs), null);
    if (local) { ac.abort(); return { blob: local, from: "local" }; }
    if (!download) return null;
    const blob = await download;
    return blob ? { blob, from: "server" } : null;
  } finally { o.signal?.removeEventListener("abort", onOuter); }
}
