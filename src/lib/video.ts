import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { FFMPEG_KEEP_AUDIO_START } from "@/lib/video-editor/audio";

/**
 * Raw video → Instagram-ready vertical clip (H.264/AAC, 1080×1920, 30 fps).
 * Pipeline: probe → (optional) cut silences → fit to 9:16 (blurred fill for
 * landscape) → (optional) branded end card → two-pass loudness normalisation
 * (apad before loudnorm, then trim back — avoids clipping the speech tail)
 * → faststart MP4.
 */

export type Probe = { duration: number; width: number; height: number; hasAudio: boolean; rotation: number };
export type Segment = { start: number; end: number };

/** Hard stop for one ffmpeg/ffprobe call: a corrupt or huge file must not hang the worker forever. */
const RUN_TIMEOUT_MS = 10 * 60_000;
function run(cmd: string, args: string[], opts: { input?: Buffer } = {}): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] });
    const timer = setTimeout(() => { p.kill("SIGKILL"); reject(new Error(`${cmd} timed out after ${RUN_TIMEOUT_MS / 60_000} min`)); }, RUN_TIMEOUT_MS);
    p.on("close", () => clearTimeout(timer));
    let stdout = "", stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve({ stdout, stderr }) : reject(new Error(`${cmd} exited ${code}: ${stderr.slice(-1500)}`))));
    if (opts.input) p.stdin.end(opts.input); else p.stdin.end();
  });
}

export async function probe(file: string): Promise<Probe> {
  const { stdout } = await run("ffprobe", ["-v", "error", "-protocol_whitelist", "file,pipe", "-print_format", "json", "-show_streams", "-show_format", file]);
  const j = JSON.parse(stdout) as {
    streams: { codec_type: string; width?: number; height?: number; tags?: { rotate?: string }; side_data_list?: { rotation?: number }[] }[];
    format: { duration?: string };
  };
  const v = j.streams.find((s) => s.codec_type === "video");
  if (!v) throw new Error("В файле нет видеодорожки");
  const rotation = Number(v.tags?.rotate ?? v.side_data_list?.find((s) => s.rotation !== undefined)?.rotation ?? 0);
  let width = v.width ?? 0, height = v.height ?? 0;
  if (Math.abs(rotation) === 90 || Math.abs(rotation) === 270) [width, height] = [height, width];
  return { duration: Number(j.format.duration ?? 0), width, height, hasAudio: j.streams.some((s) => s.codec_type === "audio"), rotation };
}

export async function detectSilences(file: string, noiseDb = -32, minSilence = 0.45): Promise<Segment[]> {
  const { stderr } = await run("ffmpeg", ["-hide_banner", "-nostats", "-i", file, "-af", `silencedetect=noise=${noiseDb}dB:d=${minSilence}`, "-f", "null", "-"]);
  const out: Segment[] = [];
  let start: number | null = null;
  for (const line of stderr.split("\n")) {
    const s = line.match(/silence_start: (-?[\d.]+)/);
    const e = line.match(/silence_end: ([\d.]+)/);
    if (s) start = Math.max(0, Number(s[1]));
    if (e && start !== null) { out.push({ start, end: Number(e[1]) }); start = null; }
  }
  if (start !== null) out.push({ start, end: Number.POSITIVE_INFINITY });
  return out;
}

/** Invert silences into speech segments with padding; merge tiny gaps. */
export function keepSegments(silences: Segment[], duration: number, pad = 0.15, minGap = 0.35, minKeep = 0.3): Segment[] {
  const keeps: Segment[] = [];
  let cursor = 0;
  for (const s of silences) {
    const end = Math.min(s.end, duration);
    if (s.start > cursor) keeps.push({ start: cursor, end: s.start });
    cursor = Math.max(cursor, end);
  }
  if (cursor < duration) keeps.push({ start: cursor, end: duration });
  // Drop blips (clicks, breaths) shorter than minKeep before padding.
  const padded = keeps
    .filter((k) => k.end - k.start >= minKeep)
    .map((k) => ({ start: Math.max(0, k.start - pad), end: Math.min(duration, k.end + pad) }));
  const merged: Segment[] = [];
  for (const k of padded) {
    const last = merged[merged.length - 1];
    if (last && k.start - last.end <= minGap) last.end = Math.max(last.end, k.end);
    else merged.push({ ...k });
  }
  return merged.length ? merged : [{ start: 0, end: duration }];
}

/** Куски внутри ролика, по порядку, без нулевой длины (чужой EDL не должен ронять ffmpeg). Пусто → весь ролик. */
export function clampSegments(segs: Segment[], duration: number): Segment[] {
  const out = segs.map((s) => ({ start: Math.max(0, Math.min(duration, s.start)), end: Math.max(0, Math.min(duration, s.end)) }))
    .filter((s) => s.end - s.start >= 0.2).sort((a, b) => a.start - b.start);
  return out.length ? out : [{ start: 0, end: duration }];
}

