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
import { spawn, type ChildProcess } from "node:child_process";
import { setPriority } from "node:os";
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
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
  /** stills kept with a proxy (the AI's frames of later builds need no decode): about 2 per second, at most this many, 270×480 */
  stillsMax: 60,
  stillsEvery: 0.5,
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
  /** made in the background at upload (proxy-prewarm.ts), not by a build */
  prewarmed?: boolean;
};

type Meta = { source: Probe; proxy: Probe; at: string; ms: number; via?: "prewarm" | "build" };

/** How an ffmpeg run is started: low priority (nice 19, idle I/O) and a handle on the process (pause / resume by the prewarm queue). */
export type RunOpts = { lowPriority?: boolean; onProcess?: (p: ChildProcess | null) => void; timeoutMs?: number;
  /** the output time ffmpeg has written, seconds (its `-progress` lines; a long whole-video render shows a percent) */
  onTime?: (sec: number) => void };

function ffmpeg(args: string[], signal?: AbortSignal, timeoutMs = 20 * 60_000, run: RunOpts = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new Error("ABORTED")); return; }
    const p = spawn("ffmpeg", ["-hide_banner", "-nostdin", ...(run.onTime ? ["-progress", "pipe:2"] : []), ...args], { stdio: ["ignore", "ignore", "pipe"] });
    if (run.lowPriority && p.pid) {
      // background work: the CPU and the disk go to a person's build first (nice 19; idle I/O class where `ionice` exists)
      try { setPriority(p.pid, 19); } catch { /* not allowed: runs at normal priority */ }
      try { spawn("ionice", ["-c", "3", "-p", String(p.pid)], { stdio: "ignore" }).on("error", () => undefined); } catch { /* no ionice */ }
    }
    run.onProcess?.(p);
    p.on("close", () => run.onProcess?.(null));
    let err = "";
    const kill = () => { try { p.kill("SIGKILL"); } catch { /* gone */ } };
    const onAbort = () => kill();
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(kill, timeoutMs);
    p.stderr.on("data", (d: Buffer) => {
      let text = d.toString();
      if (run.onTime) {
        // `-progress` key=value lines: the time is reported, the lines stay out of the error text
        for (const m of text.matchAll(/^out_time_us=(\d+)$/gmu)) run.onTime(Number(m[1]) / 1e6);
        text = text.replace(/^[a-z_]+=[^\n]*\n?/gmu, "");
      }
      err = (err + text).slice(-200_000);
    });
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
  return ["-loglevel", "error", "-y", "-threads", "2", "-i", src, "-map", "0:v:0", "-map", "0:a:0?",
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
  return { file, probe: { ...meta.proxy, width: meta.source.width, height: meta.source.height, rotation: meta.source.rotation }, proxied: true, cached: true, ms: 0, ...(meta.via === "prewarm" ? { prewarmed: true } : {}) };
}

/** The stills kept with a ready proxy (made with it), or null. */
export async function cachedStills(assetId: string, bytes: number | null | undefined, dir = proxyDir()): Promise<Array<{ t: number; jpeg: Buffer }> | null> {
  let key: string;
  try { key = proxyKey(assetId, bytes); } catch { return null; }
  try {
    const raw = JSON.parse(await readFile(path.join(dir, `${key}.stills.json`), "utf8")) as Array<{ t: number; b64: string }>;
    const out = raw.filter((x) => Number.isFinite(x?.t) && typeof x?.b64 === "string").map((x) => ({ t: x.t, jpeg: Buffer.from(x.b64, "base64") }));
    return out.length ? out : null;
  } catch { return null; }
}

/** Of the kept stills, the ones nearest to `n` evenly spaced times (each used once, in time order). Pure. */
export function pickStills<T extends { t: number }>(kept: readonly T[], duration: number, n: number): T[] {
  return pickNearest(kept.map((k) => k.t), stillTimes(duration, n)).map((i) => kept[i]);
}

