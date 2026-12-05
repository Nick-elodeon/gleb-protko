import type { AnalysisCard, IdeaScores, ScoreBasis } from './schema';
import { IE_SCORE_FORMULA } from './taxonomy';

/**
 * scoreV1 (docs/design/IDEA-ENGINE.md §D). Pure functions, no I/O, deterministic.
 * Honesty rules the code enforces:
 *  - values are multiples of 5;
 *  - a score that has no real data behind it (no trend card matched, no own results) can never exceed NO_DATA_CAP (70)
 *    and is marked `capped`, which the UI draws as a dashed bar labelled «оценка ИИ»;
 *  - the spread inside one plan is widened (never invented from nothing) so that ideas stay distinguishable;
 *  - every part that went into a number is kept in `parts`, so the «?» can say what the number is based on.
 */

export const NO_DATA_CAP = 70;
export const MIN_PLAN_SPREAD = 25;
const MAX_STRETCH = 3;
/** IE2.5: stretching may lower a score at most this far under its own basis (was 20; DECISIONS-IE-SCORES.md council 1). */
export const STRETCH_FLOOR = 10;

export type ScoreKey = 'trend' | 'viral' | 'sell';
export type ScoreLevel = 'weak' | 'medium' | 'strong' | 'top';
export type Confidence = 'low' | 'medium' | 'high';
export type PartKind = 'data' | 'ai' | 'rules';
export type ScorePart = { key: string; value: number; weight: number; kind: PartKind };
export type Rubric = Partial<Record<'hook' | 'concrete' | 'share' | 'step' | 'brandFit' | 'season', number>>;

export type RawScore = { raw: number; hasData: boolean; source: 'data' | 'mixed' | 'ai' | 'rules'; dataShare: number; parts: ScorePart[] };
export type RawScores = Record<ScoreKey, RawScore>;

const clamp = (value: number, min = 0, max = 100) => Math.min(max, Math.max(min, value));
export const round5 = (value: number) => Math.round(clamp(value) / 5) * 5;
const rubricToScore = (value: number) => clamp((value - 1) * 25);

export function levelOf(value: number): ScoreLevel {
  return value >= 85 ? 'top' : value >= 65 ? 'strong' : value >= 40 ? 'medium' : 'weak';
}
/** n_eff = own comparable posts + 0.3 × cross-company posts (IE1 has neither, so it is always 0). */
export const effectiveSample = (nOwn: number, nCross: number) => Math.max(0, nOwn) + 0.3 * Math.max(0, nCross);
export function confidenceOf(nEff: number): Confidence { return nEff < 3 ? 'low' : nEff <= 12 ? 'medium' : 'high'; }

function combine(parts: ScorePart[], fallback: number): RawScore {
  const total = parts.reduce((sum, part) => sum + part.weight, 0);
  if (total <= 0) return { raw: fallback, hasData: false, source: 'rules', dataShare: 0, parts: [] };
  const raw = parts.reduce((sum, part) => sum + part.value * part.weight, 0) / total;
  const dataWeight = parts.filter(part => part.kind === 'data').reduce((sum, part) => sum + part.weight, 0);
  const aiWeight = parts.filter(part => part.kind === 'ai').reduce((sum, part) => sum + part.weight, 0);
  const dataShare = dataWeight / total;
  return { raw, hasData: dataWeight > 0, dataShare, source: dataShare >= 0.999 ? 'data' : dataShare > 0 ? 'mixed' : aiWeight > 0 ? 'ai' : 'rules', parts: parts.map(part => ({ ...part, value: Math.round(part.value) })) };
}

const PROOF_VALUE: Record<string, number> = { catalog_price: 80, customer_question: 65, real_photo: 60, own_experience: 60, how_to_step: 55, none: 25 };
const AWARENESS_VALUE: Record<string, number> = { unaware: 25, problem: 45, solution: 65, product: 80, most: 90 };
const TRIGGER_VALUE = [10, 45, 70, 90];
const SEASONAL_CLASSES = new Set(['seasonal', 'holiday', 'seasonal_prep', 'trend_reaction', 'local_event']);

