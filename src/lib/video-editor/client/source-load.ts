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

/**
 * The source file from the panel in 8 MB range requests (one long download of a big video was cut off now and then): each part has a time
 * limit and up to `attempts` tries with a short pause; a wake-up restarts a part that hangs. null = not available (no access, no range).
 */
export async function fetchInParts(url: string, o: { signal?: AbortSignal; fetchImpl?: FetchLike; wake?: WakeSource; partBytes?: number; partTimeoutMs?: number; attempts?: number; pauseMs?: number;
  /** the server says the file is gone (410, owner 12.12: a lost pool original) — its human text, then null */
  onGone?: (message: string) => void } = {}): Promise<Blob | null> {
  const doFetch = o.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const part = o.partBytes ?? SOURCE_LOAD.partBytes;
  const parts: Blob[] = [];
  let type = "video/mp4", size = Infinity;
  let current: { ac: AbortController; since: number } | null = null;
  const off = o.wake?.(() => { if (current && Date.now() - current.since >= SOURCE_LOAD.nudgeAfterMs) current.ac.abort(new Error("WAKE")); }) ?? (() => undefined);
  try {
    for (let start = 0; start < size; start += part) {
      let ok = false;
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
          if (r.status === 200) return await r.blob(); // the server ignored the range: the whole file came
          if (r.status === 410) {
            let msg = "";
            try { msg = (JSON.parse((await r.text?.()) ?? "{}") as { error?: string }).error ?? ""; } catch { /* no body */ }
            o.onGone?.(msg);
            return null;
          }
          if (r.status !== 206) return null;
          const total = Number(/\/(\d+)$/u.exec(r.headers.get("content-range") ?? "")?.[1]);
          if (Number.isFinite(total)) size = total;
          type = r.headers.get("content-type") ?? type;
          parts.push(await r.blob());
          ok = true;
        } catch { /* timed out, woke up, network: this part again */ }
        finally { clearTimeout(timer); o.signal?.removeEventListener("abort", onOuter); current = null; }
      }
      if (!ok) return null;
      if (size === Infinity) break;
    }
    return new Blob(parts, { type });
  } finally { off(); }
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
