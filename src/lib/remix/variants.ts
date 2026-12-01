import type { RemixWord, SourceAnalysis } from './analysis';
import { SENTENCE_END } from './analysis';
import { segmentsDuration, type RenderSegment } from './render-plan';
import { fitWholePhrases, wholePhraseSegments } from './phrases';

/**
 * MANUAL-rule planning of the three variants (порт Social Assist REMIX-PLAN §3). No model is called here: the plan is made
 * from the video's own facts (scene cuts, loudness, pauses, words), so nothing about the video leaves the server for it.
 * Every plan goes through `wholePhrases` (a cut never falls inside a phrase), `checkDiversity` and the render guard.
 */
export type Recipe = 'A' | 'B' | 'C';
export type ChipCode = 'length' | 'order' | 'hook' | 'captions' | 'loop' | 'start' | 'pauses';
export type DifferenceChip = { code: ChipCode; value?: string | number };
export type VariantPlan = {
  recipe: Recipe;
  segments: RenderSegment[];
  durationSec: number;
  captions: boolean;
  loop: boolean;
  /** Text taken from the video's own speech, never invented. */
  hook: { text: string } | null;
  chips: DifferenceChip[];
  rationale: string[];
};
export type VariantPlanner = (analysis: SourceAnalysis) => VariantPlan[] | Promise<VariantPlan[]>;

const r2 = (value: number) => Math.round(value * 100) / 100;
/** A variant opens in the editor, which takes up to 60 s: two seconds of margin. */
export const MAX_VARIANT_SEC = 58;
const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));
const STEP = 0.5;

/** Sorted, de-duplicated moments where a cut sounds and looks natural. */
export function cutPoints(a: SourceAnalysis) {
  const starts = new Set<number>([0]), ends = new Set<number>([a.durationSec]);
  for (const cut of a.sceneCuts) { starts.add(r2(cut)); ends.add(r2(cut)); }
  for (const silence of a.silences) { starts.add(r2(silence.end)); ends.add(r2(silence.start)); }
  // Phrase edges (with the same breath of padding as the cut later gets): the planner prefers them, the guard enforces them.
  for (const phrase of a.phrases) { starts.add(r2(Math.max(0, phrase.start - 0.12))); ends.add(r2(Math.min(a.durationSec, phrase.end + 0.15))); }
  a.words.forEach((word, index) => {
    if (SENTENCE_END.test(word.text)) ends.add(r2(word.end + 0.15));
    const previous = a.words[index - 1];
    if (!previous || SENTENCE_END.test(previous.text) || word.start - previous.end > 0.35) starts.add(r2(Math.max(0, word.start - 0.12)));
  });
  const sort = (set: Set<number>) => [...set].filter(v => v >= 0 && v <= a.durationSec).sort((x, y) => x - y);
  return { starts: sort(starts), ends: sort(ends) };
}

const nearest = (points: number[], target: number, within: number) => {
  let best: number | null = null;
  for (const p of points) if (Math.abs(p - target) <= within && (best === null || Math.abs(p - target) < Math.abs(best - target))) best = p;
  return best ?? target;
};

const windowDb = (a: SourceAnalysis, start: number, end: number) => {
  const { stepSec, db } = a.energy;
  const values = db.slice(Math.max(0, Math.floor(start / stepSec)), Math.max(1, Math.ceil(end / stepSec))).filter(Number.isFinite);
  return values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : -90;
};

/** Higher is a better moment: speech density, loudness, a scene starting right at the window, few pauses, cut away from the edge of a word. */
export function momentScore(a: SourceAnalysis, start: number, end: number) {
  const length = Math.max(0.1, end - start);
  const spoken = a.words.filter(w => w.start >= start - 0.05 && w.end <= end + 0.05);
  const density = clamp(spoken.length / length / 3.2, 0, 1);
  const silent = a.silences.reduce((sum, s) => sum + Math.max(0, Math.min(end, s.end) - Math.max(start, s.start)), 0) / length;
  const loud = a.hasAudio ? clamp((windowDb(a, start, end) + 50) / 40, 0, 1) : 0.3;
  const sceneStart = a.sceneCuts.some(c => Math.abs(c - start) < 0.4) ? 1 : 0;
  const cutsInside = a.sceneCuts.filter(c => c > start && c < end).length / length;
  const motion = clamp(cutsInside / 0.6, 0, 1);
  const earlyBias = 1 - clamp(start / Math.max(1, a.durationSec), 0, 1) * 0.25;
  const wordCut = a.words.some(w => (w.start < start && w.end > start + 0.05) || (w.start < end - 0.05 && w.end > end)) ? 0.25 : 0;
  return r2((density * 0.38 + loud * 0.22 + sceneStart * 0.14 + motion * 0.1 + (1 - silent) * 0.16) * earlyBias - wordCut);
}

type Moment = { start: number; end: number; score: number };

