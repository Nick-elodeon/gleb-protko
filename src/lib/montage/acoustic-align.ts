/**
 * Caption timing from the sound, never from a language model's numbers (owner 08.12: «some captions appear before the phrase is said,
 * some after»). Text and timing are two problems:
 *  - the TEXT comes from the best recogniser (Gemini hears Russian and Latvian well) — its segment times are guesses (an LLM drifts by
 *    seconds), and the word times spread inside them by loudness are guesses too;
 *  - the TIMES come from an acoustic model: a small whisper.cpp run with DTW token times (≈ 50 ms) on the same sound.
 * This module maps the good text onto the acoustic words: a monotonic sequence alignment (Needleman–Wunsch) on normalised,
 * transliteration-tolerant keys, with one word heard as two («aiz» + «kari») and two words heard as one. Words with no acoustic
 * counterpart get times interpolated between their matched neighbours, laid on the speech the VAD hears; the result is monotonic,
 * non-overlapping, every word inside the clip with a minimum duration. Pure.
 */
import { distance } from "./glossary";
import { wordWeight } from "./vad-timings";

export type TWord = { text: string; start: number; end: number };
export type Span = { start: number; end: number };

const CYR: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "i", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r",
  с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "c", ч: "ch", ш: "sh", щ: "sh", ъ: "", ы: "y", ь: "", э: "e", ю: "ju", я: "ja", і: "i", ї: "i", є: "e",
};

/** A word as the aligner compares it: lower case, no diacritics (ā → a, ё → e), Cyrillic in Latin letters, only letters and digits. */
export function alignKey(word: string): string {
  const plain = word.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "");
  let out = "";
  for (const ch of plain) out += CYR[ch] ?? ch;
  return out.replace(/[^\p{L}\p{N}]/gu, "");
}

/** 0..1: how alike two keys are (1 − edit distance / longer length). */
export const keySimilarity = (a: string, b: string): number => {
  const m = Math.max(a.length, b.length);
  return m ? 1 - distance(a, b) / m : 1;
};

/** One step of the alignment: script words `a0..a1` (inclusive) ↔ heard words `b0..b1`; a gap has -1 on one side. */
export type AlignStep = { a0: number; a1: number; b0: number; b1: number; sim: number };

const GAP = 0.9;
/** At or above: the same word (misheard endings and case forms included). */
export const MATCH_MIN = 0.5;
const SUB = 1.25;
const SPLIT_MIN = 0.6;
const SPLIT_COST = 0.15;
const SPLIT_GAIN = 0.1;

/**
 * Needleman–Wunsch over the keys: match / substitution (1:1), one script word heard as two (1:2), two script words heard as one (2:1),
 * a skipped script word, a skipped heard word. Returns the steps in order (gaps included). Pure.
 */
export function alignSequences(a: readonly string[], b: readonly string[]): AlignStep[] {
  const n = a.length, m = b.length;
  const W = m + 1;
  const cost = new Float64Array((n + 1) * W).fill(Infinity);
  const move = new Uint8Array((n + 1) * W); // 1 = 1:1, 2 = script gap, 3 = heard gap, 4 = 1:2, 5 = 2:1
  const simOf = new Float64Array((n + 1) * W);
  cost[0] = 0;
  for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) {
    const k = i * W + j;
    if (k === 0) continue;
    let best = Infinity, mv = 0, bs = 0;
    if (i > 0 && j > 0) {
      const s = keySimilarity(a[i - 1], b[j - 1]);
      // a substitution costs less the more the words resemble each other («ASV» / «Aiz» before «ASV» / «vēja»)
      const c = cost[k - W - 1] + (s >= MATCH_MIN ? 1 - s : SUB - 0.5 * s);
      if (c < best) { best = c; mv = 1; bs = s; }
    }
    if (i > 0 && cost[k - W] + GAP < best) { best = cost[k - W] + GAP; mv = 2; bs = 0; }
    if (j > 0 && cost[k - 1] + GAP < best) { best = cost[k - 1] + GAP; mv = 3; bs = 0; }
    // a split counts only when the joined word is clearly closer than either piece alone («три четыре» is not «четыре»)
    if (i > 0 && j > 1) {
      const s = keySimilarity(a[i - 1], b[j - 2] + b[j - 1]);
      if (s >= SPLIT_MIN && s >= Math.max(keySimilarity(a[i - 1], b[j - 1]), keySimilarity(a[i - 1], b[j - 2])) + SPLIT_GAIN) { const c = cost[k - W - 2] + 1 - s + SPLIT_COST; if (c < best) { best = c; mv = 4; bs = s; } }
    }
    if (i > 1 && j > 0) {
      const s = keySimilarity(a[i - 2] + a[i - 1], b[j - 1]);
      if (s >= SPLIT_MIN && s >= Math.max(keySimilarity(a[i - 1], b[j - 1]), keySimilarity(a[i - 2], b[j - 1])) + SPLIT_GAIN) { const c = cost[k - 2 * W - 1] + 1 - s + SPLIT_COST; if (c < best) { best = c; mv = 5; bs = s; } }
    }
    cost[k] = best; move[k] = mv; simOf[k] = bs;
  }
  const steps: AlignStep[] = [];
  for (let i = n, j = m; i > 0 || j > 0;) {
    const k = i * W + j, mv = move[k], s = simOf[k];
    if (mv === 1) { steps.push({ a0: i - 1, a1: i - 1, b0: j - 1, b1: j - 1, sim: s }); i--; j--; }
    else if (mv === 2) { steps.push({ a0: i - 1, a1: i - 1, b0: -1, b1: -1, sim: 0 }); i--; }
    else if (mv === 3) { steps.push({ a0: -1, a1: -1, b0: j - 1, b1: j - 1, sim: 0 }); j--; }
    else if (mv === 4) { steps.push({ a0: i - 1, a1: i - 1, b0: j - 2, b1: j - 1, sim: s }); i--; j -= 2; }
    else { steps.push({ a0: i - 2, a1: i - 1, b0: j - 1, b1: j - 1, sim: s }); i -= 2; j--; }
  }
  return steps.reverse();
}

