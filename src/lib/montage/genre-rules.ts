import { buildTimeMap, type CutRange } from './time-map';
import { cutsAroundPauses, isV2Plan, layoutProblems, type VideoInfo, type CaptionGroupId, type CaptionLookId, type ClaudeMontagePlan, type ClaudeWord, type MontageGenre } from './claude/plan';

/**
 * Ported from Social Assist (lib/montage/genre-rules.ts, 06.12.2026) word for word. MONTAGE-GENRES MG3: what a genre needs from cuts and captions, written as code.
 * The model is told the same things in the memory text; this file is the deterministic safety net behind it:
 *  - `applyGenreRules` fixes what can be fixed without asking (a pause that is part of the joke is not cut, a caption look the genre does not use is replaced);
 *  - `genreProblems` returns what only the model can fix (a plaque on the punchline, a second call to action, a long stretch without any visual event),
 *    in the same {name, problems} form as `layoutProblems`, so the existing automatic revision rounds pick it up.
 * Never edit a shipped rule silently: a plan keeps the numbers it was made with only as long as they stay here, so change a band by adding a new table version.
 */
export const GENRE_RULES_VERSION = 'genre-rules-v1';

export type GenreRule = {
  /** interval between visual events (cut, plaque start, zoom start), seconds [lo, hi]; MONTAGE-GENRES §3.0 */
  pace: readonly [number, number];
  /** ideal length of the finished video, seconds [lo, hi]; used by the tempo score, never forced on the cut */
  ideal: readonly [number, number];
  /** caption looks the genre uses; the first one is the default */
  looks: readonly CaptionLookId[];
  group?: CaptionGroupId;
  /** capital letters are not used (expert, comedy, interview) */
  noCaps?: boolean;
  /** seconds of every pause between words that a cut must leave in place (a breath is part of the delivery) */
  keepGap?: number;
};

export const GENRE_RULES: Record<MontageGenre, GenreRule> = {
  talking_head: { pace: [1.5, 3.5], ideal: [15, 45], looks: ['word', 'phrase'] },
  expert_tip: { pace: [2, 4], ideal: [20, 45], looks: ['phrase', 'word'], noCaps: true, keepGap: 0.4 },
  listicle: { pace: [2, 4], ideal: [25, 50], looks: ['word', 'phrase'] },
  myth_truth: { pace: [2, 3.5], ideal: [20, 40], looks: ['phrase', 'word'] },
  news_reaction: { pace: [1.5, 3], ideal: [15, 35], looks: ['word', 'phrase'] },
  tutorial: { pace: [2, 5], ideal: [30, 75], looks: ['block', 'phrase'] },
  product_review: { pace: [2, 4], ideal: [20, 50], looks: ['phrase', 'block'] },
  before_after: { pace: [2, 5], ideal: [8, 25], looks: ['phrase', 'block'] },
  case_result: { pace: [2, 5], ideal: [20, 45], looks: ['phrase', 'block'] },
  process_asmr: { pace: [4, 8], ideal: [15, 45], looks: ['phrase', 'block'] },
  comedy_sketch: { pace: [1, 3], ideal: [10, 35], looks: ['phrase', 'block'], noCaps: true },
  meme_trend: { pace: [1, 3], ideal: [7, 20], looks: ['phrase', 'block'] },
  story: { pace: [2, 5], ideal: [30, 75], looks: ['phrase', 'karaoke'], noCaps: true, keepGap: 0.6 },
  vlog: { pace: [2, 5], ideal: [20, 60], looks: ['phrase', 'karaoke'] },
  ugc_ad: { pace: [1.2, 2.5], ideal: [15, 30], looks: ['word', 'karaoke'] },
  promo: { pace: [1.2, 2.5], ideal: [10, 25], looks: ['word', 'karaoke'] },
  interview_clip: { pace: [2, 4], ideal: [20, 50], looks: ['karaoke', 'phrase'], noCaps: true },
  bts: { pace: [2, 4], ideal: [15, 40], looks: ['phrase', 'block'] },
};

