import type { Word } from './types';
import type { CutRange } from './time-map';
import type { QuietWindow } from './quiet-window-detector';

export type BreathCandidate = {
  start: number;
  end: number;
  meanRms: number;
  /** How far the candidate sits above the clip's own background level, in dB. */
  dbAboveFloor: number;
  reason: string;
};

export type BreathOptions = {
  /** Smallest gap between two recognised words worth inspecting. */
  minGapSeconds?: number;
  /** Margin kept clear of every recognised word on both sides. */
  wordGuardSeconds?: number;
  minBreathSeconds?: number;
  maxBreathSeconds?: number;
  /** Candidate must be at least this many times the background RMS (default ≈ +6 dB). */
  floorRatio?: number;
  /** ... and at most this fraction of the median speech RMS (default ≈ −8 dB). */
  speechRatio?: number;
  maxCandidates?: number;
  existingCuts?: readonly CutRange[];
};

function quantile(sorted: number[], q: number): number {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * q)))];
}

/**
 * Propose "possible breath" ranges only inside the gaps between recognised words.
 * This is a loudness heuristic relative to the clip's own background and speech
 * levels; it cannot tell a breath from quiet speech or a fricative, so every
 * result is a suggestion that the user must listen to. Nothing here ever
 * overlaps a recognised word (margin `wordGuardSeconds`), regardless of clip.
 */
export function breathCandidates(
  windows: readonly QuietWindow[],
  words: readonly Word[],
  duration: number,
  options: BreathOptions = {},
): BreathCandidate[] {
  const minGap = options.minGapSeconds ?? 0.22;
  const guard = options.wordGuardSeconds ?? 0.04;
  const minBreath = options.minBreathSeconds ?? 0.12;
  const maxBreath = options.maxBreathSeconds ?? 0.9;
  const floorRatio = options.floorRatio ?? 2;
  const speechRatio = options.speechRatio ?? 0.4;
  const maxCandidates = options.maxCandidates ?? 100;
  if (!Number.isFinite(duration) || duration <= 0 || windows.length < 20 || words.length < 2) return [];
  const sorted = [...words].sort((a, b) => a.start - b.start);
  for (const word of sorted) {
    if (!Number.isFinite(word.start) || !Number.isFinite(word.end) || word.start < 0 || word.end <= word.start || word.end > duration + 0.5) return [];
  }
  const valid = windows.filter(w => Number.isFinite(w.start) && Number.isFinite(w.end) && Number.isFinite(w.rms) && w.end > w.start && w.rms >= 0);
  const inSpeech = (t: number) => sorted.some(word => t >= word.start && t <= word.end);
  const nearSpeech = (t: number) => sorted.some(word => t >= word.start - guard && t <= word.end + guard);
  const speech: number[] = [];
  const background: number[] = [];
  for (const w of valid) {
    const mid = (w.start + w.end) / 2;
    if (inSpeech(mid)) speech.push(w.rms);
    else if (!nearSpeech(mid)) background.push(w.rms);
  }
  if (speech.length < 10 || background.length < 10) return [];
  speech.sort((a, b) => a - b);
  background.sort((a, b) => a - b);
  const speechRms = quantile(speech, 0.5);
  const floorRms = Math.max(quantile(background, 0.1), 1e-5);
  const lower = floorRms * floorRatio;
  const upper = speechRms * speechRatio;
  if (!(upper > lower)) return []; // clip has no usable level separation (e.g. music bed): no basis to propose anything

  const result: BreathCandidate[] = [];
  for (let i = 0; i + 1 < sorted.length && result.length < maxCandidates; i++) {
    const gapStart = sorted[i].end + guard;
    const gapEnd = sorted[i + 1].start - guard;
    if (sorted[i + 1].start - sorted[i].end < minGap || gapEnd - gapStart <= 0) continue;
    const inGap = valid.filter(w => w.start >= gapStart - 1e-6 && w.end <= gapEnd + 1e-6);
    let run: QuietWindow[] = [];
    let best: QuietWindow[] = [];
    for (const w of inGap) {
      if (w.rms >= lower && w.rms <= upper && (!run.length || w.start - run[run.length - 1].end < 0.011)) run.push(w);
      else {
        if (run.length > best.length) best = run;
        run = w.rms >= lower && w.rms <= upper ? [w] : [];
      }
    }
    if (run.length > best.length) best = run;
    if (!best.length) continue;
    const start = best[0].start;
    const end = best[best.length - 1].end;
    if (end - start < minBreath || end - start > maxBreath) continue;
    if (options.existingCuts?.some(cut => start < cut.end && end > cut.start)) continue;
    const meanRms = best.reduce((sum, w) => sum + w.rms, 0) / best.length;
    const dbAboveFloor = 20 * Math.log10(meanRms / floorRms);
    result.push({ start, end, meanRms, dbAboveFloor, reason: `Возможный вдох: ${dbAboveFloor > 30 ? 'заметно громче фона' : `на ${dbAboveFloor.toFixed(0)} дБ громче фона`}, ${(end - start).toFixed(2)} с между словами. Это не точное распознавание: прослушайте.` });
  }
  return result;
}