/** How far a phrase's first word is pulled back to the onset of its speech stretch (s). */
export const PULL = 0.7;
/** The quiet a real onset follows (s): a region edge with less before it is not where speech starts. */
export const ONSET_QUIET = 0.25;
/** Regions covering more of the clip than this: the VAD hears music or room noise as speech, its edges say nothing. */
export const PULL_MAX_COVER = 0.8;

/** How long a word takes to say, roughly (s): used only to bound interpolated words and the end of a matched word. */
const sayDur = (text: string) => 0.1 + 0.13 * wordWeight(text);
/** No caption word is shorter than this when there is room. */
export const MIN_WORD = 0.08;
/** Two words never start at the same instant. */
const MIN_STEP = 0.03;

export type AcousticAlignment = {
  words: TWord[];
  /** script words that found a heard word of the same spelling (≥ MATCH_MIN), and all script words */
  matched: number; total: number;
  /** start shift of every anchored word: acoustic − previous estimate (s) */
  shifts: number[];
};

/**
 * Lays `regions` speech over [lo, hi] and returns the time at which a share `p` (0..1) of the speech in it is reached; without speech in
 * the interval, linear in time.
 */
function speechClock(regions: readonly Span[], lo: number, hi: number): (p: number) => number {
  const parts = regions.map((r) => ({ start: Math.max(lo, r.start), end: Math.min(hi, r.end) })).filter((r) => r.end - r.start > 0.02);
  const total = parts.reduce((a, r) => a + r.end - r.start, 0);
  if (total < 0.05) return (p) => lo + p * (hi - lo);
  return (p) => {
    let left = p * total;
    for (const r of parts) { const d = r.end - r.start; if (left <= d + 1e-9) return r.start + left; left -= d; }
    return parts[parts.length - 1].end;
  };
}

/**
 * The script words (text from the best recogniser; their times are only a fallback) on the acoustic words' times. `heard`: words with
 * acoustic times (whisper DTW); `regions`: the VAD speech; `duration`: the clip. Pure.
 */
