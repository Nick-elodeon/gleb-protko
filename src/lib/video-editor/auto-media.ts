/**
 * Локальная работа с файлом видео для автомонтажа (`auto.ts`): проверка файла, звук (где говорят), кадры, куски без пауз.
 * Всё считается на сервере через ffmpeg; наружу (в ИИ) уходит только то, что решит вызывающий и пропустит гейт пула.
 * Отдельный файл, чтобы тесты подменяли ffmpeg, а логика монтажа оставалась настоящей.
 */
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { detectSilences, extractFrame, keepSegments, probe, type Probe, type Segment } from "@/lib/video";
import { ANALYSIS_RATE, FFMPEG_KEEP_AUDIO_START, encodeWav, rmsWindows, speechSpans, type Span } from "./audio";
import type { SampledFrame } from "./frames";

export type SourceAnalysis = {
  probe: Probe;
  /** Где в ролике слышна речь (локально, по громкости). */
  spans: Span[];
  /** Куски без пауз (то же правило, что «Убрать паузы» в Reels). */
  keep: Segment[];
  /** Звук для расшифровки (WAV 16 кГц, моно). null — звука нет или он не нужен. */
  wav: Buffer | null;
  /** Кадры ≈ раз в секунду, ≤ 240 px. Только если их попросили. */
  frames: SampledFrame[];
};

export type AnalyseOptions = { frames: boolean; audio: boolean; maxFrames?: number };

function pcmOf(file: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const p = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", file, "-vn", ...FFMPEG_KEEP_AUDIO_START, "-ac", "1", "-ar", String(ANALYSIS_RATE), "-f", "f32le", "pipe:1"]);
    const killer = setTimeout(() => { p.kill("SIGKILL"); reject(new Error("ffmpeg timed out")); }, 10 * 60_000);
    p.on("close", () => clearTimeout(killer));
    const chunks: Buffer[] = [];
    let err = "";
    p.stdout.on("data", (d: Buffer) => chunks.push(d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`ffmpeg ${code}: ${err.slice(-500)}`))));
  });
}

export async function probeVideo(buf: Buffer): Promise<Probe> {
  const dir = await mkdtemp(path.join(tmpdir(), "auto-prb-"));
  try {
    const f = path.join(dir, "v");
    await writeFile(f, buf);
    return await probe(f);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

export async function analyseVideo(buf: Buffer, o: AnalyseOptions): Promise<SourceAnalysis> {
  const dir = await mkdtemp(path.join(tmpdir(), "auto-vid-"));
  try {
    const f = path.join(dir, "v");
    await writeFile(f, buf);
    const info = await probe(f);
    let spans: Span[] = [], keep: Segment[] = [{ start: 0, end: info.duration }], wav: Buffer | null = null;
    if (info.hasAudio) {
      const pcm = await pcmOf(f).catch(() => Buffer.alloc(0));
      if (pcm.length >= 4 * ANALYSIS_RATE / 5) {
        const samples = new Float32Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.length - (pcm.length % 4)));
        spans = speechSpans(rmsWindows(samples, ANALYSIS_RATE));
        if (o.audio) wav = Buffer.from(encodeWav(samples, ANALYSIS_RATE));
      }
      keep = keepSegments(await detectSilences(f).catch(() => []), info.duration);
    }
    const frames: SampledFrame[] = [];
    if (o.frames) {
      const n = Math.max(1, Math.min(o.maxFrames ?? 48, Math.ceil(info.duration)));
      for (let i = 0; i < n; i++) {
        const t = +(((i + 0.5) * info.duration) / n).toFixed(2);
        try {
          const raw = await extractFrame(f, t);
          frames.push({ t, jpeg: await sharp(raw, { failOn: "none" }).rotate().resize(240, 240, { fit: "inside" }).jpeg({ quality: 70 }).toBuffer() });
        } catch { /* a frame that cannot be decoded is skipped */ }
      }
    }
    return { probe: info, spans, keep, wav, frames };
  } finally { await rm(dir, { recursive: true, force: true }); }
}
