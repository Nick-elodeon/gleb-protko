import type { Word } from './types';
import type { CutRange } from './time-map';

export type QuietWindow = { start: number; end: number; rms: number };
export type QuietInterval = { start: number; end: number; averageRms: number };
export type PauseSuggestion = QuietInterval & { reason: string };

export type QuietDetectorOptions = {
  maxRms?: number;
  minQuietSeconds?: number;
  maxIntervals?: number;
  /** Keep a bounded list of 20 ms RMS windows (numbers only, never PCM) for later per-gap analysis. */
  keepWindows?: boolean;
  maxWindows?: number;
};

/** Streaming threshold detector: retains only current run and a bounded result list, never PCM. */
export class QuietWindowDetector {
  private readonly maxRms: number;
  private readonly minQuietSeconds: number;
  private readonly maxIntervals: number;
  private start: number | null = null;
  private end = 0;
  private energy = 0;
  private windows = 0;
  private lastEnd = 0;
  private hasWindow = false;
  private intervals: QuietInterval[] = [];
  private totalIntervals = 0;
  private readonly keepWindows: boolean;
  private readonly maxWindows: number;
  private kept: QuietWindow[] = [];

  constructor(options: QuietDetectorOptions = {}) {
    this.maxRms = options.maxRms ?? 0.003;
    this.minQuietSeconds = options.minQuietSeconds ?? 0.7;
    this.maxIntervals = options.maxIntervals ?? 100;
    this.keepWindows = options.keepWindows ?? false;
    this.maxWindows = options.maxWindows ?? 180_000;
  }

  /** RMS windows retained so far (empty unless `keepWindows`); bounded to `maxWindows`. */
  retainedWindows(): QuietWindow[] {
    return this.kept;
  }

  push(window: QuietWindow): void {
    if (!Number.isFinite(window.start) || !Number.isFinite(window.end) || !Number.isFinite(window.rms) || window.start < 0 || window.end <= window.start || window.rms < 0) return;
    if (this.hasWindow && window.start < this.lastEnd - 1e-6) return;
    if (this.start !== null && window.start - this.lastEnd > 0.05) this.close();
    this.lastEnd = window.end;
    this.hasWindow = true;
    if (this.keepWindows && this.kept.length < this.maxWindows) this.kept.push({ start: window.start, end: window.end, rms: window.rms });
    if (window.rms <= this.maxRms) {
      if (this.start === null) this.start = window.start;
      this.end = window.end;
      this.energy += window.rms;
      this.windows += 1;
    } else {
      this.close();
    }
  }

  finish(): { intervals: QuietInterval[]; totalIntervals: number; truncated: boolean } {
    this.close();
    return { intervals: this.intervals, totalIntervals: this.totalIntervals, truncated: this.totalIntervals > this.maxIntervals };
  }

  private close(): void {
    if (this.start === null) return;
    if (this.end - this.start >= this.minQuietSeconds) {
      this.totalIntervals += 1;
      if (this.intervals.length < this.maxIntervals) this.intervals.push({ start: this.start, end: this.end, averageRms: this.energy / this.windows });
    }
    this.start = null;
    this.end = 0;
    this.energy = 0;
    this.windows = 0;
  }
}

/** Keep only interior quiet ranges, trim their edges, and reject ranges that overlap recognized speech. */
export function pauseSuggestions(
  intervals: readonly QuietInterval[],
  words: readonly Word[],
  duration: number,
  options: { edgeTrimSeconds?: number; minCutSeconds?: number; edgeGuardSeconds?: number; existingCuts?: readonly CutRange[] } = {},
): PauseSuggestion[] {
  const trim = options.edgeTrimSeconds ?? 0.1;
  const minCut = options.minCutSeconds ?? 0.35;
  const edgeGuard = options.edgeGuardSeconds ?? 0.25;
  if (!Number.isFinite(duration) || duration <= 0) return [];
  return intervals.flatMap(interval => {
    if (!Number.isFinite(interval.start) || !Number.isFinite(interval.end) || interval.start < 0 || interval.end > duration || interval.end <= interval.start) return [];
    if (interval.start <= edgeGuard || interval.end >= duration - edgeGuard) return [];
    const start = interval.start + trim;
    const end = interval.end - trim;
    if (end - start < minCut) return [];
    if (options.existingCuts?.some(cut => start < cut.end && end > cut.start)) return [];
    if (words.some(word => Number.isFinite(word.start) && Number.isFinite(word.end) && start < word.end + 0.04 && end > word.start - 0.04)) return [];
    const quietSeconds = interval.end - interval.start;
    return [{ start, end, averageRms: interval.averageRms, reason: `Тихий участок около ${quietSeconds.toFixed(1)} с; проверьте, прежде чем вырезать.` }];
  });
}
