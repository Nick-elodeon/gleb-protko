/**
 * Working copies of big sources (owner 10.12, live Polar build: main IMG_2454 19 s + 5 b-roll, all iPhone 4K 2160×3840 HEVC — 9 min for a
 * 13 s reel). Every step decoded the 4K original again: ~24 stills per clip (one ffmpeg per still), every piece of the cut, every b-roll
 * clip. Now a 4K source is decoded ONCE into a render-ready proxy (1080×1920 H.264, short GOP, sound kept) and everything after that —
 * stills, speech sound, the pieces, the b-roll clips — reads the proxy. Proxies are kept on the storage volume (web and worker share it),
 * keyed by asset id + size, reused by later builds and by the editor's «Свой материал», and removed by age / total size.
 *
 * A source that is already small (≤ ~1.33× the output in pixels per side: a 1080p phone video, a landscape 4K that the vertical crop needs
 * almost whole) is used as it is — a proxy would cost a decode and save nothing.
 */
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { probe, type Probe } from "@/lib/video";

export const PROXY = {
  /** the output frame the montage renders: a proxy is the source scaled so that it still covers it */
  outW: 1080,
  outH: 1920,
  /** a source whose scale to the output is above this is used as it is (the proxy would save < ~45 % of the pixels) */
  minGain: 0.75,
  preset: "superfast",
  crf: 20,
  /** short GOP: a piece / a still / a b-roll window seeks to its frame decoding ≤ 0.5 s of the proxy */
  gop: 15,
  fps: 30,
  /** removed when not used for this long */
  maxAgeMs: 7 * 24 * 3600_000,
  /** all proxies together: the oldest go first above this */
  maxBytes: 5 * 1024 ** 3, // small Lightsail disk: keep the proxy cache modest
  sweepEveryMs: 3600_000,
} as const;

/** Where proxies live: VIDEO_PROXY_DIR, else `.cache/proxies` inside the storage volume (never served: /api/files serves img|vid|aud|out only). */
export function proxyDir(): string {
  return process.env.VIDEO_PROXY_DIR || path.join(path.resolve(process.env.STORAGE_LOCAL_DIR || "./storage"), ".cache", "proxies");
}

/** The cache key of a source: its asset id and its size (a replaced file of the same id gets a new proxy). Pure. */
export function proxyKey(assetId: string, bytes: number | null | undefined): string {
  if (!/^[0-9a-zA-Z-]{8,64}$/u.test(assetId)) throw new Error("bad asset id");
  return `${assetId}-${Math.max(0, Math.round(bytes ?? 0))}`;
}

/** The proxy frame for a source of w×h (display orientation), or null when the source is used as it is. Pure. */
export function proxySize(w: number, h: number): { w: number; h: number } | null {
  if (!(w > 0 && h > 0)) return null;
  const f = Math.max(PROXY.outW / w, PROXY.outH / h);
  if (f >= PROXY.minGain) return null;
  const even = (x: number) => Math.max(2, Math.round(x / 2) * 2);
  return { w: even(w * f), h: even(h * f) };
}

/** A file the montage works with: the proxy (or the source itself when it is small), its probe and the source's own size. */
export type WorkFile = {
  file: string;
  /** of `file` (duration, sound) — with the SOURCE's width / height (what the director is told) */
  probe: Probe;
  proxied: boolean;
  /** found ready (no decode of the source now) */
  cached: boolean;
  /** time spent getting it now, ms */
  ms: number;
};

type Meta = { source: Probe; proxy: Probe; at: string; ms: number };

function ffmpeg(args: string[], signal?: AbortSignal, timeoutMs = 20 * 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new Error("ABORTED")); return; }
    const p = spawn("ffmpeg", ["-hide_banner", "-nostdin", ...args], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    const kill = () => { try { p.kill("SIGKILL"); } catch { /* gone */ } };
    const onAbort = () => kill();
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(kill, timeoutMs);
    p.stderr.on("data", (d: Buffer) => { err = (err + d.toString()).slice(-200_000); });
    p.on("error", (e) => { clearTimeout(timer); signal?.removeEventListener("abort", onAbort); reject(e); });
    p.on("close", (code) => {
      clearTimeout(timer); signal?.removeEventListener("abort", onAbort);
      if (signal?.aborted) reject(new Error("ABORTED"));
      else if (code === 0) resolve(err);
      else reject(new Error(`ffmpeg ${code}: ${err.slice(-600)}`));
    });
  });
}

