import { NO_DATA_CAP, round5 } from '@/lib/content/ie/scores';
import { buildTimeMap, sourceToOutput, type TimeMap } from './time-map';
import { isV2Plan, type ClaudeAnimation, type ClaudeMontagePlan, type ClaudeWord, type MontageGenre } from './claude/plan';
import { ctaAnimations, genreKeepPauses, GENRE_RULES } from './genre-rules';
import { animationTexts, animationsShowNumbers, unsupportedAnimationNumbers } from './plan-facts';

/**
 * MONTAGE-GENRES MG4: the three scores of a finished montage, 0..100 (§6). Pure functions, no I/O, no model call here.
 * The model never writes a number: everything below is measured by code on the plan AS THE CLIENT LEFT IT, in output time
 * (after the cuts). The only soft input is the optional judge rubric (1..5, Haiku, server/montage-judge.ts); without it its weight goes to the other terms.
 * Honesty, enforced here and not in the UI:
 *  - values are multiples of 5 (round5 of the idea engine);
 *  - no real outcome data exists yet (MG5 brings it), so every scale stops at NO_DATA_CAP (70) and is marked `estimate` (dashed bar, «оценка ИИ»);
 *  - a scale that has fewer than two measurable terms is `null`, drawn as «—», never a made-up number;
 *  - a number on a plaque that nobody said caps «Продающая сила» at 30 and raises a warning.
 * The weights are assumptions `[допущение]`, to be calibrated on MontageRun data (§6.5). Change them only by adding montageScoreV2.
 */
export const MONTAGE_SCORE_VERSION = 'montageScoreV1';
export type MontageScoreKey = 'hook' | 'tempo' | 'sell';
export const MONTAGE_SCORE_KEYS: readonly MontageScoreKey[] = ['hook', 'tempo', 'sell'];
/** Genres whose goal is to sell (§6.1): the third scale is their goal; for the others it is shown as «not the genre's goal». */
export const SELLING_GENRES: readonly MontageGenre[] = ['expert_tip', 'tutorial', 'product_review', 'case_result', 'ugc_ad', 'promo'];
/** Genres for which a missing payoff beat is a gap (a sketch without a punchline, a case without a result...). */
const PAYOFF_GENRES: readonly MontageGenre[] = ['comedy_sketch', 'story', 'case_result', 'before_after', 'tutorial', 'product_review', 'ugc_ad', 'myth_truth'];
/** Genres A, C, D, E carry captions on the speech (§3.0); in B (show) the picture speaks and the captions are not part of the score. */
const CAPTION_GENRES: readonly MontageGenre[] = ['talking_head', 'expert_tip', 'listicle', 'myth_truth', 'news_reaction', 'comedy_sketch', 'meme_trend', 'story', 'vlog', 'ugc_ad', 'promo', 'interview_clip', 'bts'];
const DEMO_GENRES: readonly MontageGenre[] = ['tutorial', 'product_review', 'ugc_ad'];

export type JudgeRubric = { hook?: number; concrete?: number };
export type ReasonCode =
  | 'firstWord' | 'hookVisual' | 'hookWords' | 'hookPattern' | 'judgeHook'
  | 'pace' | 'deadAir' | 'length' | 'payoff' | 'captions' | 'overload'
  | 'cta' | 'product' | 'numbers' | 'demo' | 'judgeConcrete' | 'sellGenre';