export function capSegments(segs: Segment[], maxDuration: number): Segment[] {
  const out: Segment[] = [];
  let total = 0;
  for (const s of segs) {
    if (total >= maxDuration) break;
    const len = Math.min(s.end - s.start, maxDuration - total);
    out.push({ start: s.start, end: s.start + len });
    total += len;
  }
  return out;
}

export type ReelOptions = {
  removeSilence: boolean;
  maxDurationSec: number;
  endCardJpeg?: Buffer | null;
  endCardSec?: number;
  /** Integrated loudness target, LUFS (the brand style pack; Instagram norm -14). */
  loudnessLufs?: number;
  /**
   * Готовый монтаж (EDL ИИ-редактора): оставить ровно эти куски исходника, без поиска тишины. `focusX` 0..1 — где в кадре главный объект
   * при обрезке до 9:16; `fit` — «cover» (обрезать) или «blur» (поля с размытием).
   */
  cut?: { segments: Segment[]; focusX?: number; fit?: "cover" | "blur" };
};

export type ReelResult = { mp4: Buffer; duration: number; segments: Segment[]; cover: Buffer };

const W = 1080, H = 1920, FPS = 30;

/** `input`: the bytes, or `{ path }` of a file on disk — an iPhone original of 0.4–1.5 GB is never read into memory (the worker has ~7 GB shared). */
export async function processReel(input: Buffer | { path: string }, opts: ReelOptions): Promise<ReelResult> {
  const dir = await mkdtemp(path.join(tmpdir(), "reel-"));
  try {
    let src = path.join(dir, "src");
    if (Buffer.isBuffer(input)) await writeFile(src, input); else src = input.path;
    const info = await probe(src);
    if (info.duration < 1) throw new Error("Видео слишком короткое");

    let segs: Segment[] = [{ start: 0, end: info.duration }];
    if (opts.cut) segs = clampSegments(opts.cut.segments, info.duration);
    else if (opts.removeSilence && info.hasAudio) segs = keepSegments(await detectSilences(src), info.duration);
    const endSec = opts.endCardJpeg ? (opts.endCardSec ?? 2) : 0;
    segs = capSegments(segs, Math.max(3, opts.maxDurationSec - endSec));

    // 1) cut + fit to 9:16 (+ silent track if the source has no audio)
    const landscape = info.width / info.height > 0.62;
    const blur = opts.cut?.fit ? opts.cut.fit === "blur" : true;
    const fx = Math.min(1, Math.max(0, opts.cut?.focusX ?? 0.5));
    const fit = landscape && blur
      ? `split[a][b];[a]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=30:3,eq=brightness=-0.08[bg];[b]scale=${W}:-2[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2`
      : `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}:(iw-${W})*${fx.toFixed(3)}:(ih-${H})/2`;
    const parts: string[] = [];
    const vIn: string[] = [];
    segs.forEach((s, i) => {
      parts.push(`[0:v]trim=start=${s.start.toFixed(3)}:end=${s.end.toFixed(3)},setpts=PTS-STARTPTS[v${i}]`);
      if (info.hasAudio) parts.push(`[0:a]atrim=start=${s.start.toFixed(3)}:end=${s.end.toFixed(3)},asetpts=PTS-STARTPTS[a${i}]`);
      vIn.push(info.hasAudio ? `[v${i}][a${i}]` : `[v${i}]`);
    });
    const concat = info.hasAudio
      ? `${vIn.join("")}concat=n=${segs.length}:v=1:a=1[cv][ca]`
      : `${vIn.join("")}concat=n=${segs.length}:v=1:a=0[cv]`;
    const filter = [...parts, concat, `[cv]${fit},fps=${FPS},format=yuv420p,setsar=1[outv]`].join(";");
    const body = path.join(dir, "body.mp4");
    const args = ["-y", "-hide_banner", "-i", src];
    if (!info.hasAudio) args.push("-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo");
    args.push("-filter_complex", filter, "-map", "[outv]", "-map", info.hasAudio ? "[ca]" : "1:a");
    if (!info.hasAudio) args.push("-shortest");
    args.push("-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-c:a", "aac", "-ar", "48000", "-ac", "2", "-b:a", "160k", body);
    await run("ffmpeg", args);

    // 2) optional end card
    let joined = body;
    if (opts.endCardJpeg) {
      const card = path.join(dir, "card.jpg");
      await writeFile(card, opts.endCardJpeg);
      const cardMp4 = path.join(dir, "card.mp4");
      await run("ffmpeg", ["-y", "-hide_banner", "-loop", "1", "-i", card, "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo",
        "-t", String(endSec), "-vf", `scale=${W}:${H},fps=${FPS},format=yuv420p,setsar=1,fade=t=in:st=0:d=0.3`,
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-c:a", "aac", "-ar", "48000", "-ac", "2", "-shortest", cardMp4]);
      joined = path.join(dir, "joined.mp4");
      await run("ffmpeg", ["-y", "-hide_banner", "-i", body, "-i", cardMp4, "-filter_complex",
        "[0:v][0:a][1:v][1:a]concat=n=2:v=1:a=1[v][a]", "-map", "[v]", "-map", "[a]",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-c:a", "aac", "-ar", "48000", "-ac", "2", joined]);
    }

    // 3) loudness: measure, then apply with apad → loudnorm → atrim (keeps the tail)
    const total = (await probe(joined)).duration;
    const lufs = Math.max(-24, Math.min(-9, opts.loudnessLufs ?? -14));
    const m = await run("ffmpeg", ["-hide_banner", "-nostats", "-i", joined, "-af", `apad=pad_dur=6,loudnorm=I=${lufs}:TP=-1.5:LRA=11:print_format=json`, "-f", "null", "-"]);
    const json = m.stderr.slice(m.stderr.lastIndexOf("{"), m.stderr.lastIndexOf("}") + 1);
    let ln: Record<string, string> = {};
    try { ln = JSON.parse(json) as Record<string, string>; } catch { /* no loudness report (silent or odd audio): keep the level as is */ }
    const finalPath = path.join(dir, "final.mp4");
    const measured = Number.isFinite(Number(ln.input_i)) && Number(ln.input_i) > -70;
    const af = measured
      ? `apad=pad_dur=6,loudnorm=I=${lufs}:TP=-1.5:LRA=11:measured_I=${ln.input_i}:measured_TP=${ln.input_tp}:measured_LRA=${ln.input_lra}:measured_thresh=${ln.input_thresh}:offset=${ln.target_offset}:linear=true,atrim=0:${total.toFixed(3)}`
      : `atrim=0:${total.toFixed(3)}`;
    await run("ffmpeg", ["-y", "-hide_banner", "-i", joined, "-af", af, "-c:v", "copy", "-c:a", "aac", "-ar", "48000", "-b:a", "160k", "-movflags", "+faststart", finalPath]);

    const cover = await extractFrame(finalPath, Math.min(1.0, total / 3));
    return { mp4: await readFile(finalPath), duration: (await probe(finalPath)).duration, segments: segs, cover };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function extractFrame(file: string, at: number): Promise<Buffer> {
  const { stdout } = await runBuffer("ffmpeg", ["-hide_banner", "-protocol_whitelist", "file,pipe", "-ss", at.toFixed(2), "-i", file, "-frames:v", "1", "-f", "image2", "-vcodec", "mjpeg", "-q:v", "2", "pipe:1"]);
  return stdout;
}

export async function frameFromBuffer(video: Buffer, at = 1): Promise<Buffer> {
  const dir = await mkdtemp(path.join(tmpdir(), "frm-"));
  try {
    const f = path.join(dir, "v");
    await writeFile(f, video);
    const d = (await probe(f)).duration;
    return await extractFrame(f, Math.min(at, Math.max(0, d / 2)));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function probeBuffer(video: Buffer): Promise<Probe> {
  const dir = await mkdtemp(path.join(tmpdir(), "prb-"));
  try {
    const f = path.join(dir, "v");
    await writeFile(f, video);
    return await probe(f);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Extract mono 16 kHz audio for speech-to-text. */
export async function audioForStt(video: Buffer): Promise<Buffer> {
  const dir = await mkdtemp(path.join(tmpdir(), "aud-"));
  try {
    const f = path.join(dir, "v");
    await writeFile(f, video);
    const out = path.join(dir, "a.mp3");
    await run("ffmpeg", ["-y", "-hide_banner", "-i", f, "-vn", ...FFMPEG_KEEP_AUDIO_START, "-ac", "1", "-ar", "16000", "-b:a", "48k", out]);
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * 16 kHz mono float samples of a FILE's sound for whisper.cpp (the same format the montage analyses); ffmpeg reads it from disk, the file is
 * never loaded into memory. null = no sound (a silent video: one probe, nothing to recognise). `isAudioFile`: a voice file has sound.
 */
export async function speechPcmFromFile(file: string, isAudioFile = false): Promise<Float32Array | null> {
  if (!isAudioFile && !(await probe(file)).hasAudio) return null;
  // the container's t = 0 kept: word times are video times even when the audio track starts late
  const { stdout } = await runBuffer("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", file, "-vn", ...FFMPEG_KEEP_AUDIO_START, "-ac", "1", "-ar", "16000", "-f", "f32le", "pipe:1"]);
  if (stdout.length < 4 * 16_000) return null;
  return new Float32Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.length - (stdout.length % 4)));
}

function runBuffer(cmd: string, args: string[]): Promise<{ stdout: Buffer }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args);
    const killer = setTimeout(() => { p.kill("SIGKILL"); reject(new Error("ffmpeg timed out")); }, 10 * 60_000);
    p.on("close", () => clearTimeout(killer));
    const chunks: Buffer[] = [];
    let err = "";
    p.stdout.on("data", (d) => chunks.push(d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve({ stdout: Buffer.concat(chunks) }) : reject(new Error(`${cmd} ${code}: ${err.slice(-800)}`))));
  });
}
