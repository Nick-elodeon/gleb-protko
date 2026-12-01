/**
 * «Ремикс» (порт Social Assist `src/lib/remix`): what the planner knows about one source video of the company's own pool.
 * Produced by `run.ts` locally (ffprobe, scene cuts, PCM energy, voiced spans). Words exist only when the person allowed the
 * speech to be transcribed and the gate let it through (never for Polar while `ai.polar_triage_text` is off).
 */
export type RemixSegment = { start: number; end: number };
export type RemixWord = { text: string; start: number; end: number };
export type SourceAnalysis = {
  durationSec: number;
  hasAudio: boolean;
  width: number;
  height: number;
  /** Seconds at which the picture cuts to another scene (ffmpeg scene score above the threshold). */
  sceneCuts: number[];
  /** Loudness of the audio per window, dBFS. */
  energy: { stepSec: number; db: number[] };
  /** Pauses BETWEEN phrases (gaps of the voiced spans): every cut of a remix happens in one of them or at a phrase edge. */
  silences: RemixSegment[];
  /** Whole phrases (voiced spans joined over breaths): a remix never starts or ends inside one. */
  phrases: RemixSegment[];
  words: RemixWord[];
  speechLanguage: 'ru' | 'en' | 'lv' | null;
};

export const SENTENCE_END = /[.!?…]+["')»”]*$/u;