/** One line of the «?»: what was measured, whether it is good, and the numbers to say it with (formatted by the copy file). */
export type Reason = { code: ReasonCode; ok: boolean; params: Record<string, string | number> };
export type ScoreEntry = {
  value: number | null; /** capped at 70 and dashed: nothing real behind it yet */ estimate: boolean; source: 'rules' | 'mixed' | 'data'; reasons: Reason[];
  /** the rules score before the cap (rounded, may be above 70): the starting point the brand's own results move (MG5); absent when nothing is measurable */
  prior?: number;
  /** MG5: set only by applyOutcomeData: how many of the brand's own published montages stand behind the number, and whether they are of this genre */
  data?: { n: number; scope: 'genre' | 'brand' };
};
export type Span = { startSec: number; endSec: number };
/** A concrete thing the client can do in one tap. `ai` tips ask the model (they use an edit); the others change the plan locally for free. */
export type Tip = {
  id: string; kind: 'cut' | 'removeAnim' | 'captions' | 'ask'; scale: MontageScoreKey; gain: number; ai: boolean; params: Record<string, string | number>;
  cut?: Span; names?: string[]; ranges?: Span[]; ask?: 'hook' | 'cta' | 'overload';
};
export type ScoreWarning = { code: 'unsupportedNumber'; names: string[]; numbers: string[] };
export type MontageScoreSet = {
  version: typeof MONTAGE_SCORE_VERSION; /** true only when the brand's own published montages back at least one scale (MG5) */ hasData: boolean; judge: 'used' | 'none'; genre?: MontageGenre; outputSec: number | null;
  scores: Record<MontageScoreKey, ScoreEntry>; selling: boolean; warnings: ScoreWarning[]; tips: Tip[];
};
export type ScoreInput = {
  plan: ClaudeMontagePlan; words: ClaudeWord[]; /** source duration, seconds */ duration: number;
  /** the speech and the client's request: the only places a number on a plaque may come from */ sourceText: string;
  /** confirmed catalogue names; absent = the product term is not measured */ products?: string[]; judge?: JudgeRubric | null;
};

const EPS = 1e-6;
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
/** 1 at or below `lo`, 0 at or above `hi`, a straight line between. */
const falling = (x: number, lo: number, hi: number) => clamp01((hi - x) / (hi - lo));
const rubric = (n: number | undefined) => typeof n === 'number' && Number.isFinite(n) ? clamp01((Math.min(5, Math.max(1, n)) - 1) / 4) : null;

type Part = { reason: Reason['code']; weight: number; value: number | null; ai?: boolean; params?: Record<string, string | number> };
function combine(parts: Part[]): ScoreEntry {
  const live = parts.filter((p): p is Part & { value: number } => p.value !== null);
  const total = live.reduce((sum, p) => sum + p.weight, 0);
  const reasons: Reason[] = live.map(p => ({ code: p.reason, ok: p.value >= 0.6, params: p.params ?? {} }));
  if (live.length < 2 || total <= 0) return { value: null, estimate: true, source: 'rules', reasons };
  const raw = 100 * live.reduce((sum, p) => sum + p.weight * p.value, 0) / total;
  return { value: round5(Math.min(raw, NO_DATA_CAP)), estimate: true, source: live.some(p => p.ai) ? 'mixed' : 'rules', reasons, prior: Math.round(raw) };
}

const empty = (genre?: MontageGenre): MontageScoreSet => ({
  version: MONTAGE_SCORE_VERSION, hasData: false, judge: 'none', ...(genre ? { genre } : {}), outputSec: null, selling: Boolean(genre && SELLING_GENRES.includes(genre)),
  scores: { hook: { value: null, estimate: true, source: 'rules', reasons: [] }, tempo: { value: null, estimate: true, source: 'rules', reasons: [] }, sell: { value: null, estimate: true, source: 'rules', reasons: [] } },
  warnings: [], tips: [],
});

const QUESTION = /(?:^|[\s«"„])(?:почему|как|что|зачем|сколько|когда|кто|где|какой|why|how|what|when|who|where|kāpēc|kā|kas|cik|kad|kur)(?=[\s,?»"“]|$)/iu;
const PATTERN_CHECK: Partial<Record<string, RegExp>> = {
  mistake: /ошибк|ошибоч|mistake|wrong|kļūd/iu, myth: /миф|myth|mīt/iu, pov: /\bpov\b|когда (?:ты|вы|клиент|тебе)|when (?:you|a|the)|kad (?:tu|jūs|klients)/iu,
  conflict: /(?:^|\s)(?:но|а на самом деле|против|but|however|vs|bet|tomēr)(?=\s|$)|\bversus\b/iu,
  promise: /научу|покажу|узнаешь|узнаете|секрет|как (?:сделать|выбрать|найти)|how to|i(?:'|’)ll show|you(?:'|’)ll learn|parādīšu|uzzināsi|kā (?:izvēlēties|izdarīt)/iu,
};
const SPELLED_NUMBER = /(?:^|\s)(?:один|два|три|четыре|пять|шесть|семь|восемь|девять|десять|one|two|three|four|five|six|seven|eight|nine|ten|viens|divi|trīs|četri|pieci|seši|septiņi|astoņi|deviņi|desmit)(?=\s|$)/iu;
const wordCount = (text: string) => text.split(/\s+/u).filter(Boolean).length;