/** Best window of `minLen..maxLen` seconds inside [from, to], with both edges snapped to natural cut points. */
export function bestMoment(a: SourceAnalysis, minLen: number, maxLen: number, from = 0, to = a.durationSec): Moment | null {
  if (from > to) return null;
  const { starts, ends } = cutPoints(a);
  const targetLen = (minLen + maxLen) / 2;
  let best: Moment | null = null;
  for (let s = from; s + minLen <= to + 1e-6; s += STEP) {
    const start = clamp(nearest(starts, s, 0.9), from, to);
    const end = clamp(nearest(ends, start + targetLen, Math.max(0.8, (maxLen - minLen) / 2)), start + minLen, Math.min(start + maxLen, to));
    if (end - start < minLen - 1e-6 || end - start > maxLen + 1e-6) continue;
    const score = momentScore(a, start, end);
    if (!best || score > best.score) best = { start: r2(start), end: r2(end), score };
  }
  return best;
}

const wordsIn = (a: SourceAnalysis, start: number, end: number): RemixWord[] => a.words.filter(w => w.start >= start - 0.05 && w.end <= end + 0.05);
const sentenceText = (words: RemixWord[], maxChars: number) => {
  const out: string[] = [];
  for (const word of words) { out.push(word.text.trim()); if (SENTENCE_END.test(word.text)) break; }
  const text = out.join(' ').trim();
  return text.length > maxChars ? '' : text;
};

export const leadingSpeechStart = (a: SourceAnalysis) => {
  // The first word, else the first phrase of the audio (a video whose speech was not transcribed still starts at its speech).
  const first = a.words[0]?.start ?? a.phrases[0]?.start;
  return first !== undefined ? clamp(first - 0.25, 0, a.durationSec) : 0;
};

/** Output-time words for the segments (what the caption layer draws). */
export function wordsForSegments(words: RemixWord[], segments: RenderSegment[]): RemixWord[] {
  const out: RemixWord[] = [];
  let offset = 0;
  for (const segment of segments) {
    for (const word of words) {
      if (word.start >= segment.start - 0.02 && word.end <= segment.end + 0.08) {
        out.push({ text: word.text, start: r2(offset + Math.max(0, word.start - segment.start)), end: r2(offset + Math.min(segment.end - segment.start, word.end - segment.start)) });
      }
    }
    offset += segment.end - segment.start;
  }
  return out;
}

function finish(recipe: Recipe, segments: RenderSegment[], flags: { captions: boolean; loop: boolean; hook: string }, rationale: string[]): VariantPlan {
  const durationSec = r2(segmentsDuration(segments));
  const chips: DifferenceChip[] = [{ code: 'length', value: Math.round(durationSec) }];
  if (flags.hook) chips.push({ code: 'hook' });
  if (segments.length > 1 && segments.some((s, i) => i > 0 && s.start < segments[i - 1].start)) chips.push({ code: 'order' });
  if (flags.captions) chips.push({ code: 'captions' });
  if (flags.loop) chips.push({ code: 'loop' });
  chips.push({ code: 'start', value: r2(segments[0].start) });
  return { recipe, segments: segments.map(s => ({ start: r2(s.start), end: r2(s.end) })), durationSec, captions: flags.captions, loop: flags.loop, hook: flags.hook ? { text: flags.hook } : null, chips, rationale };
}

/** The same plan with other segments (the person's options: scene order, trimmed pauses). Length, order and start chips are recomputed; `extra` chips are appended. */
export function rebuildPlan(plan: VariantPlan, segments: RenderSegment[], flags: { captions?: boolean } = {}, extra: DifferenceChip[] = [], note?: string): VariantPlan {
  const next = finish(plan.recipe, segments, { captions: flags.captions ?? plan.captions, loop: plan.loop, hook: plan.hook?.text ?? '' }, note ? [...plan.rationale, note] : plan.rationale);
  return { ...next, chips: [...next.chips, ...extra] };
}

/** A «Вопрос и петля»: 7-9 s from the best moment with soft audio fades at the seam so the replay does not click. */
export function planRecipeA(a: SourceAnalysis): VariantPlan {
  // The loop is "the best moment", not the intro: the story version (C) owns the beginning, so A starts later when the video is long enough.
  const skipIntro = a.durationSec >= 14 ? leadingSpeechStart(a) + 2 : 0;
  const moment = bestMoment(a, Math.min(7, a.durationSec), Math.min(9, a.durationSec), skipIntro) ?? bestMoment(a, Math.min(7, a.durationSec), Math.min(9, a.durationSec)) ?? { start: 0, end: Math.min(8, a.durationSec), score: 0 };
  const spoken = wordsIn(a, moment.start, moment.end);
  // No separate hook text: with captions the question (if the video asks one) is already the first caption on screen.
  return finish('A', [{ start: moment.start, end: moment.end }], { captions: spoken.length > 0, loop: true, hook: '' }, [`best moment score ${moment.score}`]);
}