/** genres whose pauses carry the effect: the process sound (ASMR), the timing of the joke, the breath of a story */
export const KEEP_PAUSE_GENRES: readonly MontageGenre[] = ['process_asmr', 'comedy_sketch', 'story'];
/** silence shorter than this is never cut out of a process video */
export const ASMR_MIN_CUT = 2.5;
/** the beat before a punchline and the reaction after it (seconds) */
export const PAYOFF_SETUP_PAUSE: readonly [number, number] = [0.3, 0.8];
export const PAYOFF_REACTION = 0.5;
/** no plaque this close to the punchline */
export const PAYOFF_CLEAR = 0.4;
export const MAX_CTA = 1;

type Span = { startSec: number; endSec: number };
const EPS = 1e-6;

const mergeSpans = (spans: Span[]): Span[] => {
  const sorted = [...spans].filter(s => s.endSec - s.startSec > EPS).sort((a, b) => a.startSec - b.startSec);
  const out: Span[] = [];
  for (const s of sorted) {
    const last = out.at(-1);
    if (last && s.startSec <= last.endSec + EPS) last.endSec = Math.max(last.endSec, s.endSec);
    else out.push({ ...s });
  }
  return out;
};

/** the stretches between words (and before the first / after the last one) */
function gapsOf(words: ClaudeWord[], duration: number): Span[] {
  const ordered = [...words].sort((a, b) => a.s - b.s);
  const gaps: Span[] = [];
  let cursor = 0;
  for (const w of ordered) {
    if (w.s > cursor) gaps.push({ startSec: cursor, endSec: w.s });
    cursor = Math.max(cursor, w.e);
  }
  if (duration > cursor) gaps.push({ startSec: cursor, endSec: duration });
  return gaps;
}

const speechIn = (words: ClaudeWord[], from: number, to: number) => words.some(w => w.e > from + 0.02 && w.s < to - 0.02);

/** Pauses the genre needs, in source seconds. */
export function genreKeepPauses(plan: Pick<ClaudeMontagePlan, 'genre' | 'beats'>, words: ClaudeWord[], duration: number): Span[] {
  const genre = plan.genre;
  if (!genre) return [];
  const gaps = gapsOf(words, duration);
  const keep: Span[] = [];
  if (genre === 'process_asmr') {
    // the sound of the process: any quiet stretch shorter than 2.5 s stays whole
    for (const g of gaps) if (g.endSec - g.startSec < ASMR_MIN_CUT) keep.push(g);
  } else if (genre === 'comedy_sketch') {
    const payoff = plan.beats?.payoff;
    if (payoff) {
      // the beat before the punchline (0.3..0.8 s, ending where the punchline's first word starts) and the reaction after it (at least 0.5 s)
      const before = gaps.find(g => g.endSec >= payoff.startSec - 0.05 && g.endSec <= payoff.endSec);
      if (before && before.endSec - before.startSec >= PAYOFF_SETUP_PAUSE[0]) keep.push({ startSec: Math.max(before.startSec, before.endSec - PAYOFF_SETUP_PAUSE[1]), endSec: before.endSec });
      keep.push({ startSec: payoff.endSec, endSec: Math.min(duration, payoff.endSec + PAYOFF_REACTION) });
    }
  } else {
    const rule = GENRE_RULES[genre];
    if (rule.keepGap) for (const g of gaps) if (g.startSec > 0) keep.push({ startSec: g.startSec, endSec: Math.min(g.endSec, g.startSec + rule.keepGap) });
  }
  return mergeSpans(keep.map(s => ({ startSec: Math.max(0, s.startSec), endSec: Math.min(duration, s.endSec) })));
}

/**
 * Deterministic part of the rules for a V2 plan that has a genre:
 * keeps the pauses the genre needs out of the cuts, drops silence cuts shorter than 2.5 s in a process video,
 * and swaps a caption look or capital letters the genre does not use. Plans without a genre (and V1 plans) come back untouched.
 */