/** Rules-only reading of the hook when the judge is unavailable: a plain attribute check, not a quality claim. */
function ruleHook(analysis: AnalysisCard) {
  const text = analysis.hook.text ?? '';
  let value = 40;
  if (analysis.hook.type) value += 10;
  if (/[?]|\d/.test(text)) value += 10;
  if (text.length >= 15 && text.length <= 90) value += 5;
  return clamp(value);
}

/**
 * Raw (unrounded, uncapped by plan) scores of one idea.
 * `trendStrengths`: strength (0–100, already faded by age) of every trend card the idea references; empty = none matched.
 */
export function rawScores(analysis: AnalysisCard, rubric: Rubric | null, trendStrengths: readonly number[]): RawScores {
  const r = rubric ?? {};
  const hasRubric = (key: keyof Rubric) => typeof r[key] === 'number';

  const trendParts: ScorePart[] = [];
  if (trendStrengths.length) trendParts.push({ key: 'trend_card', value: clamp(Math.max(...trendStrengths)), weight: 0.5, kind: 'data' });
  trendParts.push(hasRubric('season')
    ? { key: 'season_ai', value: rubricToScore(r.season!), weight: 0.3, kind: 'ai' }
    : { key: 'season_rules', value: analysis.topicClass && SEASONAL_CLASSES.has(analysis.topicClass) ? 55 : 30, weight: 0.3, kind: 'rules' });

  const viralParts: ScorePart[] = [
    { key: 'triggers', value: clamp(TRIGGER_VALUE[Math.min(3, analysis.triggers.length)] + (analysis.emotionKind ? 5 : 0)), weight: 0.3, kind: 'rules' },
    hasRubric('hook') ? { key: 'hook_ai', value: rubricToScore(r.hook!), weight: 0.25, kind: 'ai' } : { key: 'hook_rules', value: ruleHook(analysis), weight: 0.25, kind: 'rules' },
  ];
  if (hasRubric('share')) viralParts.push({ key: 'share_ai', value: rubricToScore(r.share!), weight: 0.2, kind: 'ai' });

  const sellParts: ScorePart[] = [];
  if (analysis.awareness) sellParts.push({ key: 'stage', value: AWARENESS_VALUE[analysis.awareness], weight: 0.2, kind: 'rules' });
  const proof = PROOF_VALUE[analysis.proofKind ?? 'none'] ?? 25;
  sellParts.push(hasRubric('concrete')
    ? { key: 'offer_ai', value: (proof + rubricToScore(r.concrete!)) / 2, weight: 0.2, kind: 'ai' }
    : { key: 'offer_rules', value: proof, weight: 0.2, kind: 'rules' });
  const ctaOk = analysis.cta.kind !== null && analysis.cta.kind !== 'none';
  const friction = clamp(30 + (ctaOk ? 15 : 0) + (analysis.behaviorFit ? analysis.behaviorFit.ability * 9 : 0));
  sellParts.push(hasRubric('step')
    ? { key: 'friction_ai', value: (friction + rubricToScore(r.step!)) / 2, weight: 0.15, kind: 'ai' }
    : { key: 'friction_rules', value: friction, weight: 0.15, kind: 'rules' });
  const power = analysis.segment.buyingPower === 'unknown' ? 50 : clamp(60 + (analysis.segment.priceSensitivity === 'low' ? 10 : analysis.segment.priceSensitivity === 'high' ? -10 : 0));
  sellParts.push({ key: 'power', value: power, weight: 0.15, kind: 'rules' });

  return { trend: combine(trendParts, 30), viral: combine(viralParts, 30), sell: combine(sellParts, 30) };
}

/**
 * Plan-level finishing: widen a narrow spread (at most ×3, never from identical values), cap no-data scores at 70, round to 5.
 * Returns the final numbers in the same order as `plan`.
 */
