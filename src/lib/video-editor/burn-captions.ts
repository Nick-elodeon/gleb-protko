/**
 * «Готовый ролик + титры», step 2: an MP4 + recognised words → 1080×1920 30 fps MP4 with the captions burned in (libass), the sound
 * normalised like `processReel` (two-pass loudnorm, apad → loudnorm → atrim so the tail of the speech is kept). One video encode, the
 * loudness measure is an audio-only pass. Runs at low priority on 2 threads (the server has 2 cores), with a hard time limit and an abort
 * signal; the child is killed on either. Progress (0..1) comes from ffmpeg's own `-progress` lines.
 */
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { setPriority } from "node:os";
import { tmpdir } from "node:os";
import path from "node:path";
import { probe, type Probe } from "@/lib/video";
import { VIDEO_LIMITS } from "./limits";
import { assFromWords, CANVAS, type CapWord } from "./burn-ass";

const FPS = 30;

/** Where the bundled fonts live (`assets/` is copied into the image; Manrope Bold covers Cyrillic + Latvian). */
export const fontsDir = () => path.resolve(process.cwd(), "assets/fonts");

export type BurnOptions = {
  src: string;
  out: string;
  words: readonly CapWord[];
  /** integrated loudness target, LUFS (as processReel; Instagram -14) */
  loudnessLufs?: number;
  signal?: AbortSignal;
  /** the encode's hard limit; default: 5 min + 6× the video, at most 60 min */
  timeoutMs?: number;
  /** 0..1 of the encode */
  onProgress?: (p: number) => void;
  /** the cap on the output size (default VIDEO_LIMITS.maxBytes): the video bitrate is limited so the file fits */
  maxBytes?: number;
  fontsDir?: string;
};

export type BurnResult = { duration: number; cards: number; probe: Probe };

export const burnTimeoutMs = (seconds: number) => Math.min(60 * 60_000, 5 * 60_000 + Math.max(0, seconds) * 6_000);

/** The video filter: fit to 1080×1920 (a landscape source gets a blurred fill, like processReel), 30 fps, then the captions on top. Pure. */
export function burnFilter(info: Pick<Probe, "width" | "height">, assName: string, fonts: string): string {
  const { w: W, h: H } = CANVAS;
  const landscape = info.width / info.height > 0.62;
  const fit = landscape
    ? `split[a][b];[a]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=30:3,eq=brightness=-0.08[bg];[b]scale=${W}:-2[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2`
    : `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}`;
  const esc = (s: string) => s.replace(/\\/gu, "\\\\").replace(/'/gu, "\\'").replace(/:/gu, "\\:");
  return `[0:v]${fit},fps=${FPS},setsar=1,ass=filename='${esc(assName)}':fontsdir='${esc(fonts)}',format=yuv420p[outv]`;
}

/** Video bitrate cap (kbit/s) so `seconds` of video + 160 kbit/s of sound stay under `maxBytes` (90 %), at most 8 Mbit/s. Pure. */
export const videoKbpsCap = (seconds: number, maxBytes: number) => Math.max(500, Math.min(8000, Math.floor((maxBytes * 0.9 * 8) / 1000 / Math.max(1, seconds)) - 160));

function runFfmpeg(args: string[], o: { signal?: AbortSignal; timeoutMs: number; cwd?: string; onTime?: (sec: number) => void }): Promise<string> {
  return new Promise((resolve, reject) => {
    if (o.signal?.aborted) { reject(new Error("ABORTED")); return; }
    const p = spawn("ffmpeg", ["-hide_banner", "-nostdin", ...(o.onTime ? ["-progress", "pipe:2"] : []), ...args], { stdio: ["ignore", "ignore", "pipe"], cwd: o.cwd });
    if (p.pid) { try { setPriority(p.pid, 10); } catch { /* not allowed: normal priority */ } }
    let err = "";
    let timedOut = false;
    const kill = () => { try { p.kill("SIGKILL"); } catch { /* gone */ } };
    const onAbort = () => kill();
    o.signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => { timedOut = true; kill(); }, o.timeoutMs);
    p.stderr.on("data", (d: Buffer) => {
      let text = d.toString();
      if (o.onTime) {
        for (const m of text.matchAll(/^out_time_us=(\d+)$/gmu)) o.onTime(Number(m[1]) / 1e6);
        text = text.replace(/^[a-z_0-9]+=[^\n]*\n?/gmu, "");
      }
      err = (err + text).slice(-200_000);
    });
    p.on("error", (e) => { clearTimeout(timer); o.signal?.removeEventListener("abort", onAbort); reject(e); });
    p.on("close", (code) => {
      clearTimeout(timer); o.signal?.removeEventListener("abort", onAbort);
      if (o.signal?.aborted) reject(new Error("ABORTED"));
      else if (timedOut) reject(new Error("FFMPEG_TIMEOUT"));
      else if (code === 0) resolve(err);
      else reject(new Error(`ffmpeg ${code}: ${err.slice(-600)}`));
    });
  });
}