export function applyGenreRules(plan: ClaudeMontagePlan, words: ClaudeWord[], duration: number): ClaudeMontagePlan {
  const genre = plan.genre;
  if (!genre || !isV2Plan(plan.planVersion)) return plan;
  const rule = GENRE_RULES[genre];
  const keep = mergeSpans([...(plan.keepPauses ?? []), ...genreKeepPauses(plan, words, duration)]);
  let cuts = cutsAroundPauses(plan.cuts, keep);
  if (genre === 'process_asmr') cuts = cuts.filter(c => c.endSec - c.startSec >= ASMR_MIN_CUT || speechIn(words, c.startSec, c.endSec));
  const captions = { ...plan.captions };
  if (rule.noCaps && captions.uppercase) captions.uppercase = false;
  if (captions.look && !rule.looks.includes(captions.look)) captions.look = rule.looks[0];
  if (rule.group && captions.group !== rule.group) captions.group = rule.group;
  return { ...plan, cuts, keepPauses: keep, captions };
}

/** Where a source second lands in the finished video (the total of what is kept before it). */
export function outputAt(duration: number, cuts: { startSec: number; endSec: number }[], sourceSec: number): number {
  const ranges: CutRange[] = cuts.filter(c => c.endSec - c.startSec > EPS && c.startSec >= 0 && c.endSec <= duration).map(c => ({ start: c.startSec, end: c.endSec }));
  const map = buildTimeMap(duration, ranges);
  return map.kept.reduce((sum, seg) => sum + Math.max(0, Math.min(sourceSec, seg.sourceEnd) - seg.sourceStart), 0);
}

const CTA_VERB = new RegExp(
  '(?<![\\p{L}\\d])(?:пиши|напиши|звони|позвони|закаж|заказ|запиш|подпис|сохран|переход|жми|купи|ссылка в|' +
  'dm\\b|call\\b|message\\b|subscribe|follow\\b|save\\b|order\\b|book\\b|shop\\b|visit\\b|link in|click\\b|get yours|' +
  'zvani|raksti|pasūti|abonē|seko\\b|saglab|saite|piesakies|nospied|apmeklē)|' +
  'https?://|www\\.|(?<![\\p{L}\\d])@[\\w.]{3,}|\\+?\\d[\\d\\s-]{8,}\\d',
  'iu',
);
const animText = (a: ClaudeMontagePlan['animations'][number]) => Object.values(a.props ?? {}).filter((v): v is string => typeof v === 'string').join(' ');
/** names of the plaques that carry a call to action (verb, address, handle or phone) */
export function ctaAnimations(plan: Pick<ClaudeMontagePlan, 'animations'>): string[] {
  return plan.animations.filter(a => CTA_VERB.test(animText(a))).map(a => a.name);
}

const sec = (n: number) => n.toFixed(1).replace('.', ',');

/**
 * What is wrong in a plan by the genre's own rules; empty when nothing is. Same shape as layoutProblems:
 * the plaque's name when the problem sits on one plaque, «Жанр: …» for the plan as a whole.
 */
