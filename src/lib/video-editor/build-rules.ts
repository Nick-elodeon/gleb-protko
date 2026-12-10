/**
 * Rules of the server build («Новый ролик» → «Смонтировать») that do not need ffmpeg or the database (owner 10.12, «мне нужны наконец-то
 * хорошие готовые видео»):
 *  - «не резать»: an already edited video keeps its whole timeline — the build and the editor's automatic montage only add graphics,
 *    captions and music (`wantsKeepWhole`, `KEEP_WHOLE_NOTE`, `withoutCuts`);
 *  - quiet speech: a voice at −30…−45 dB passed no VAD gate and was never given to whisper — the captions were silently empty
 *    (`normalizeSpeech`, `speechOutcome`);
 *  - b-roll that never reached the reel (main + 5 b-roll → zero inserts): pieces the director put among the main cut become inserts
 *    (`strayBroll`), and when b-roll clips were given but no insert came out, the build places them itself (`autoBroll`).
 * Pure: the tests drive every rule here.
 */
import type { ClaudeMontagePlan } from "@/lib/montage/claude/plan";

// ------------------------------------------------------------------ «не резать»

/**
 * The request says the video is already edited / only graphics and captions are wanted (RU, LV, EN). Never true for a request that only
 * mentions cutting in another sense («нарезка из 3 видео» is a request TO cut).
 */