const mmss = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

export function montageScoreV1(input: ScoreInput): MontageScoreSet {
  const { plan, duration } = input;
  const genre = plan.genre;
  if (!(duration > 0)) return empty(genre);
  const v2 = isV2Plan(plan.planVersion);
  const rule = genre ? GENRE_RULES[genre] : null;
  const validCuts = plan.cuts.filter(c => Number.isFinite(c.startSec) && Number.isFinite(c.endSec) && c.endSec - c.startSec > EPS && c.startSec >= 0 && c.endSec <= duration);
  let map: TimeMap;
  try { map = buildTimeMap(duration, validCuts.map(c => ({ start: c.startSec, end: c.endSec }))); } catch { return empty(genre); }
  const out = map.outputDuration;
  const at = (t: number) => map.kept.reduce((sum, seg) => sum + Math.max(0, Math.min(t, seg.sourceEnd) - seg.sourceStart), 0);

  const words = [...input.words].filter(w => w.e > w.s).sort((a, b) => a.s - b.s).filter(w => sourceToOutput(map, (w.s + w.e) / 2) !== null);
  const spoken = words.map(w => ({ ...w, os: at(w.s), oe: at(w.e) }));
  const anims = plan.animations.filter(a => a.endSec > a.startSec).map(a => ({ a, os: at(a.startSec), oe: at(a.endSec) }));
  const products = (input.products ?? []).map(p => p.trim().toLowerCase()).filter(p => p.length >= 3);
  const judgeHook = rubric(input.judge?.hook), judgeConcrete = rubric(input.judge?.concrete);
  const tips: Tip[] = [];
  const warnings: ScoreWarning[] = [];

  // ---- Hook: the first two seconds ----
  const tFirst = spoken[0]?.os;
  const hookAnim = anims.find(x => x.os <= 0.3 && x.oe - x.os >= 1.2);
  const burnedIn = Boolean(plan.beats?.hook?.burnedIn) && plan.captions.hiddenRanges.some(r => at(r.startSec) < 2 && at(r.endSec) > at(r.startSec));
  const hookVisual = Boolean(hookAnim) || burnedIn;
  const firstAnim = hookAnim ?? anims.find(x => x.os < 2);
  const firstAnimText = firstAnim ? animationTexts(firstAnim.a).join(' ') : '';
  const hookWordCount = firstAnim ? wordCount(firstAnimText) : null;
  const phrase = spoken.filter(w => w.os < 3).map(w => w.w).join(' ');
  const hookText = `${phrase} ${anims.filter(x => x.os < 3).map(x => animationTexts(x.a).join(' ')).join(' ')}`;
  const pattern = plan.beats?.hook?.pattern;
  const verified = (() => {
    if (!pattern) return false;
    if (pattern === 'number') return /\d/u.test(hookText) || SPELLED_NUMBER.test(hookText);
    if (pattern === 'question') return /\?/u.test(hookText) || QUESTION.test(phrase);
    if (pattern === 'product_reveal') return products.some(p => hookText.toLowerCase().includes(p));
    const re = PATTERN_CHECK[pattern];
    return re ? re.test(hookText) : false; // result_first and story_peak cannot be checked from words: not verified = 0 (§6.2)
  })();
  const hook = combine([
    { reason: 'firstWord', weight: 25, value: tFirst === undefined ? null : falling(tFirst, 0.4, 1.5), params: { sec: tFirst === undefined ? 0 : +tFirst.toFixed(1) } },
    { reason: 'hookVisual', weight: 20, value: hookVisual ? 1 : 0 },
    { reason: 'hookWords', weight: 10, value: hookWordCount === null ? null : hookWordCount >= 2 && hookWordCount <= 6 ? 1 : 0, params: { n: hookWordCount ?? 0 } },
    { reason: 'hookPattern', weight: 20, value: v2 ? (verified ? 1 : 0) : null },
    { reason: 'judgeHook', weight: 25, value: judgeHook, ai: true, params: { n: input.judge?.hook ?? 0 } },
  ]);
  if (!hookVisual && hook.value !== null) tips.push({ id: 'hook', kind: 'ask', scale: 'hook', ai: true, gain: 20, params: {}, ask: 'hook' });

  // ---- Pace and retention: rhythm, dead air, length, payoff, captions, overload ----
  const keepSpans: Span[] = [...(plan.keepPauses ?? []), ...(genre ? genreKeepPauses(plan, input.words, duration) : [])];
  const keptPieces = (from: number, to: number): Span[] => map.kept.flatMap(seg => {
    const a = Math.max(from, seg.sourceStart), b = Math.min(to, seg.sourceEnd);
    return b - a > EPS ? [{ startSec: a, endSec: b }] : [];
  });
  const overlaps = (s: Span, list: Span[]) => list.some(k => k.endSec > s.startSec + EPS && k.startSec < s.endSec - EPS);
  let deadSec = 0, worst: Span | null = null;
  if (spoken.length >= 2) {
    const edges: Span[] = [{ startSec: 0, endSec: spoken[0].s }, ...spoken.slice(1).map((w, i) => ({ startSec: spoken[i].e, endSec: w.s })), { startSec: spoken.at(-1)!.e, endSec: duration }];
    for (const gap of edges) {
      const pieces = keptPieces(gap.startSec, gap.endSec).filter(p => !overlaps(p, keepSpans));
      const length = pieces.reduce((sum, p) => sum + p.endSec - p.startSec, 0);
      if (length <= 0.35) continue;
      deadSec += length;
      for (const p of pieces) if (!worst || p.endSec - p.startSec > worst.endSec - worst.startSec) worst = p;
    }
  }
  const deadRatio = out > 0 ? deadSec / out : 0;
  if (worst && worst.endSec - worst.startSec >= 0.5 && deadRatio > 0.03) {
    const cut = { startSec: +(worst.startSec + 0.1).toFixed(2), endSec: +(worst.endSec - 0.1).toFixed(2) };
    tips.push({ id: 'cut-pause', kind: 'cut', scale: 'tempo', ai: false, gain: 20 * Math.min(1, deadRatio / 0.12), params: { sec: +(worst.endSec - worst.startSec).toFixed(1), at: mmss(worst.startSec) }, cut });
  }

  // events: a cut, the start of a plaque, the start of a zoom (visual events of §3.0), merged within 0.3 s
  const events = [...validCuts.map(c => at(c.startSec)), ...anims.map(x => x.os), ...(plan.zooms ?? []).map(z => at(z.startSec))].filter(t => t > 0 && t < out).sort((a, b) => a - b)
    .reduce<number[]>((list, t) => { if (!list.length || t - list.at(-1)! >= 0.3) list.push(t); return list; }, []);
  const gaps = [0, ...events, out].slice(1).map((t, i) => t - [0, ...events, out][i]);
  const pace = rule && out > 0 ? clamp01(gaps.filter(g => g >= rule.pace[0] / 2 && g <= rule.pace[1]).length / gaps.length - 0.5 * (gaps.filter(g => g > 2 * rule.pace[1]).length / gaps.length)) : null;
  const length = rule ? clamp01(out >= rule.ideal[0] && out <= rule.ideal[1] ? 1 : out < rule.ideal[0] ? 1 - (rule.ideal[0] - out) / (rule.ideal[0] * 0.5) : 1 - (out - rule.ideal[1]) / (rule.ideal[1] * 0.5)) : null;

  const payoffBeat = plan.beats?.payoff;
  let payoff: number | null = null;
  if (v2 && genre) {
    if (payoffBeat) {
      const startsInTime = at(payoffBeat.startSec) <= 0.9 * out;
      const reaction = genre === 'comedy_sketch' ? at(Math.min(duration, payoffBeat.endSec + 0.5)) - at(payoffBeat.endSec) >= 0.45 : true;
      payoff = startsInTime && reaction ? 1 : 0;
    } else payoff = PAYOFF_GENRES.includes(genre) ? 0 : null;
  }

  const captionsOn = Boolean(genre && CAPTION_GENRES.includes(genre)) && spoken.length > 0;
  const fullscreen = plan.animations.filter(a => a.fullscreen && a.endSec > a.startSec).map(a => ({ startSec: a.startSec, endSec: a.endSec }));
  const hidden: Span[] = [...plan.captions.hiddenRanges.map(r => ({ startSec: r.startSec, endSec: r.endSec })), ...fullscreen];
  const speechTotal = spoken.reduce((sum, w) => sum + (w.e - w.s), 0);
  const overlapLen = (w: { s: number; e: number }, list: Span[]) => list.reduce((sum, r) => sum + Math.max(0, Math.min(w.e, r.endSec) - Math.max(w.s, r.startSec)), 0);
  const coverage = captionsOn && speechTotal > 0 ? clamp01(1 - spoken.reduce((sum, w) => sum + Math.min(w.e - w.s, overlapLen(w, hidden)), 0) / speechTotal) : null;
  if (coverage !== null && coverage < 0.85) {
    // only the ranges the model hid on its own (not under a full-screen plaque, not at the hook or the end where a burned-in text may sit) can be shown with one tap
    const free = plan.captions.hiddenRanges.filter(r => at(r.startSec) >= 2.5 && at(r.endSec) <= 0.85 * out && !overlaps(r, fullscreen)).map(r => ({ startSec: r.startSec, endSec: r.endSec }));
    const back = spoken.reduce((sum, w) => sum + Math.min(w.e - w.s, overlapLen(w, free)), 0) / speechTotal;
    if (free.length && back >= 0.05) tips.push({ id: 'captions', kind: 'captions', scale: 'tempo', ai: false, gain: 15 * (1 - coverage / 0.85), params: { pct: Math.round(back * 100) }, ranges: free });
  }

  // overload: two non-full-screen plaques on screen together, or more plaques than the genre's rhythm carries
  const small = anims.filter(x => !x.a.fullscreen);
  const pts = [...new Set(small.flatMap(x => [x.os, x.oe]))].sort((a, b) => a - b);
  let overlapOut = 0;
  for (let i = 1; i < pts.length; i++) if (small.filter(x => x.os < pts[i] - EPS && x.oe > pts[i - 1] + EPS).length >= 2) overlapOut += pts[i] - pts[i - 1];
  const norm = out / (rule ? rule.pace[1] : 3);
  const overload = out > 0 ? clamp01(Math.max(overlapOut / out * 2, norm > 0 ? (anims.length / norm - 1.5) / 1.5 : 0)) : 0;
  if (overload > 0.4) tips.push({ id: 'overload', kind: 'ask', scale: 'tempo', ai: true, gain: 10 * overload, params: {}, ask: 'overload' });

  const tempo = combine([
    { reason: 'pace', weight: 25, value: pace, params: { pct: Math.round((gaps.length && rule ? gaps.filter(g => g >= rule.pace[0] / 2 && g <= rule.pace[1]).length / gaps.length : 0) * 100) } },
    { reason: 'deadAir', weight: 20, value: spoken.length >= 2 ? 1 - Math.min(1, deadRatio / 0.12) : null, params: { pct: Math.round(deadRatio * 100), sec: +deadSec.toFixed(1) } },
    { reason: 'length', weight: 15, value: length, params: { sec: Math.round(out), lo: rule?.ideal[0] ?? 0, hi: rule?.ideal[1] ?? 0 } },
    { reason: 'payoff', weight: 15, value: payoff },
    { reason: 'captions', weight: 15, value: coverage === null ? null : clamp01(coverage / 0.85), params: { pct: Math.round((coverage ?? 0) * 100) } },
    { reason: 'overload', weight: 10, value: out > 0 && anims.length ? 1 - overload : null },
  ]);

  // ---- Selling power ----
  const selling = Boolean(genre && SELLING_GENRES.includes(genre));
  const cta = ctaAnimations(plan);
  const ctaAnim = anims.filter(x => cta.includes(x.a.name));
  const ctaInEnd = ctaAnim.some(x => x.os >= 0.85 * out);
  const productHit = products.length ? products.some(p => {
    // the most distinctive word of the name is the one heard in speech ("Лампа Аврора" is said as "аврора")
    const key = p.split(/\s+/u).sort((a, b) => b.length - a.length)[0];
    const heardAt = spoken.filter(w => w.w.toLowerCase().includes(key)).map(w => w.os);
    return heardAt.length > 0 && anims.some(x => animationTexts(x.a).join(' ').toLowerCase().includes(p) && heardAt.some(t => t >= x.os - 2 && t <= x.oe + 2));
  }) : null;
  const unsupported = unsupportedAnimationNumbers(plan, input.sourceText);
  const hasNumbers = animationsShowNumbers(plan);
  if (unsupported.length) {
    warnings.push({ code: 'unsupportedNumber', names: unsupported.map(u => u.name), numbers: [...new Set(unsupported.flatMap(u => u.numbers))] });
    tips.push({ id: 'numbers', kind: 'removeAnim', scale: 'sell', ai: false, gain: 1000, params: { numbers: [...new Set(unsupported.flatMap(u => u.numbers))].join(', ') }, names: unsupported.map(u => u.name) });
  }
  if (cta.length > 1) tips.push({ id: 'cta-extra', kind: 'removeAnim', scale: 'sell', ai: false, gain: 25, params: { n: cta.length - 1 }, names: cta.slice(1) });
  if (selling && !cta.length && out > 0) tips.push({ id: 'cta-add', kind: 'ask', scale: 'sell', ai: true, gain: 25, params: {}, ask: 'cta' });
  const sell = combine([
    { reason: 'cta', weight: 25, value: ctaInEnd && cta.length === 1 ? 1 : 0, params: { n: cta.length } },
    { reason: 'product', weight: 20, value: productHit === null ? null : productHit ? 1 : 0 },
    { reason: 'numbers', weight: 15, value: hasNumbers ? (unsupported.length ? 0 : 1) : null, params: { numbers: unsupported.flatMap(u => u.numbers).join(', ') } },
    { reason: 'demo', weight: 10, value: genre && DEMO_GENRES.includes(genre) && v2 ? (plan.beats?.demo ? 1 : 0) : null },
    { reason: 'judgeConcrete', weight: 20, value: judgeConcrete, ai: true, params: { n: input.judge?.concrete ?? 0 } },
    { reason: 'sellGenre', weight: 10, value: genre ? (selling ? 1 : 0) : null },
  ]);
  if (unsupported.length && sell.value !== null) sell.value = Math.min(sell.value, 30);

  const ranked = tips.sort((a, b) => b.gain - a.gain || Number(a.ai) - Number(b.ai)).slice(0, 3);
  return {
    version: MONTAGE_SCORE_VERSION, hasData: false, judge: input.judge && (judgeHook !== null || judgeConcrete !== null) ? 'used' : 'none', ...(genre ? { genre } : {}),
    outputSec: +out.toFixed(2), scores: { hook, tempo, sell }, selling, warnings, tips: ranked,
  };
}