/** loudnorm's measurement of the file's sound; null = no usable level (silence, odd audio): the level stays as it is. */
async function measureLoudness(src: string, lufs: number, o: { signal?: AbortSignal; timeoutMs: number }): Promise<Record<string, string> | null> {
  const err = await runFfmpeg(["-i", src, "-vn", "-af", `apad=pad_dur=6,loudnorm=I=${lufs}:TP=-1.5:LRA=11:print_format=json`, "-f", "null", "-"], o);
  try {
    const ln = JSON.parse(err.slice(err.lastIndexOf("{"), err.lastIndexOf("}") + 1)) as Record<string, string>;
    return Number.isFinite(Number(ln.input_i)) && Number(ln.input_i) > -70 ? ln : null;
  } catch { return null; }
}

export async function burnCaptions(o: BurnOptions): Promise<BurnResult> {
  const info = await probe(o.src);
  if (!(info.duration >= 0.5)) throw new Error("Видео слишком короткое");
  const timeoutMs = o.timeoutMs ?? burnTimeoutMs(info.duration);
  const dir = await mkdtemp(path.join(tmpdir(), "burn-"));
  try {
    const ass = assFromWords(o.words, info.duration);
    const cards = (ass.match(/^Dialogue:/gmu) ?? []).length;
    await writeFile(path.join(dir, "cap.ass"), ass, "utf8");
    const lufs = Math.max(-24, Math.min(-9, o.loudnessLufs ?? -14));
    const total = info.duration;
    let af: string | null = null;
    if (info.hasAudio) {
      const ln = await measureLoudness(o.src, lufs, { signal: o.signal, timeoutMs });
      af = ln
        ? `apad=pad_dur=6,loudnorm=I=${lufs}:TP=-1.5:LRA=11:measured_I=${ln.input_i}:measured_TP=${ln.input_tp}:measured_LRA=${ln.input_lra}:measured_thresh=${ln.input_thresh}:offset=${ln.target_offset}:linear=true,atrim=0:${total.toFixed(3)}`
        : `atrim=0:${total.toFixed(3)}`;
    }
    const kbps = videoKbpsCap(total, o.maxBytes ?? VIDEO_LIMITS.maxBytes);
    const args = ["-y", "-i", path.resolve(o.src)];
    if (!info.hasAudio) args.push("-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo");
    args.push("-filter_complex", burnFilter(info, "cap.ass", o.fontsDir ?? fontsDir()), "-map", "[outv]", "-map", info.hasAudio ? "0:a" : "1:a");
    if (af) args.push("-af", af);
    args.push("-t", total.toFixed(3), "-threads", "2", "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-maxrate", `${kbps}k`, "-bufsize", `${kbps * 2}k`,
      "-c:a", "aac", "-ar", "48000", "-ac", "2", "-b:a", "160k", "-movflags", "+faststart", path.resolve(o.out));
    await runFfmpeg(args, { signal: o.signal, timeoutMs, cwd: dir, onTime: o.onProgress ? (s) => o.onProgress!(Math.min(1, Math.max(0, s / total))) : undefined });
    o.onProgress?.(1);
    return { duration: (await probe(o.out)).duration, cards, probe: info };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