/** Stills of a fresh proxy, kept beside it: one pass over the 1080p file (cheap), so no later build decodes anything for the AI's frames. */
async function keepStills(file: string, duration: number, out: string, run?: RunOpts): Promise<void> {
  const n = Math.max(1, Math.min(PROXY.stillsMax, Math.round(duration / PROXY.stillsEvery)));
  const st = await stillsOf(file, duration, n, tmpdir(), "270:480", run);
  if (!st.length) return;
  const tmp = `${out}.tmp-${randomUUID()}`;
  await writeFile(tmp, JSON.stringify(st.map((x) => ({ t: x.t, b64: x.jpeg.toString("base64") }))));
  await rename(tmp, out);
}

/**
 * The work file of a source: a ready proxy → it; else the source (`getSource`: the local stored file or a download into the build's
 * folder) and, when it is big, a proxy made from it now (one decode) and kept. Two callers of the same source share one run.
 */
export async function ensureProxy(o: { assetId: string; bytes: number | null | undefined; getSource: () => Promise<string>; signal?: AbortSignal; dir?: string; log?: (l: string) => void; via?: "prewarm" | "build"; run?: RunOpts }): Promise<WorkFile> {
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
      await ffmpeg(proxyArgs(src, tmp, size), o.signal, o.run?.timeoutMs, o.run);
      const pp = await probe(tmp);
      await rename(tmp, final);
      // the AI's frames of every later build: kept now from the fresh proxy (a failure only costs a decode later)
      await keepStills(final, pp.duration, path.join(dir, `${key}.stills.json`), o.run).catch((e) => o.log?.(`proxy stills not kept — ${(e as Error).message.slice(0, 120)}`));
      const ms = Date.now() - t0;
      // the meta last: a proxy counts as ready only with it (a stopped run leaves no half file that looks ready)
      await writeFile(path.join(dir, `${key}.json`), JSON.stringify({ source: sp, proxy: pp, at: new Date().toISOString(), ms, via: o.via ?? "build" } satisfies Meta));
      o.log?.(`proxy ${sp.width}×${sp.height} ${sp.duration.toFixed(1)} s → ${size.w}×${size.h} in ${(ms / 1000).toFixed(1)} s`);
      void sweepProxies(dir).catch(() => undefined);
      return { file: final, probe: { ...pp, width: sp.width, height: sp.height, rotation: sp.rotation }, proxied: true, cached: false, ms, ...(o.via === "prewarm" ? { prewarmed: true } : {}) };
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
    if (n.endsWith(".mp4")) {
      const kept = await stat(path.join(dir, `${n.slice(0, -4)}.stills.json`)).catch(() => null);
      items.push({ key: n.slice(0, -4), bytes: st.size + (kept?.size ?? 0), at: st.mtimeMs });
    }
  }
  const drop = async (key: string) => { for (const ext of [".mp4", ".json", ".stills.json"]) await rm(path.join(dir, `${key}${ext}`), { force: true }).catch(() => undefined); };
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
export async function stillsOf(file: string, duration: number, n: number, work: string, box = "540:540", run?: RunOpts): Promise<Array<{ t: number; jpeg: Buffer }>> {
  const times = stillTimes(duration, n);
  const step = duration / times.length;
  const prefix = `st-${randomUUID().slice(0, 8)}-`;
  await ffmpeg(["-loglevel", "error", "-y", "-ss", (step / 2).toFixed(3), "-i", file, "-an",
    "-vf", `fps=${(1 / step).toFixed(6)},scale=${box}:force_original_aspect_ratio=decrease`, "-frames:v", String(times.length), "-q:v", "3",
    path.join(work, `${prefix}%03d.jpg`)], undefined, run?.timeoutMs, run);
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
 * The packet filter that lets through only the first key frame at or after each `step` s (0, step, 2·step, …): the decoder then sees only
 * the key frames the stills need, not every one (iPhone HEVC: a key frame about every second, ~0.15 s each to decode in 4K 10-bit, plus
 * ~0.5 s to start the decoder). Pure.
 */
export function keyPickExpr(step: number): string {
  const s = Math.max(0.05, step).toFixed(4);
  // ld(0): the next threshold; a kept key frame moves it to the next multiple of `step` after itself
  return `if(key*gte(pts*tb\\,ld(0))\\,st(0\\,(floor(pts*tb/${s})+1)*${s})*0\\,1)`;
}

function pipeRun(a: string[], b: string[], timeoutMs = 10 * 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const p1 = spawn("ffmpeg", ["-hide_banner", "-nostdin", ...a], { stdio: ["ignore", "pipe", "pipe"] });
    const p2 = spawn("ffmpeg", ["-hide_banner", "-nostdin", ...b], { stdio: ["pipe", "ignore", "pipe"] });
    let e1 = "", e2 = "", done = 0, failed: Error | null = null;
    const kill = () => { for (const p of [p1, p2]) { try { p.kill("SIGKILL"); } catch { /* gone */ } } };
    const timer = setTimeout(kill, timeoutMs);
    p1.stdout.pipe(p2.stdin);
    p2.stdin.on("error", () => undefined); // the reader ended first
    p1.stderr.on("data", (d: Buffer) => { e1 = (e1 + d.toString()).slice(-20_000); });
    p2.stderr.on("data", (d: Buffer) => { e2 = (e2 + d.toString()).slice(-200_000); });
    const end = (code: number | null, which: 1 | 2) => {
      if (code !== 0 && which === 2) failed = new Error(`ffmpeg ${code}: ${e2.slice(-600)}`);
      if (code !== 0 && which === 1 && !failed && code !== null) failed = new Error(`ffmpeg ${code}: ${e1.slice(-600)}`);
      if (++done < 2) return;
      clearTimeout(timer);
      if (failed) reject(failed); else resolve(e2);
    };
    p1.on("error", (e) => { failed = e; }); p2.on("error", (e) => { failed = e; });
    p1.on("close", (c) => end(c, 1)); p2.on("close", (c) => end(c, 2));
  });
}

