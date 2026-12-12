/**
 * The sound of a clip as the speech engines take it (16 kHz mono, a quiet voice brought up first — owner 10.12: Polar «Rīts pie ezera»),
 * with what the build needs to judge it: voiced spans (VAD), whether anything voice-like is there, whether anything is audible at all.
 */
import { spawn } from "node:child_process";
import { ANALYSIS_RATE, rmsWindows, speechSpans, type Span } from "./audio";
import { speechRegions } from "@/lib/montage/vad-timings";
import { normalizeSpeech, speechLevel, SILENT_DB } from "./build-rules";

export type SpeechPcm = { pcm: Float32Array; spans: Span[]; voiced: boolean; audible: boolean; gainDb: number; level: { p95Db: number; peakDb: number } };

function readPcm(file: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const p = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", file, "-vn", "-ac", "1", "-ar", String(ANALYSIS_RATE), "-f", "f32le", "pipe:1"]);
    const killer = setTimeout(() => { p.kill("SIGKILL"); reject(new Error("ffmpeg timed out")); }, 10 * 60_000);
    const chunks: Buffer[] = [];
    p.stdout.on("data", (d: Buffer) => chunks.push(d));
    p.stderr.on("data", () => undefined);
    p.on("error", (e) => { clearTimeout(killer); reject(e); });
    p.on("close", (code) => { clearTimeout(killer); if (code === 0) resolve(Buffer.concat(chunks)); else reject(new Error(`ffmpeg ${code}`)); });
  });
}

/** Raw f32le → the judged sound; null when there is too little of it (< 1 s). Pure. */
export function speechOfRaw(raw: Buffer): SpeechPcm | null {
  if (raw.length < 4 * ANALYSIS_RATE) return null;
  const n = normalizeSpeech(new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length - (raw.length % 4))), ANALYSIS_RATE);
  const spans = speechSpans(rmsWindows(n.pcm, ANALYSIS_RATE));
  const voiced = spans.length > 0 || speechRegions(n.pcm, ANALYSIS_RATE, 0, n.pcm.length / ANALYSIS_RATE, { loose: true }).length > 0;
  return { pcm: n.pcm, spans, voiced, audible: speechLevel(n.pcm).p95Db > SILENT_DB, gainDb: n.gainDb, level: n.level };
}

/** The sound of `file` (no picture decoded); null when it could not be read or is under 1 s. */
export async function speechPcm(file: string): Promise<SpeechPcm | null> {
  const raw = await readPcm(file).catch(() => Buffer.alloc(0));
  return speechOfRaw(raw);
}