/** The plan after one tap of a local tip (no model call); null when the tip is not local or has nothing to change. */
export function applyLocalTip(plan: ClaudeMontagePlan, tip: Tip): ClaudeMontagePlan | null {
  if (tip.kind === 'cut' && tip.cut) return { ...plan, cuts: [...plan.cuts, { ...tip.cut, reason: 'пауза, убрана по подсказке «Что поднять»' }] };
  if (tip.kind === 'removeAnim' && tip.names?.length) {
    const drop = new Set(tip.names);
    const left = plan.animations.filter((a: ClaudeAnimation) => !drop.has(a.name));
    return left.length === plan.animations.length ? null : { ...plan, animations: left };
  }
  if (tip.kind === 'captions' && tip.ranges?.length) {
    const same = (r: Span) => tip.ranges!.some(k => Math.abs(k.startSec - r.startSec) < 1e-6 && Math.abs(k.endSec - r.endSec) < 1e-6);
    return { ...plan, captions: { ...plan.captions, hiddenRanges: plan.captions.hiddenRanges.filter(r => !same(r)) } };
  }
  return null;
}

/** What the model is asked when the client taps an `ai` tip (a prompt for the editor, not interface text). */
export const ASK_TEXT: Record<NonNullable<Tip['ask']>, string> = {
  hook: 'Добавь в первые 2 секунды крупную надпись-хук из 2–3 слов (на языке речи ролика, только по смыслу речи, без выдуманных чисел).',
  cta: 'Добавь в последние секунды один короткий призыв к действию (на языке речи ролика, без выдуманных цен и обещаний).',
  overload: 'Убери лишние анимации: оставь не больше одной на смысловой блок и не показывай две неполноэкранные плашки одновременно.',
};