async function keyPass(file: string, step: number | null, work: string): Promise<{ times: number[]; jpegs: Buffer[] }> {
  const prefix = `kf-${randomUUID().slice(0, 8)}-`;
  const outArgs = ["-an", "-vf", "scale=540:540:force_original_aspect_ratio=decrease:flags=fast_bilinear,showinfo", "-fps_mode", "passthrough", "-q:v", "3", path.join(work, `${prefix}%04d.jpg`)];
  // with a step: only the wanted key frames reach the decoder (stream copy through the packet filter into a pipe); without: every key frame
  const log = step
    ? await pipeRun(["-loglevel", "error", "-i", file, "-map", "0:v:0", "-c", "copy", "-bsf:v", `noise=drop=${keyPickExpr(step)}`, "-f", "nut", "pipe:1"],
      ["-loglevel", "info", "-y", "-threads", "2", "-skip_frame", "nokey", "-f", "nut", "-i", "pipe:0", ...outArgs])
    : await ffmpeg(["-loglevel", "info", "-y", "-threads", "2", "-skip_frame", "nokey", "-i", file, ...outArgs]);
  const jpegs = await readStills(work, prefix);
  return { times: keyframeTimes(log).slice(0, jpegs.length), jpegs };
}

/**
 * Stills of a BIG source without a proxy (live 10.12: 6–29 s per 4K b-roll clip when every key frame was decoded): only the key frames
 * nearest to `n` evenly spaced times are decoded, in one pass. A source the packet filter cannot handle → every key frame (one pass); fewer
 * than half of `n` key frames → [] (the caller seeks instead).
 */