/** B «Результат вперёд»: the payoff (best 3-4 s of the last part) first, then the beginning up to 15-20 s. */
export function planRecipeB(a: SourceAnalysis): VariantPlan {
  const D = a.durationSec;
  const target = clamp(D * 0.75, 12, 18);
  const payoffFrom = Math.max(D * 0.55, 3);
  const payoff = bestMoment(a, Math.min(3, D / 3), Math.min(4.5, D / 2), payoffFrom, D) ?? { start: Math.max(0, D - 3.5), end: D, score: 0 };
  const { ends } = cutPoints(a);
  const setupStart = leadingSpeechStart(a);
  const budget = Math.max(2, target - (payoff.end - payoff.start));
  const ceiling = payoff.start - 0.1;
  const snapped = nearest(ends.filter(e => e <= ceiling), setupStart + budget, 2.5);
  const setupEnd = Math.min(ceiling, Math.max(setupStart + 1.5, snapped));
  const segments: RenderSegment[] = setupEnd - setupStart >= 1.5
    ? [{ start: payoff.start, end: payoff.end }, { start: setupStart, end: setupEnd }]
    : [{ start: payoff.start, end: payoff.end }];
  const spoken = wordsIn(a, payoff.start, payoff.end);
  return finish('B', segments, { captions: false, loop: false, hook: sentenceText(spoken, 70) }, [`payoff ${payoff.start}-${payoff.end}, then the setup from ${r2(setupStart)}`]);
}

/** C «История»: about 30 s in the original order from the first spoken word, with captions. */
export function planRecipeC(a: SourceAnalysis): VariantPlan {
  const D = a.durationSec;
  const start = leadingSpeechStart(a);
  const { ends } = cutPoints(a);
  const goal = Math.min(30, D - start);
  const end = clamp(nearest(ends, start + goal, 3), start + Math.min(8, D - start), Math.min(D, start + 33));
  return finish('C', [{ start, end }], { captions: a.words.length > 0, loop: false, hook: '' }, [`story from ${r2(start)} to ${r2(end)}`]);
}

export type PairReport = { a: Recipe; b: Recipe; dims: ChipCode[]; ok: boolean };
export type DiversityReport = { ok: boolean; pairs: PairReport[] };

const sameOrder = (x: VariantPlan, y: VariantPlan) => JSON.stringify(orderSignature(x)) === JSON.stringify(orderSignature(y));
const orderSignature = (plan: VariantPlan) => plan.segments.map(s => Math.round(s.start / 4));
const hookKey = (plan: VariantPlan) => (plan.hook?.text ?? '').toLowerCase();

/**
 * "Three truly different versions": every pair must differ in at least two of start (>= 2 s), length (>= 3 s),
 * order of scenes, captions on/off, hook text. Plans from any planner (manual or LLM) go through this.
 */
export function checkDiversity(plans: VariantPlan[]): DiversityReport {
  const pairs: PairReport[] = [];
  for (let i = 0; i < plans.length; i++) for (let j = i + 1; j < plans.length; j++) {
    const x = plans[i], y = plans[j];
    const dims: ChipCode[] = [];
    if (Math.abs(x.segments[0].start - y.segments[0].start) >= 2) dims.push('start');
    if (Math.abs(x.durationSec - y.durationSec) >= 3) dims.push('length');
    if (!sameOrder(x, y) && (x.segments.length !== y.segments.length || x.segments.some((s, k) => Math.abs(s.start - y.segments[k].start) >= 2))) dims.push('order');
    if (x.captions !== y.captions) dims.push('captions');
    if (hookKey(x) !== hookKey(y)) dims.push('hook');
    pairs.push({ a: x.recipe, b: y.recipe, dims, ok: dims.length >= 2 });
  }
  return { ok: pairs.every(p => p.ok), pairs };
}

export type PlanResult = { plans: VariantPlan[]; diversity: DiversityReport; dropped: Recipe[] };

/**
 * The plan with every segment moved onto whole phrases (start at a phrase start, end at a phrase end, a breath of padding, never into
 * the neighbour). Overlaps this creates are removed on a pause; a segment that becomes too short is dropped.
 */
export function wholePhrases(plan: VariantPlan, a: SourceAnalysis): VariantPlan {
  const segments = fitWholePhrases(wholePhraseSegments(plan.segments, a.phrases, a.durationSec), a.phrases, MAX_VARIANT_SEC);
  if (!segments.length) return plan;
  const same = segments.length === plan.segments.length && segments.every((s, i) => s.start === plan.segments[i].start && s.end === plan.segments[i].end);
  if (same) return plan;
  // Captions only where there are words; the hook stays the speech of the (now whole) payoff.
  return rebuildPlan(plan, segments, { captions: plan.captions && wordsForSegments(a.words, segments).length > 0 });
}

/** The manual planner. If a pair is too alike the later recipe is dropped; fewer than two distinct variants is an error for the caller. */
export const planManualVariants = (a: SourceAnalysis): VariantPlan[] => [planRecipeA(a), planRecipeB(a), planRecipeC(a)].map(plan => wholePhrases(plan, a));

export function selectDistinct(plans: VariantPlan[]): PlanResult {
  const kept: VariantPlan[] = [];
  const dropped: Recipe[] = [];
  for (const plan of plans) {
    if (kept.every(other => checkDiversity([other, plan]).ok)) kept.push(plan); else dropped.push(plan.recipe);
  }
  return { plans: kept, diversity: checkDiversity(kept), dropped };
}
