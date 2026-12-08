import type { Word } from './types';

// CAP-IOS: word timings without on-device Whisper (no WebGPU: iPhone Safari and the like). The accurate text comes from the
// cloud per audio piece; here the speech inside each piece is found by its loudness (a plain energy VAD on the decoded PCM),
// and the words are laid onto the spoken stretches in proportion to how long they take to say. Pauses stay empty.
// Pure: no browser APIs, no model.

export type SpeechRegion = { start: number; end: number };
export type TimedChunk = { start: number; end: number };

const FRAME_SEC = 0.02;
/** A quieter stretch shorter than this is a breath between words, not a pause between phrases. */
const BRIDGE_SEC = 0.25;
/** A louder stretch shorter than this is a click or a knock, not speech. */
const MIN_REGION_SEC = 0.1;
const PAD_SEC = 0.03;
/** Below this the loudest part of a piece is silence or room noise (dBFS). */
const SILENCE_DB = -45;
const ABS_FLOOR_DB = -55;
/** No word is shorter than this on screen (when the stretch has room for it). */
export const MIN_WORD_SEC = 0.12;

const percentile = (sorted: Float64Array, p: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))))];

/** Spoken stretches between `from` and `to` (seconds), by 20 ms frame loudness against the piece's own noise floor. */
export function speechRegions(pcm: Float32Array, sampleRate: number, from = 0, to = pcm.length / sampleRate, opts: { loose?: boolean; info?: { evenLoud?: boolean } } = {}): SpeechRegion[] {
  const frame = Math.max(1, Math.round(sampleRate * FRAME_SEC));
  const first = Math.max(0, Math.floor(from * sampleRate)), last = Math.min(pcm.length, Math.ceil(to * sampleRate));
  const count = Math.floor((last - first) / frame);
  if (count <= 0) return [];
  const db = new Float64Array(count);
  for (let f = 0; f < count; f++) {
    let sum = 0;
    const at = first + f * frame;
    for (let i = 0; i < frame; i++) { const v = pcm[at + i]; sum += v * v; }
    db[f] = 10 * Math.log10(sum / frame + 1e-12);
  }
  const sorted = Float64Array.from(db).sort();
  // a low percentile: a dense talking head has few quiet frames, and they still set the floor
  const floor = percentile(sorted, 0.03), peak = percentile(sorted, 0.95);
  if (peak < (opts.loose ? SILENCE_DB - 5 : SILENCE_DB)) return [];
  // an evenly loud piece (speech with hardly a pause, or music under the voice): speech is everything not far below its level
  // `loose` (the recogniser's windows, 08.12): anything that might be speech — a voice over music or room noise sits only a few dB
  // above the floor; what the recogniser is not given is lost, so it errs towards giving it
  // `info.evenLoud`: the piece has hardly a quiet frame (speech over music, a noisy room) — its region edges are not speech onsets
  if (opts.info) opts.info.evenLoud = peak - floor < 6;
  const threshold = opts.loose
    ? Math.max(ABS_FLOOR_DB - 5, peak - floor < 6 ? peak - 20 : floor + Math.max(3, 0.12 * (peak - floor)))
    : Math.max(ABS_FLOOR_DB, peak - floor < 6 ? peak - 15 : floor + Math.max(6, 0.3 * (peak - floor)));
  const startSec = first / sampleRate, frameSec = frame / sampleRate;
  const raw: SpeechRegion[] = [];
  let open = -1;
  for (let f = 0; f <= count; f++) {
    const loud = f < count && db[f] >= threshold;
    if (loud && open < 0) open = f;
    else if (!loud && open >= 0) { raw.push({ start: startSec + open * frameSec, end: startSec + f * frameSec }); open = -1; }
  }
  const merged: SpeechRegion[] = [];
  for (const r of raw) {
    const prev = merged[merged.length - 1];
    if (prev && r.start - prev.end < BRIDGE_SEC) prev.end = r.end;
    else merged.push({ ...r });
  }
  const lo = Math.max(from, 0), hi = Math.min(to, pcm.length / sampleRate);
  return merged
    .filter(r => r.end - r.start >= MIN_REGION_SEC)
    .map(r => ({ start: Math.max(lo, r.start - PAD_SEC), end: Math.min(hi, r.end + PAD_SEC) }));
}

const VOWELS = /[aeiouyàáâãäåæèéêëìíîïòóôõöøùúûüýÿāēīōūăąęėįųıаеёиоуыэюяіїєөүұ]/giu;

/** How long a word takes to say, in rough syllables: vowels, or digits for numbers (each digit is said as 1–2 syllables). */
export function wordWeight(word: string): number {
  const vowels = word.match(VOWELS)?.length ?? 0;
  const digits = word.match(/\p{N}/gu)?.length ?? 0;
  return Math.max(0.6, vowels + digits * 1.5);
}

const tokensOf = (text: string) => text.split(/\s+/u).filter(t => /[\p{L}\p{N}]/u.test(t));

/** Lays the words of one stretch end to end: each gets the minimum, the rest of the stretch is shared by weight. */
function fillRegion(region: SpeechRegion, words: string[], out: Word[]) {
  const span = region.end - region.start;
  const weights = words.map(wordWeight), total = weights.reduce((a, b) => a + b, 0);
  const min = Math.min(MIN_WORD_SEC, span / words.length), spare = Math.max(0, span - min * words.length);
  let at = region.start;
  words.forEach((text, i) => {
    const end = i === words.length - 1 ? region.end : at + min + spare * weights[i] / total;
    out.push({ id: out.length, text, raw: text, start: at, end });
    at = end;
  });
}

/**
 * Word timings for cloud text without Whisper. `texts[i]` is what was said in `chunks[i]` (seconds of `pcm`).
 * Each word goes to the spoken stretch where its share of the piece's speaking time falls; inside a stretch the words
 * follow each other in proportion to their syllables. A piece with text but no stretch found (steady noise) spreads
 * its words over the whole piece. Returns words with ids in order.
 */
export function estimateWordTimings(pcm: Float32Array, sampleRate: number, chunks: TimedChunk[], texts: string[]): Word[] {
  const out: Word[] = [];
  chunks.forEach((chunk, c) => {
    const words = tokensOf(texts[c] ?? '');
    if (!words.length || chunk.end <= chunk.start) return;
    let regions = speechRegions(pcm, sampleRate, chunk.start, chunk.end);
    if (!regions.length) regions = [{ start: chunk.start, end: chunk.end }];
    const speaking = regions.reduce((sum, r) => sum + (r.end - r.start), 0);
    const weights = words.map(wordWeight), total = weights.reduce((a, b) => a + b, 0);
    const perRegion: string[][] = regions.map(() => []);
    let before = 0, region = 0, regionEnd = regions[0].end - regions[0].start;
    words.forEach((word, i) => {
      const middle = (before + weights[i] / 2) / total * speaking;
      while (region < regions.length - 1 && middle >= regionEnd) { region++; regionEnd += regions[region].end - regions[region].start; }
      perRegion[region].push(word);
      before += weights[i];
    });
    regions.forEach((r, i) => { if (perRegion[i].length) fillRegion(r, perRegion[i], out); });
  });
  return out;
}