export function genreProblems(plan: ClaudeMontagePlan, video: { duration: number }, words: ClaudeWord[] = []): { name: string; problems: string[] }[] {
  const genre = plan.genre;
  if (!genre || !isV2Plan(plan.planVersion)) return [];
  const rule = GENRE_RULES[genre];
  const out: { name: string; problems: string[] }[] = [];
  const duration = video.duration;

  // 1. the punchline gets a clean frame: no plaque within ±0.4 s of it
  const payoff = plan.beats?.payoff;
  if (genre === 'comedy_sketch' && payoff) {
    for (const a of plan.animations) {
      if (a.startSec < payoff.endSec + PAYOFF_CLEAR && a.endSec > payoff.startSec - PAYOFF_CLEAR) {
        out.push({ name: a.name, problems: [`плашка на панчлайне (${sec(payoff.startSec)}–${sec(payoff.endSec)} с): в пределах ±${sec(PAYOFF_CLEAR)} с от него кадр должен быть чистым — сдвинь или убери плашку`] });
      }
    }
  }

  // 2. at most one call to action
  const cta = ctaAnimations(plan);
  if (cta.length > MAX_CTA) {
    const later = cta.slice(MAX_CTA);
    for (const name of later) out.push({ name, problems: [`второй призыв к действию: в ролике должен быть один CTA (${cta[0]}), убери этот или перепиши без призыва`] });
  }

  // 3. pace: a stretch without any visual event longer than twice the genre's upper band
  if (duration > 0) {
    try {
      const cuts = plan.cuts.filter(c => c.endSec - c.startSec > EPS && c.startSec >= 0 && c.endSec <= duration);
      const total = duration - cuts.reduce((sum, c) => sum + (c.endSec - c.startSec), 0);
      const limit = rule.pace[1] * 2;
      if (total > limit) {
        const events = [
          ...cuts.map(c => outputAt(duration, cuts, c.startSec)),
          ...plan.animations.map(a => outputAt(duration, cuts, a.startSec)),
          ...(plan.zooms ?? []).map(z => outputAt(duration, cuts, z.startSec)),
        ].sort((a, b) => a - b);
        const points = [0, ...events, total];
        let worst = { gap: 0, at: 0 };
        for (let i = 1; i < points.length; i++) if (points[i] - points[i - 1] > worst.gap) worst = { gap: points[i] - points[i - 1], at: points[i - 1] };
        if (worst.gap > limit) {
          out.push({ name: 'Жанр: темп', problems: [`${sec(worst.gap)} с без визуального события (с ${sec(worst.at)} с готового ролика); для жанра ${genre} интервал ${sec(rule.pace[0])}–${sec(rule.pace[1])} с — добавь склейку, плашку или зум`] });
        }
      }
    } catch { /* a plan whose cuts cannot be mapped is reported by the other checks */ }
  }

  // 4. a process video keeps its quiet: a silence cut under 2.5 s is a rule break
  if (genre === 'process_asmr') {
    const short = plan.cuts.filter(c => c.endSec - c.startSec < ASMR_MIN_CUT && !speechIn(words, c.startSec, c.endSec));
    if (short.length) out.push({ name: 'Жанр: паузы', problems: [`вырезана тишина короче ${sec(ASMR_MIN_CUT)} с (${short.length} шт.): в процессе звук и пауза — часть ролика, верни эти куски`] });
  }
  return out;
}

/** layoutProblems plus the genre's own post-check: one list for the automatic revision rounds. */
export function planProblems(plan: ClaudeMontagePlan, video: Pick<VideoInfo, 'width' | 'height' | 'duration'>, words: ClaudeWord[] = []) {
  return [...layoutProblems(plan, video), ...genreProblems(plan, video, words)];
}

/** One line for the model's user message: the numbers of the genre it will be checked against. */
export function genreRuleLine(genre: MontageGenre): string {
  const r = GENRE_RULES[genre];
  const parts = [`Правила жанра ${genre} (проверяются кодом): визуальное событие (склейка, плашка, зум) каждые ${sec(r.pace[0])}–${sec(r.pace[1])} с, не больше одного CTA, идеальная длина ${r.ideal[0]}–${r.ideal[1]} с`];
  if (genre === 'process_asmr') parts.push(`тишину короче ${sec(ASMR_MIN_CUT)} с не вырезать`);
  if (genre === 'comedy_sketch') parts.push(`пауза 0,3–0,8 с перед панчлайном и не меньше 0,5 с после него сохраняются, плашек в ±${sec(PAYOFF_CLEAR)} с от панчлайна нет (укажи его в beats.payoff)`);
  if (genre === 'story') parts.push('паузы до 0,6 с не вырезать');
  if (r.noCaps) parts.push('без капса в титрах');
  return parts.join('; ') + '.';
}