/** The ffmpeg arguments of a proxy (exported for the tests). */
export function proxyArgs(src: string, out: string, size: { w: number; h: number }): string[] {
  return ["-loglevel", "error", "-y", "-i", src, "-map", "0:v:0", "-map", "0:a:0?",
    "-vf", `scale=${size.w}:${size.h}:flags=fast_bilinear,fps=${PROXY.fps},setsar=1,format=yuv420p`,
    "-c:v", "libx264", "-preset", PROXY.preset, "-crf", String(PROXY.crf), "-g", String(PROXY.gop), "-keyint_min", String(PROXY.gop),
    "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-ac", "2", "-movflags", "+faststart", out];
}

const inflight = new Map<string, Promise<WorkFile>>();
let lastSweep = 0;

async function readMeta(file: string): Promise<Meta | null> {
  try { const m = JSON.parse(await readFile(file, "utf8")) as Meta; return m?.proxy && m?.source ? m : null; } catch { return null; }
}

/** A ready proxy of this source, or null (never makes one). Touches it, so a used proxy is not swept. */
export async function cachedProxy(assetId: string, bytes: number | null | undefined, dir = proxyDir()): Promise<WorkFile | null> {
  let key: string;
  try { key = proxyKey(assetId, bytes); } catch { return null; }
  const file = path.join(dir, `${key}.mp4`);
  const meta = await readMeta(path.join(dir, `${key}.json`));
  if (!meta) return null;
  const st = await stat(file).catch(() => null);
  if (!st || st.size < 1024) return null;
  const now = new Date();
  await utimes(file, now, now).catch(() => undefined);
  return { file, probe: { ...meta.proxy, width: meta.source.width, height: meta.source.height, rotation: meta.source.rotation }, proxied: true, cached: true, ms: 0 };
}

/**
 * The work file of a source: a ready proxy → it; else the source (`getSource`: the local stored file or a download into the build's
 * folder) and, when it is big, a proxy made from it now (one decode) and kept. Two callers of the same source share one run.
 */
export async function ensureProxy(o: { assetId: string; bytes: number | null | undefined; getSource: () => Promise<string>; signal?: AbortSignal; dir?: string; log?: (l: string) => void }): Promise<WorkFile> {
  const dir = o.dir ?? proxyDir();
  const key = proxyKey(o.assetId, o.bytes);
  const ready = await cachedProxy(o.assetId, o.bytes, dir);
  if (ready) return ready;
  const running = inflight.get(key);
  if (running) return running;
  const job = (async (): Promise<WorkFile> => {
    const t0 = Date.now();
    const src = await o.getSource();
    const sp = await probe(src);
    const size = proxySize(sp.width, sp.height);
    if (!size) return { file: src, probe: sp, proxied: false, cached: false, ms: Date.now() - t0 };
    await mkdir(dir, { recursive: true });
    const final = path.join(dir, `${key}.mp4`);
    const tmp = path.join(dir, `${key}.tmp-${randomUUID()}.mp4`);
    try {
      await ffmpeg(proxyArgs(src, tmp, size), o.signal);
      const pp = await probe(tmp);
      const ms = Date.now() - t0;
      await writeFile(path.join(dir, `${key}.json`), JSON.stringify({ source: sp, proxy: pp, at: new Date().toISOString(), ms } satisfies Meta));
      await rename(tmp, final);
      o.log?.(`proxy ${sp.width}×${sp.height} ${sp.duration.toFixed(1)} s → ${size.w}×${size.h} in ${(ms / 1000).toFixed(1)} s`);
      void sweepProxies(dir).catch(() => undefined);
      return { file: final, probe: { ...pp, width: sp.width, height: sp.height, rotation: sp.rotation }, proxied: true, cached: false, ms };
    } catch (e) {
      await rm(tmp, { force: true }).catch(() => undefined);
      throw e;
    }
  })();
  inflight.set(key, job);
  try { return await job; } finally { inflight.delete(key); }
}

/**
 * Old proxies out: unused for `maxAgeMs`, then the oldest while all together are above `maxBytes`; leftover temp files after 1 h.
 * At most once per `sweepEveryMs` unless `force`. Returns the number of proxies removed.
 */