export function finalizePlanScores(plan: readonly RawScores[]): IdeaScores[] {
  const result: IdeaScores[] = plan.map(() => ({ trend: 0, viral: 0, sell: 0 }));
  for (const key of ['trend', 'viral', 'sell'] as const) {
    const values = plan.map(item => item[key].raw);
    let stretched = values;
    if (values.length >= 2) {
      const min = Math.min(...values), max = Math.max(...values);
      if (max > min && max - min < MIN_PLAN_SPREAD) {
        const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
        const factor = Math.min(MAX_STRETCH, MIN_PLAN_SPREAD / (max - min));
        stretched = values.map(value => mean + (value - mean) * factor);
      }
    }
    const bestRaw = Math.max(...values);
    const bestIndex = values.indexOf(bestRaw);
    plan.forEach((item, index) => {
      // Stretching only separates ideas: it never drops a score below 10 or more than STRETCH_FLOOR points under its own basis (a «0» read as «no chance», 2026-12-02),
      // and the plan's best idea never ends below its own raw value (IE2.5): the leader of the plan must not be punished by the spread.
      let value = clamp(Math.max(stretched[index], item[key].raw - STRETCH_FLOOR, Math.min(10, item[key].raw)));
      if (index === bestIndex) value = Math.max(value, clamp(item[key].raw));
      result[index][key] = round5(item[key].hasData ? value : Math.min(NO_DATA_CAP, value));
    });
  }
  return result;
}

/** Weighted plan value of an idea: 0.4·sell + 0.35·viral + 0.25·trend (DECISIONS-IE-SCORES.md). Used to pick and to name the plan's leader. */
export const planValue = (scores: IdeaScores) => 0.4 * scores.sell + 0.35 * scores.viral + 0.25 * scores.trend;

/** Strength 0–100 of a trend card before ageing: how strong its own signal is. Plain, documented rules; no hidden model. */
export function trendCardStrength(card: { source: string; traffic?: string; lift?: number; note?: string }): number {
  if (typeof card.lift === 'number' && card.lift > 0) return clamp(50 + 25 * Math.log(card.lift));
  if (card.source === 'tiktok' || card.note) return 65; // a person added it by hand
  const digits = Number((card.traffic ?? '').replace(/[^\d]/g, ''));
  if (Number.isFinite(digits) && digits > 0) {
    const scaled = /k/i.test(card.traffic ?? '') ? digits * 1_000 : /m/i.test(card.traffic ?? '') ? digits * 1_000_000 : digits;
    return clamp(40 + 8 * Math.log10(Math.max(10, scaled)));
  }
  return 45;
}
/** e^(−days/14), 1 for today and unknown dates are treated as a week old. */
export function trendFreshness(date: string | undefined, now: Date): number {
  const time = date ? Date.parse(date) : Number.NaN;
  const days = Number.isFinite(time) ? Math.max(0, (now.getTime() - time) / 86_400_000) : 7;
  return Math.exp(-days / 14);
}

/** Everything the «?» needs, stored with the idea. */
export function scoreBasisOf(raw: RawScores, extra: { judge: 'ok' | 'unavailable'; rubric: Rubric | null; trends: ScoreBasis['trends']; nOwn?: number; nCross?: number; own?: { format: string; lift: number }; noTrends?: boolean }): ScoreBasis {
  const nOwn = extra.nOwn ?? 0, nCross = extra.nCross ?? 0;
  // `capped` = no real data behind the number: drawn dashed, labelled «оценка ИИ», never above 70.
  const entry = (key: ScoreKey) => ({ source: raw[key].source, capped: !raw[key].hasData, dataShare: raw[key].dataShare, parts: raw[key].parts });
  return {
    formula: IE_SCORE_FORMULA, confidence: confidenceOf(effectiveSample(nOwn, nCross)), judge: extra.judge, nOwn, nCross,
    rubric: extra.rubric && Object.keys(extra.rubric).length ? extra.rubric : null, trends: extra.trends.slice(0, 3), ...(extra.own ? { own: extra.own } : {}), ...(extra.noTrends ? { noTrends: true } : {}),
    trend: entry('trend'), viral: entry('viral'), sell: entry('sell'),
  };
}