export function alignToAcoustic(script: readonly TWord[], heard: readonly TWord[], o: { regions: readonly Span[]; duration: number; weakMin?: number; snap?: number; pull?: number; evenLoud?: boolean }): AcousticAlignment {
  const n = script.length;
  const H = heard.filter((h) => alignKey(h.text));
  if (!n) return { words: [], matched: 0, total: 0, shifts: [] };
  if (!H.length) return { words: script.map((w) => ({ ...w })), matched: 0, total: n, shifts: [] };
  const steps = alignSequences(script.map((w) => alignKey(w.text)), H.map((h) => alignKey(h.text)));
  const weakMin = o.weakMin ?? 0.25;
  const at: Array<{ start: number; end: number } | null> = Array(n).fill(null);
  /** the heard words each anchor took */
  const took: Array<[number, number] | null> = Array(n).fill(null);
  let matched = 0;
  for (const s of steps) {
    if (s.a0 < 0 || s.b0 < 0) continue;
    const h0 = H[s.b0], h1 = H[s.b1];
    if (s.a0 === s.a1) {
      // 1:1 — a substitution is kept as an anchor only when it still resembles the word (a misheard ending, not another word)
      if (s.b0 === s.b1 && s.sim < MATCH_MIN && s.sim < weakMin) continue;
      at[s.a0] = { start: h0.start, end: h1.end }; took[s.a0] = [s.b0, s.b1];
      if (s.sim >= MATCH_MIN) matched++;
    } else {
      // two script words heard as one: the heard word is shared by their syllables
      const w0 = wordWeight(script[s.a0].text), w1 = wordWeight(script[s.a1].text);
      const cut = h0.start + (Math.max(h0.end, h0.start + 0.1) - h0.start) * (w0 / (w0 + w1));
      at[s.a0] = { start: h0.start, end: cut }; at[s.a1] = { start: cut, end: h0.end }; took[s.a0] = took[s.a1] = [s.b0, s.b1];
      matched += 2;
    }
  }
  // an anchor that runs backwards against its neighbours (a repeated word matched far away) is dropped
  let last = -Infinity;
  for (let i = 0; i < n; i++) { const a = at[i]; if (!a) continue; if (a.start + 1e-6 < last) { at[i] = null; took[i] = null; } else last = a.start; }

  const snap = o.snap ?? 0.3;
  const regions = [...o.regions].sort((a, b) => a.start - b.start);
  const inSpeech = (t: number) => regions.find((r) => t >= r.start - 0.02 && t < r.end);
  // a DTW time a little before the speech starts (in the pause) is the onset of the next stretch
  if (snap > 0) for (const a of at) {
    if (!a || inSpeech(a.start)) continue;
    const next = regions.find((r) => r.start > a.start);
    if (next && next.start - a.start <= snap) a.start = next.start;
  }

  const words: TWord[] = script.map((w) => ({ text: w.text, start: w.start, end: w.end }));
  const shifts: number[] = [];
  for (let i = 0; i < n; i++) { const a = at[i]; if (a) { shifts.push(a.start - script[i].start); words[i].start = a.start; words[i].end = a.end; } }

  // runs without an anchor: between the neighbours, on the speech the VAD hears
  const speechStart = regions[0]?.start ?? 0, speechEnd = regions[regions.length - 1]?.end ?? o.duration;
  for (let i = 0; i < n;) {
    if (at[i]) { i++; continue; }
    let e = i; while (e < n && !at[e]) e++;
    const run = script.slice(i, e).map((w) => w.text);
    const need = run.reduce((s, t) => s + sayDur(t), 0);
    const prev = i > 0 ? words[i - 1] : null, next = e < n ? words[e] : null;
    let lo: number, hi: number;
    if (prev && next) { lo = Math.min(prev.end, prev.start + sayDur(prev.text)); hi = next.start; }
    else if (next) { hi = next.start; lo = Math.max(speechStart, hi - need * 1.6); if (!anchorsAny(at)) { lo = speechStart; hi = speechEnd; } }
    else if (prev) { lo = Math.min(prev.end, prev.start + sayDur(prev.text)); hi = Math.min(o.duration, Math.max(lo + need, Math.min(speechEnd, lo + need * 1.6))); }
    else { lo = speechStart; hi = speechEnd; }
    if (hi < lo) hi = lo;
    // heard words nobody took between the neighbours: the acoustic model heard SOMETHING there — the run's words go on those times
    const hFrom = i > 0 && took[i - 1] ? took[i - 1]![1] + 1 : 0, hTo = e < n && took[e] ? took[e]![0] - 1 : H.length - 1;
    // after a sentence end the run starts with the next speech stretch, not in the tail of the previous one
    const afterStop = Boolean(prev && /[.!?…]["»”)]*$/u.test(prev.text));
    const stopReg = afterStop ? regions.find((r) => r.start >= lo && r.start < hi) : undefined;
    if (stopReg) lo = stopReg.start;
    const free = H.slice(hFrom, hTo + 1).filter((h) => h.start >= lo - 0.05 && h.start < hi);
    if (free.length) {
      const L = e - i;
      for (let k = i; k < e; k++) {
        const pos = ((k - i) * free.length) / L, j = Math.floor(pos), f = pos - j;
        const h = free[j], nextT = free[j + 1]?.start ?? Math.min(hi, h.end);
        words[k].start = h.start + f * Math.max(0, nextT - h.start);
        words[k].end = k + 1 < e ? words[k].start + 0.05 : Math.min(hi, Math.max(h.end, words[k].start + 0.05));
      }
      for (let k = i; k + 1 < e; k++) words[k].end = Math.max(words[k].end, words[k + 1].start);
      i = e;
      continue;
    }
    // nothing heard: on the speech the VAD hears
    const clock = speechClock(regions, lo, hi);
    const weights = run.map(wordWeight), total = weights.reduce((a, b) => a + b, 0);
    let acc = 0;
    for (let k = i; k < e; k++) {
      const w = weights[k - i];
      words[k].start = clock(acc / total);
      words[k].end = clock((acc + w) / total);
      acc += w;
    }
    i = e;
  }

  // the first word of a speech stretch starts where the stretch starts: whisper's DTW puts a phrase's first word late after a pause
  // (measured: +0.2–1.7 s). Only when nothing else was heard between the onset and that word (a filler the text left out — «эээ, ну» —
  // keeps the caption where the word is). A short word-less blob right before the stretch (the VAD split a soft onset) belongs to it.
  // never on a clip whose VAD edges are not speech onsets (music under the voice: one region from t ≈ 0, review 08.12)
  const cover = regions.reduce((a, r) => a + Math.max(0, r.end - r.start), 0) / Math.max(o.duration, 1e-6);
  const pull = o.evenLoud || cover > PULL_MAX_COVER ? 0 : o.pull ?? PULL;
  const usedH = new Set<number>();
  for (const t of took) if (t) for (let j = t[0]; j <= t[1]; j++) usedH.add(j);
  if (pull > 0) for (let i = 0; i < n; i++) {
    const w = words[i];
    const k = regions.findIndex((r) => w.start >= r.start - 0.02 && w.start < r.end);
    if (k < 0) continue;
    const prevStart = i > 0 ? words[i - 1].start : -Infinity;
    if (prevStart >= regions[k].start - 0.02) continue;
    let onset = regions[k].start;
    for (let q = k - 1; q >= 0 && regions[q].start > prevStart + 0.05 && onset - regions[q].end <= 0.5 && w.start - regions[q].start <= pull; q--) onset = regions[q].start;
    if (w.start - onset > pull) continue;
    // a real onset: not the clip's first instant, and at least ONSET_QUIET of quiet before it
    const q0 = regions.findIndex((r) => r.start === onset);
    const quietFrom = q0 > 0 ? regions[q0 - 1].end : 0;
    if (onset <= 0.1 || onset - quietFrom < ONSET_QUIET) continue;
    if (H.some((h, j) => !usedH.has(j) && h.start >= onset - 0.02 && h.start < w.start - 0.05)) continue;
    w.start = onset;
  }
  return { words: tidyTimes(words, regions, o.duration), matched, total: n, shifts };
}

const anchorsAny = (at: ReadonlyArray<unknown>) => at.some(Boolean);

/**
 * Monotonic starts (at least MIN_STEP apart), every word inside [0, duration], no overlap (a word ends by the next one's start), a word
 * ends where its speech stretch ends (a caption does not hang over a pause) and not later than it takes to say it, at least MIN_WORD long
 * when there is room. Pure.
 */
export function tidyTimes(input: readonly TWord[], regions: readonly Span[], duration: number): TWord[] {
  const w = input.map((x) => ({ ...x, start: Math.max(0, Math.min(duration, x.start)), end: Math.max(0, Math.min(duration, x.end)) }));
  for (let i = 1; i < w.length; i++) if (w[i].start < w[i - 1].start + MIN_STEP) w[i].start = Math.min(duration, w[i - 1].start + MIN_STEP);
  // the end of the clip squeezes the last words back: they still keep their order
  for (let i = w.length - 1; i >= 0; i--) {
    const cap = i === w.length - 1 ? duration : w[i + 1].start - MIN_STEP;
    if (w[i].start > cap) w[i].start = Math.max(0, cap);
  }
  for (let i = 0; i < w.length; i++) {
    const next = i + 1 < w.length ? w[i + 1].start : duration;
    const reg = regions.find((r) => w[i].start >= r.start - 0.02 && w[i].start < r.end);
    let end = Math.min(w[i].end, next, w[i].start + Math.max(1.2, 2 * sayDur(w[i].text)));
    if (reg) end = Math.min(end, Math.max(reg.end + 0.05, w[i].start + MIN_WORD));
    end = Math.max(end, Math.min(next, w[i].start + MIN_WORD));
    w[i].end = +Math.min(end, next, duration).toFixed(3);
    w[i].start = +w[i].start.toFixed(3);
    if (w[i].end < w[i].start) w[i].end = w[i].start;
  }
  return w;
}

/** Median of numbers (0 for none). */
export function median(xs: readonly number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