export async function keyframeStills(file: string, duration: number, n: number, work: string): Promise<Array<{ t: number; jpeg: Buffer }>> {
  const want = stillTimes(duration, n);
  let r: { times: number[]; jpegs: Buffer[] } = { times: [], jpegs: [] };
  try { r = await keyPass(file, duration / Math.max(1, want.length), work); } catch { /* the filter or the pipe failed: every key frame below */ }
  if (r.times.length < Math.ceil(n / 2) || r.times.length !== r.jpegs.length) r = await keyPass(file, null, work);
  if (r.times.length < Math.ceil(n / 2) || r.times.length !== r.jpegs.length) return [];
  return pickNearest(r.times, want).map((i) => ({ t: +r.times[i].toFixed(2), jpeg: r.jpegs[i] }));
}

// ------------------------------------------------------------------ the cut in one pass

export const OUT_VF = `scale=${PROXY.outW}:${PROXY.outH}:force_original_aspect_ratio=increase,crop=${PROXY.outW}:${PROXY.outH},fps=30,setsar=1,format=yuv420p`;
/** The same frame from a big source read directly (no proxy): a cheaper scaler for the 4K → 1080 step (bilinear, no visible loss at 2:1). */
export const OUT_VF_BIG = OUT_VF.replace("force_original_aspect_ratio=increase", "force_original_aspect_ratio=increase:flags=bilinear");

/**
 * A piece of the cut. Owner 13.12 (several clips talk): a piece may come from ANOTHER clip than the first one — `file` / `hasAudio` / `big`
 * of the piece then win over the call's; `norm`: its sound is brought to one loudness (pieces of different clips sound alike).
 */
export type CutPiece = { start: number; end: number; file?: string; hasAudio?: boolean; big?: boolean; norm?: boolean };
/** One loudness for spoken pieces of different clips (EBU R128 −16 LUFS, the level of a phone reel). */
export const PIECE_LOUDNORM = "loudnorm=I=-16:TP=-1.5:LRA=11";

/**
 * The ffmpeg arguments that cut every piece of `file` and join them in ONE run (concat filter; was one render per piece + a concat):
 * each piece is its own seeked input (`-ss` before `-i`: the decoder starts at the key frame before the piece, so the work is the pieces'
 * length, never the whole clip), scaled to 1080×1920 30 fps, its sound (or silence) at 48 kHz stereo. Draft quality: veryfast. `big`: the
 * source is a 4K original read directly (no proxy) — the cheaper scaler. A piece may name its own source (`CutPiece`). Pure.
 */
export function cutArgs(file: string, hasAudio: boolean, pieces: ReadonlyArray<CutPiece>, out: string, crf = 23, big = false, maxKbps = 10_000): string[] {
  const inputs: string[] = [];
  const chains: string[] = [];
  const pairs: string[] = [];
  pieces.forEach((p, i) => {
    const len = Math.max(0.05, p.end - p.start);
    const src = p.file ?? file, audio = p.hasAudio ?? hasAudio, isBig = p.big ?? big;
    inputs.push("-threads", "2", "-ss", p.start.toFixed(3), "-t", len.toFixed(3), "-i", src);
    chains.push(`[${i}:v:0]${isBig ? OUT_VF_BIG : OUT_VF}[v${i}]`);
    chains.push(audio ? `[${i}:a:0]${p.norm ? `${PIECE_LOUDNORM},` : ""}aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=duration=${len.toFixed(3)}[a${i}]`
      : `anullsrc=r=48000:cl=stereo,atrim=duration=${len.toFixed(3)}[a${i}]`);
    pairs.push(`[v${i}][a${i}]`);
  });
  const graph = `${chains.join(";")};${pairs.join("")}concat=n=${pieces.length}:v=1:a=1[v][a]`;
  return ["-loglevel", "error", "-y", ...inputs, "-filter_complex", graph, "-map", "[v]", "-map", "[a]", "-threads", "2",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", String(crf), "-maxrate", `${Math.round(maxKbps)}k`, "-bufsize", `${Math.round(maxKbps * 2)}k`, "-g", "60",
    "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2", "-movflags", "+faststart", out];
}

