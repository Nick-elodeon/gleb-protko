/**
 * Caption times from the sound (owner 08.12: «some captions appear before the phrase is said, some after»). Gemini gives the best text but
 * its segment times are an LLM's guesses, and the word times spread inside them by loudness are guesses too. After such an engine the
 * server hears the same clip with a small multilingual whisper.cpp model (base, ~60 MB, on our server — Polar included: the sound never
 * leaves it) in the spoken language, takes its DTW word times (≈ 50 ms) and maps the good text onto them (lib/montage/acoustic-align.ts).
 * Engines whose times are already acoustic (whisper.cpp large-v3-turbo with DTW, ElevenLabs / OpenAI word timestamps) are not aligned.
 * The run shares the one whisper.cpp slot with the background transcription (withWhisperSlot) and has a hard time limit; on any
 * failure the estimated times stay and the log says so — the captions are delivered either way.
 */
import { access } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { alignToAcoustic, median, type Span, type TWord } from "@/lib/montage/acoustic-align";

export const ALIGN_MODEL = (env: NodeJS.ProcessEnv = process.env) => env.WHISPER_ALIGN_MODEL?.trim() || "/opt/whisper/ggml-base-q5_1.bin";
/** Fewer matched words than this share: the text and the sound do not agree (another take, music) — the estimate stays. */
export const ALIGN_MIN_MATCHED = 0.3;
/** The whole step, waiting for the whisper slot included: 71 s of sound → 91 s at most (measured: ~11 s run on 2 cores). */
export const alignTimeoutMs = (seconds: number) => Math.round(Math.max(45_000, 20_000 + seconds * 1_000));

export async function alignerAvailable(): Promise<boolean> {
  const { WHISPER_BIN } = await import("./whisper-local");
  try { await access(WHISPER_BIN, constants.X_OK); await access(ALIGN_MODEL(), constants.R_OK); return true; } catch { return false; }
}

/** Acoustic words of a clip: the small model in the whisper slot; gives up (and never starts) once `deadline` has passed. */
async function hearTimes(pcm: Float32Array, language: "lv" | "ru" | "en", deadline: number, onProgress?: (p: number) => void, o: { signal?: AbortSignal; onSlotWait?: (ms: number) => void } = {}): Promise<TWord[]> {
  const { whisperTimesRaw, withWhisperSlot } = await import("./whisper-local");
  return withWhisperSlot("montage", async (signal) => {
    const left = deadline - Date.now();
    if (left < 3_000) throw new Error("ALIGN_TIMEOUT");
    return (await whisperTimesRaw(pcm, 16_000, language, ALIGN_MODEL(), { timeoutMs: left, onProgress, signal })).words;
  }, { signal: o.signal, onWait: o.onSlotWait });
}

export type AlignOutcome = { words: TWord[]; aligned: boolean; model: string; matched: number; total: number; medianShift: number; seconds: number };

/**
 * The text of `words` on acoustic times. `hear` (tests) replaces the whisper.cpp run. Never throws: a failure, a timeout or a text that
 * does not match the sound keeps `words` as they are (logged).
 */
export async function alignTextToSound(i: {
  pcm: Float32Array; words: readonly TWord[]; language: "lv" | "ru" | "en"; regions: readonly Span[]; duration: number; log: (line: string) => void;
  /** the VAD found the clip evenly loud (music / noise under the voice): no phrase onsets from its region edges */
  evenLoud?: boolean;
  timeoutMs?: number; onProgress?: (p: number) => void;
  /** the caller gives up (the hole-fill budget): the run in the slot is stopped */
  signal?: AbortSignal;
  /** how long the run waited for the whisper slot (the job log: «slot wait N s») */
  onSlotWait?: (ms: number) => void;
  hear?: (pcm: Float32Array, language: "lv" | "ru" | "en", deadline: number) => Promise<TWord[]>;
}): Promise<AlignOutcome> {
  const t0 = Date.now();
  const model = path.basename(ALIGN_MODEL()).replace(/\.bin$/u, "");
  const keep = (why: string): AlignOutcome => {
    const seconds = (Date.now() - t0) / 1000;
    i.log(`align: ${why} — kept the estimated times (${seconds.toFixed(1)} s)`);
    return { words: i.words.map((w) => ({ ...w })), aligned: false, model, matched: 0, total: i.words.length, medianShift: 0, seconds };
  };
  if (!i.words.length) return { words: [], aligned: false, model, matched: 0, total: 0, medianShift: 0, seconds: 0 };
  const ms = i.timeoutMs ?? alignTimeoutMs(i.duration);
  const deadline = t0 + ms;
  let heard: TWord[];
  try {
    if (!i.hear && !(await alignerAvailable())) return keep(`${model} not installed`);
    const run = (i.hear ?? ((p, l, d) => hearTimes(p, l, d, i.onProgress, { signal: i.signal, onSlotWait: i.onSlotWait })))(i.pcm, i.language, deadline);
    heard = await new Promise<TWord[]>((ok, fail) => {
      const t = setTimeout(() => fail(new Error("ALIGN_TIMEOUT")), ms);
      run.then((v) => { clearTimeout(t); ok(v); }, (e) => { clearTimeout(t); fail(e); });
    });
  } catch (e) {
    const m = (e as Error).message;
    return keep(m === "ALIGN_TIMEOUT" || m === "WHISPER_TIMEOUT" ? `${model} timed out after ${Math.round(ms / 1000)} s` : `${model} failed — ${m.slice(0, 120)}`);
  }
  const r = alignToAcoustic(i.words, heard, { regions: i.regions, duration: i.duration, evenLoud: i.evenLoud });
  const seconds = (Date.now() - t0) / 1000;
  const shift = median(r.shifts);
  if (r.total && r.matched / r.total < ALIGN_MIN_MATCHED) return keep(`${model} heard ${heard.length} words, matched only ${r.matched}/${r.total}`);
  i.log(`align: ${model}, matched ${r.matched}/${r.total} words, median shift ${shift >= 0 ? "+" : ""}${shift.toFixed(2)} s (|${median(r.shifts.map(Math.abs)).toFixed(2)}| s), ${seconds.toFixed(1)} s`);
  return { words: r.words, aligned: true, model, matched: r.matched, total: r.total, medianShift: shift, seconds };
}