export function wantsKeepWhole(text: string | null | undefined): boolean {
  const t = (text ?? "").toLowerCase().replace(/ё/gu, "е").replace(/\s+/gu, " ");
  if (!t.trim()) return false;
  return [
    // RU
    /не\s*(резать|режь|режьте|нарезай|нарезать|обрезай|обрезать|сокращай|сокращать|трогай(те)?\s*(монтаж|видео|склейки))/u,
    /без\s*(нарезки|резки|обрезки|склеек|сокращени)/u,
    /уже\s*(смонтирован|змонтирован|готов|нарезан|отмонтирован)/u,
    /(готовое|готовый|смонтированное|смонтированный)\s*(видео|ролик)/u,
    /(только|просто|лишь)\s*(графику|графика|титры|субтитры|плашки)/u,
    /(видео|ролик)\s*(целиком|полностью)/u,
    // LV
    /negriez|nesagriez|negriezt|nesagriezt|bez\s*(griešanas|griezumiem|montāžas)/u,
    /jau\s*(samontēt|nomontēt|gatav)/u,
    /(tikai|vienkārši)\s*(grafik|titr|subtitr|plāksn)/u,
    // EN
    /(don'?t|do not|no)\s*(cut|cuts|trim|edit the cut)/u,
    /already\s*(edited|cut|done)/u,
    /(only|just)\s*(graphics|captions|subtitles|titles|overlays)/u,
    /keep\s*(the\s*)?(whole|full|entire)\s*(video|clip)/u,
  ].some((r) => r.test(t));
}

/** The constraint for the editor's automatic montage (and its revisions) on a «не резать» project. */
export const KEEP_WHOLE_NOTE = "ВИДЕО УЖЕ СМОНТИРОВАНО (выбор клиента «не резать»): оставь видео целиком — cuts пустой массив, никаких склеек, не вырезай паузы, тишину и повторы, не меняй длину. Добавляй только графику (плашки, при желании зумы), титры и музыку.\n\n";

/** A plan for a «не резать» project: whatever the model returned, no cut reaches the timeline. */
export function withoutCuts<P extends Pick<ClaudeMontagePlan, "cuts">>(plan: P): P {
  return plan.cuts.length ? { ...plan, cuts: [] } : plan;
}

// ------------------------------------------------------------------ quiet speech

const RATE = 16_000;
const FRAME = 0.02;

/** Loudness of a clip: the 95th percentile of 20 ms frame levels (≈ the level of its speech) and the sample peak, dBFS. */
export function speechLevel(pcm: Float32Array, rate = RATE): { p95Db: number; peakDb: number } {
  const size = Math.max(1, Math.round(rate * FRAME));
  const n = Math.floor(pcm.length / size);
  if (!n) return { p95Db: -120, peakDb: -120 };
  const dbs = new Float64Array(n);
  let peak = 0;
  for (let f = 0; f < n; f++) {
    let sum = 0;
    for (let i = f * size; i < (f + 1) * size; i++) { const v = pcm[i]; sum += v * v; const a = Math.abs(v); if (a > peak) peak = a; }
    dbs[f] = 10 * Math.log10(sum / size + 1e-12);
  }
  dbs.sort();
  return { p95Db: +dbs[Math.min(n - 1, Math.floor(0.95 * (n - 1)))].toFixed(1), peakDb: +(20 * Math.log10(peak + 1e-12)).toFixed(1) };
}

/** Below this the clip is digital silence / hiss: nothing to recognise. */
export const SILENT_DB = -62;
/** The level quiet speech is brought up to (−20 dBFS of the loud frames: what the VAD gates and whisper expect from a normal voice). */
const TARGET_DB = -20;

/**
 * Quiet speech brought to a normal level before the VAD and whisper (a voice recorded at −30…−45 dB: the VAD's absolute gate 0.008 ≈ −42 dB
 * dropped it, so whisper was never run and the captions were empty with no word said). Gain up to +30 dB, never past −1 dBFS of the peak;
 * a clip already loud enough, or silence, is returned as is. Pure (a new array when gained).
 */
export function normalizeSpeech(pcm: Float32Array, rate = RATE): { pcm: Float32Array; gainDb: number; level: { p95Db: number; peakDb: number } } {
  const level = speechLevel(pcm, rate);
  if (level.p95Db <= SILENT_DB || level.p95Db >= TARGET_DB - 4) return { pcm, gainDb: 0, level };
  const gainDb = Math.min(30, TARGET_DB - level.p95Db, -1 - level.peakDb);
  if (gainDb < 3) return { pcm, gainDb: 0, level };
  const g = 10 ** (gainDb / 20);
  const out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = pcm[i] * g;
  return { pcm: out, gainDb: +gainDb.toFixed(1), level };
}

export type SpeechStatus = "ok" | "no_speech" | "failed";

/**
 * What the build says about the captions (never a silent empty result): words → ok; no words and nothing voice-like in the sound (no audio
 * track, silence, the VAD found no speech even after the gain) → «no_speech»; no words though the sound has voice → «failed». Pure.
 */
export function speechOutcome(i: { words: number; hasAudio: boolean; voiced: boolean }): SpeechStatus {
  if (i.words > 0) return "ok";
  return i.hasAudio && i.voiced ? "failed" : "no_speech";
}

// ------------------------------------------------------------------ b-roll

export type BrollPick = { clip: number; start: number; end: number; at: number; why?: string };
export type Seg = { clip: number; start: number; end: number };

/**
 * Pieces of b-roll clips the director put into `segments` (the cut is only the main clip's: they used to be dropped without a trace)
 * → b-roll at the place they had on the director's timeline. Pure.
 */
export function strayBroll(segments: readonly Seg[], main: number): BrollPick[] {
  const out: BrollPick[] = [];
  let at = 0;
  for (const s of segments) {
    const len = s.end - s.start;
    if (!(len > 0)) continue;
    if (s.clip !== main) out.push({ clip: s.clip, start: s.start, end: s.start + Math.min(len, 5), at: +at.toFixed(3), why: "кусок подсъёма из выбора режиссёра" });
    else at += len;
  }
  return out;
}

/** Motion between neighbouring stills of a clip (mean absolute difference of small grey frames, 0..255) at the time between them. */
export type MotionPoint = { t: number; score: number };

/**
 * B-roll placed by rule when b-roll clips were given and no insert came out of the director (owner 10.12: main + 5 b-roll, the reel had
 * none): the speech between the hook (`hook` s) and the call to action (last `tail` s) is covered every `cadence` s by a `len` s piece,
 * the clips taken in turn, each piece from the liveliest part of its clip not used yet (`motion`; the clip's middle when unknown),
 * never over a face range. Pure.
 */
export function autoBroll(o: {
  outSec: number; clips: ReadonlyArray<{ clip: number; duration: number; motion?: readonly MotionPoint[] }>;
  faces?: readonly { start: number; end: number }[]; hook?: number; tail?: number; cadence?: number; len?: number;
}): BrollPick[] {
  const hook = o.hook ?? 2, tail = o.tail ?? 2.5, cadence = o.cadence ?? 4, want = o.len ?? 2.4;
  const usable = o.clips.filter((c) => c.duration >= 1.6);
  if (!usable.length) return [];
  const out: BrollPick[] = [];
  const used = new Map<number, Array<{ start: number; end: number }>>();
  const faces = o.faces ?? [];
  let k = 0;
  for (let at = hook + 0.5; at + 1.5 <= o.outSec - tail; at += cadence) {
    let len = Math.min(want, o.outSec - tail - at);
    // never over a face range: start after it, or end before it
    const f = faces.find((x) => x.start < at + len && x.end > at);
    if (f) { if (f.start - at >= 1.5) len = f.start - 0.1 - at; else continue; }
    if (len < 1.5) continue;
    const c = usable[k++ % usable.length];
    const taken = used.get(c.clip) ?? [];
    const free = (s: number) => s >= 0 && s + len <= c.duration && !taken.some((u) => s < u.end && s + len > u.start);
    const ranked = [...(c.motion ?? [])].filter((m) => m.t > 0.3 && m.t < c.duration - 0.3).sort((a, b) => b.score - a.score).map((m) => m.t - len / 2);
    const candidates = [...ranked, c.duration / 2 - len / 2, 0.3, c.duration - len - 0.3, 0].map((s) => Math.max(0, Math.min(c.duration - len, s)));
    const start = candidates.find(free);
    if (start === undefined) continue;
    taken.push({ start, end: start + len });
    used.set(c.clip, taken);
    out.push({ clip: c.clip, start: +start.toFixed(3), end: +(start + len).toFixed(3), at: +at.toFixed(3), why: "подсъём по правилу (режиссёр не поставил)" });
  }
  return out;
}

/** Motion of a clip from its grey stills (equal size, any order by time). Pure. */
export function motionOf(stills: ReadonlyArray<{ t: number; grey: Uint8Array }>): MotionPoint[] {
  const s = [...stills].sort((a, b) => a.t - b.t);
  const out: MotionPoint[] = [];
  for (let i = 1; i < s.length; i++) {
    const a = s[i - 1].grey, b = s[i].grey;
    const n = Math.min(a.length, b.length);
    if (!n) continue;
    let sum = 0;
    for (let j = 0; j < n; j++) sum += Math.abs(a[j] - b[j]);
    out.push({ t: +((s[i - 1].t + s[i].t) / 2).toFixed(2), score: +(sum / n).toFixed(2) });
  }
  return out;
}

// ------------------------------------------------------------------ build log

/** The build's journal: kept with the project (the doc's `buildLog`) so the next failure is explainable. */
export function buildLogger(max = 80, width = 300) {
  const lines: string[] = [];
  const t0 = Date.now();
  return {
    lines,
    add(line: string) {
      const l = `${((Date.now() - t0) / 1000).toFixed(1)} s · ${line}`.replace(/\s+/gu, " ").slice(0, width);
      if (lines.length < max) lines.push(l);
      else lines[max - 1] = l;
    },
  };
}