/**
 * The cut. From a proxy / small file: one ffmpeg run (all pieces as inputs). From a BIG original read directly: one piece at a time
 * (one 4K HEVC decoder in memory, not one per piece: ~0.5 GB instead of ~1 GB+) and the parts joined without a second encode.
 * Pieces of several clips (`CutPiece.file`) go the same way: one run, or piece by piece when any of them is a big original.
 */
export async function renderCut(file: string, hasAudio: boolean, pieces: ReadonlyArray<CutPiece>, out: string, crf = 23, big = false,
  o: { maxKbps?: number; onTime?: (sec: number) => void } = {}): Promise<void> {
  // a long piece (a whole 10-min video) gets the time it needs: ~real time on 2 cores for 1080×1920, ×2 for a 4K source
  const len = pieces.reduce((n, p) => n + Math.max(0, p.end - p.start), 0);
  const anyBig = pieces.some((p) => p.big ?? big);
  const timeoutMs = Math.max(20 * 60_000, len * (anyBig ? 6_000 : 3_000));
  if (!anyBig || pieces.length < 2) { await ffmpeg(cutArgs(file, hasAudio, pieces, out, crf, big, o.maxKbps), undefined, timeoutMs, { onTime: o.onTime }); return; }
  const parts: string[] = [];
  try {
    for (const [i, p] of pieces.entries()) {
      const part = `${out}.p${i}.mp4`;
      await ffmpeg(cutArgs(file, hasAudio, [p], part, crf, big, o.maxKbps), undefined, timeoutMs);
      parts.push(part);
    }
    const list = `${out}.list.txt`;
    await writeFile(list, parts.map((x) => `file '${x.replace(/'/gu, "'\\''")}'`).join("\n"));
    parts.push(list);
    await ffmpeg(["-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", "-movflags", "+faststart", out]);
  } finally { for (const x of parts) await rm(x, { force: true }).catch(() => undefined); }
}

// ------------------------------------------------------------------ a whole video from its proxy, no encode

/**
 * «не резать» / «Только титры» (owner 12.12: a 4:19 reel rendered for 5.5 min — 1.3 s per second on 2 cores): a ready proxy IS the draft
 * already — 1080×1920, 30 fps, H.264, AAC 48 kHz stereo, +faststart (proxyArgs). It is copied as it is (seconds, no decode) when it is
 * exactly the output frame and small enough for the editor; else the whole video is re-encoded from the proxy (≈ 0.3× real time), never
 * from the 4K original. Pure.
 */
export function canCopyWhole(p: { proxied: boolean; width: number; height: number; rotation?: number; bytes: number }, maxBytes: number): boolean {
  const turned = Math.abs(p.rotation ?? 0) % 180 === 90;
  const w = turned ? p.height : p.width, h = turned ? p.width : p.height;
  return p.proxied && w === PROXY.outW && h === PROXY.outH && p.bytes > 0 && p.bytes <= maxBytes;
}

/** The ffmpeg arguments of that copy (a proxy without sound gets silence, as the cut gives). Pure. */
export function copyWholeArgs(file: string, hasAudio: boolean, duration: number, out: string): string[] {
  const t = ["-t", duration.toFixed(3)];
  return hasAudio
    ? ["-loglevel", "error", "-y", "-i", file, "-map", "0:v:0", "-map", "0:a:0", ...t, "-c", "copy", "-movflags", "+faststart", out]
    : ["-loglevel", "error", "-y", "-i", file, "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-map", "0:v:0", "-map", "1:a:0", ...t,
      "-c:v", "copy", "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2", "-shortest", "-movflags", "+faststart", out];
}

export async function copyWhole(file: string, hasAudio: boolean, duration: number, out: string): Promise<void> {
  await ffmpeg(copyWholeArgs(file, hasAudio, duration, out));
}