export async function sweepProxies(dir = proxyDir(), o: { force?: boolean; now?: number; maxAgeMs?: number; maxBytes?: number } = {}): Promise<number> {
  const now = o.now ?? Date.now();
  if (!o.force && now - lastSweep < PROXY.sweepEveryMs) return 0;
  lastSweep = now;
  const names = await readdir(dir).catch(() => [] as string[]);
  const items: Array<{ key: string; bytes: number; at: number }> = [];
  for (const n of names) {
    const p = path.join(dir, n);
    const st = await stat(p).catch(() => null);
    if (!st) continue;
    if (/\.tmp-/u.test(n)) { if (now - st.mtimeMs > 3600_000) await rm(p, { force: true }).catch(() => undefined); continue; }
    if (n.endsWith(".mp4")) items.push({ key: n.slice(0, -4), bytes: st.size, at: st.mtimeMs });
  }
  const drop = async (key: string) => { await rm(path.join(dir, `${key}.mp4`), { force: true }).catch(() => undefined); await rm(path.join(dir, `${key}.json`), { force: true }).catch(() => undefined); };
  let removed = 0;
  const maxAge = o.maxAgeMs ?? PROXY.maxAgeMs, maxBytes = o.maxBytes ?? PROXY.maxBytes;
  const keep: typeof items = [];
  for (const it of items) { if (now - it.at > maxAge) { await drop(it.key); removed++; } else keep.push(it); }
  keep.sort((a, b) => a.at - b.at);
  let total = keep.reduce((n, x) => n + x.bytes, 0);
  for (const it of keep) { if (total <= maxBytes) break; await drop(it.key); total -= it.bytes; removed++; }
  return removed;
}

// ------------------------------------------------------------------ stills

/** `n` evenly spaced times of a clip of `duration` s (the middle of each n-th). Pure. */
export function stillTimes(duration: number, n: number): number[] {
  const k = Math.max(1, Math.floor(n));
  return Array.from({ length: k }, (_, i) => +(((i + 0.5) * duration) / k).toFixed(2));
}

async function readStills(dir: string, prefix: string): Promise<Buffer[]> {
  const names = (await readdir(dir)).filter((n) => n.startsWith(prefix) && n.endsWith(".jpg")).sort();
  const out: Buffer[] = [];
  for (const n of names) { out.push(await readFile(path.join(dir, n))); await rm(path.join(dir, n), { force: true }).catch(() => undefined); }
  return out;
}

/**
 * `n` evenly spaced stills of a (proxy / small) file in ONE decode pass (was: one ffmpeg and one 4K seek per still): frame k is the one
 * nearest to (k + 0.5)·duration/n. Long side ≤ 540 px.
 */
export async function stillsOf(file: string, duration: number, n: number, work: string): Promise<Array<{ t: number; jpeg: Buffer }>> {
  const times = stillTimes(duration, n);
  const step = duration / times.length;
  const prefix = `st-${randomUUID().slice(0, 8)}-`;
  await ffmpeg(["-loglevel", "error", "-y", "-ss", (step / 2).toFixed(3), "-i", file, "-an",
    "-vf", `fps=${(1 / step).toFixed(6)},scale=540:540:force_original_aspect_ratio=decrease`, "-frames:v", String(times.length), "-q:v", "3",
    path.join(work, `${prefix}%03d.jpg`)]);
  const jpegs = await readStills(work, prefix);
  return jpegs.map((jpeg, i) => ({ t: times[i], jpeg }));
}

/** Key frames of a showinfo log: their times, in order. Pure. */
export function keyframeTimes(log: string): number[] {
  return [...log.matchAll(/\bpts_time:\s*(-?[\d.]+)/gu)].map((m) => Number(m[1])).filter((x) => Number.isFinite(x));
}

/** Of the key frames found, the ones nearest to `want` (each used once, in time order). Pure. */
export function pickNearest(found: readonly number[], want: readonly number[]): number[] {
  const used = new Set<number>();
  const out: number[] = [];
  for (const t of want) {
    let best = -1, bd = Infinity;
    found.forEach((f, i) => { const d = Math.abs(f - t); if (!used.has(i) && d < bd) { bd = d; best = i; } });
    if (best >= 0) { used.add(best); out.push(best); }
  }
  return out.sort((a, b) => a - b);
}

/**
 * Stills of a BIG source without a proxy yet (b-roll: its proxy is made later, while the director thinks): only key frames are decoded,
 * in one pass (iPhone HEVC: a key frame about every second), and the `n` nearest to even spacing are kept. Fewer than half of `n` key
 * frames → [] (the caller seeks instead).
 */
export async function keyframeStills(file: string, duration: number, n: number, work: string): Promise<Array<{ t: number; jpeg: Buffer }>> {
  const prefix = `kf-${randomUUID().slice(0, 8)}-`;
  const log = await ffmpeg(["-loglevel", "info", "-y", "-skip_frame", "nokey", "-i", file, "-an",
    "-vf", "scale=540:540:force_original_aspect_ratio=decrease,showinfo", "-fps_mode", "passthrough", "-q:v", "3", path.join(work, `${prefix}%04d.jpg`)]);
  const jpegs = await readStills(work, prefix);
  const times = keyframeTimes(log).slice(0, jpegs.length);
  if (times.length < Math.ceil(n / 2) || times.length !== jpegs.length) return [];
  return pickNearest(times, stillTimes(duration, n)).map((i) => ({ t: +times[i].toFixed(2), jpeg: jpegs[i] }));
}

// ------------------------------------------------------------------ the cut in one pass

export const OUT_VF = `scale=${PROXY.outW}:${PROXY.outH}:force_original_aspect_ratio=increase,crop=${PROXY.outW}:${PROXY.outH},fps=30,setsar=1,format=yuv420p`;

/**
 * The ffmpeg arguments that cut every piece of `file` and join them in ONE run (concat filter; was one render per piece + a concat):
 * each piece is its own seeked input, scaled to 1080×1920 30 fps, its sound (or silence) at 48 kHz stereo. Draft quality: veryfast. Pure.
 */
export function cutArgs(file: string, hasAudio: boolean, pieces: ReadonlyArray<{ start: number; end: number }>, out: string, crf = 23): string[] {
  const inputs: string[] = [];
  const chains: string[] = [];
  const pairs: string[] = [];
  pieces.forEach((p, i) => {
    const len = Math.max(0.05, p.end - p.start);
    inputs.push("-ss", p.start.toFixed(3), "-t", len.toFixed(3), "-i", file);
    chains.push(`[${i}:v:0]${OUT_VF}[v${i}]`);
    chains.push(hasAudio ? `[${i}:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=duration=${len.toFixed(3)}[a${i}]`
      : `anullsrc=r=48000:cl=stereo,atrim=duration=${len.toFixed(3)}[a${i}]`);
    pairs.push(`[v${i}][a${i}]`);
  });
  const graph = `${chains.join(";")};${pairs.join("")}concat=n=${pieces.length}:v=1:a=1[v][a]`;
  return ["-loglevel", "error", "-y", ...inputs, "-filter_complex", graph, "-map", "[v]", "-map", "[a]", "-threads", "2",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", String(crf), "-maxrate", "10M", "-bufsize", "20M", "-g", "60",
    "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2", "-movflags", "+faststart", out];
}

export async function renderCut(file: string, hasAudio: boolean, pieces: ReadonlyArray<{ start: number; end: number }>, out: string, crf = 23): Promise<void> {
  await ffmpeg(cutArgs(file, hasAudio, pieces, out, crf));
}

// ------------------------------------------------------------------ b-roll proxies while the director thinks

/**
 * Proxies made one at a time in the background (the director's AI call leaves the CPU idle for ~30 s): `want` keeps only the ones still
 * needed (a running unneeded one is stopped), `get` waits for one (starting it now if it was not queued).
 */
export class ProxyWarmer<K> {
  private queue: K[] = [];
  private running: { key: K; ac: AbortController } | null = null;
  private results = new Map<K, Promise<WorkFile>>();
  private settle = new Map<K, { ok: (w: WorkFile) => void; fail: (e: unknown) => void }>();
  constructor(private make: (key: K, signal: AbortSignal) => Promise<WorkFile>) {}

  add(keys: readonly K[]) {
    for (const k of keys) {
      if (this.results.has(k)) continue;
      this.results.set(k, new Promise<WorkFile>((ok, fail) => this.settle.set(k, { ok, fail })));
      // nobody waiting yet: a stopped or failed warm-up must not be an unhandled rejection
      this.results.get(k)!.catch(() => undefined);
      this.queue.push(k);
    }
    this.pump();
  }

  /** Only these are still needed: the others leave the queue, a running other one is stopped. */
  want(keys: readonly K[]) {
    const keep = new Set(keys);
    for (const k of this.queue.filter((x) => !keep.has(x))) this.cancel(k);
    this.queue = this.queue.filter((x) => keep.has(x));
    if (this.running && !keep.has(this.running.key)) this.running.ac.abort();
  }

  get(key: K): Promise<WorkFile> {
    if (!this.results.has(key)) this.add([key]);
    else if (this.queue.includes(key)) { this.queue = [key, ...this.queue.filter((x) => x !== key)]; this.pump(); }
    return this.results.get(key)!;
  }

  /** Stops everything (the build ended). */
  stop() { this.want([]); }

  private cancel(k: K) {
    const s = this.settle.get(k);
    this.settle.delete(k);
    this.results.delete(k);
    s?.fail(new Error("CANCELLED"));
  }

  private pump() {
    if (this.running || !this.queue.length) return;
    const key = this.queue.shift()!;
    const ac = new AbortController();
    this.running = { key, ac };
    void this.make(key, ac.signal).then(
      (w) => { this.settle.get(key)?.ok(w); this.settle.delete(key); },
      (e) => {
        const s = this.settle.get(key);
        this.settle.delete(key);
        // stopped because it was no longer needed: forgotten, a later `get` starts it again
        if (ac.signal.aborted) this.results.delete(key);
        s?.fail(e);
      },
    ).finally(() => { this.running = null; this.pump(); });
  }
}
