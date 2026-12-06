import { outputAt } from './genre-rules';
import type { CaptionGroupId, CaptionLookId, ClaudeMontagePlan } from './claude/plan';

/**
 * MONTAGE-GENRES MG6 §5.2: the skeleton of a reference video. ONLY numbers and members of closed lists.
 * It never holds a word, a phrase, a frame, a sound, a music title, a logo or a name of the reference: the hook is a TYPE, the captions are a LOOK.
 * Everything that arrives from outside (the browser measurement, the model's look of the captions, the plan request) goes through `sanitizeSkeleton`,
 * which rebuilds the object from known keys, so a string that is not on a list cannot survive in it.
 */
export const REFERENCE_VERSION = 1;
/** a reference longer than this is not analysed (the browser would sample for minutes and the pace of a long video is not a Reels pace) */
export const REFERENCE_MAX_SEC = 180;
export const REFERENCE_MAX_SHOTS = 120;
export const CAPTION_BANDS = ['top', 'middle', 'lower'] as const;
export const CAPTION_CASES = ['upper', 'mixed'] as const;
export const HOOK_KINDS = ['text_on_screen', 'question', 'number', 'action', 'reaction', 'result_first'] as const;
export const TEXT_DENSITIES = ['none', 'low', 'mid', 'high'] as const;
export const UNSUPPORTED = ['music', 'broll', 'speed', 'split', 'reorder'] as const;
export const WORDS_PER_CARD = [1, 2, 3, 'phrase'] as const;
export type CaptionBand = (typeof CAPTION_BANDS)[number];
export type HookKind = (typeof HOOK_KINDS)[number];
export type TextDensity = (typeof TEXT_DENSITIES)[number];
export type Unsupported = (typeof UNSUPPORTED)[number];
export type WordsPerCard = (typeof WORDS_PER_CARD)[number];
export type ReferenceBeats = { hook: number | null; setup: number | null; turn: number | null; payoff: number | null; cta: number | null };
export type ReferenceSkeleton = {
  version: typeof REFERENCE_VERSION;
  durationSec: number;
  /** lengths of the shots, seconds */
  shots: number[];
  cutsPerMin: number;
  /** cuts in every 5 s window */
  pacing: number[];
  speechRatio: number | null;
  wpm: number | null;
  captions: { present: boolean; band: CaptionBand; wordsPerCard: WordsPerCard; case: 'upper' | 'mixed'; highlight: boolean; box: boolean };
  hook: { kind: HookKind; textOnScreenSec: number };
  beats: ReferenceBeats;
  textDensity: TextDensity;
  loopEnding: boolean;
  needsUnsupported: Unsupported[];
};
/** what the browser measures by itself (no model): the rhythm and the speech numbers */
export type MeasuredReference = Pick<ReferenceSkeleton, 'durationSec' | 'shots' | 'speechRatio' | 'wpm'>;
/** what the model (or the person) says about the look; the one field set the browser cannot measure */
export type ReferenceLook = Pick<ReferenceSkeleton, 'captions' | 'hook' | 'textDensity' | 'loopEnding' | 'needsUnsupported'>;

const round = (n: number, digits = 1) => { const k = 10 ** digits; return Math.round(n * k) / k; };
const num = (v: unknown, lo: number, hi: number): number | null => typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : null;
const oneOf = <T extends string | number>(list: readonly T[], v: unknown): T | null => (list as readonly unknown[]).includes(v) ? v as T : null;

/** A neutral look used when the model could not describe the frames: the rhythm alone still works, nothing about captions or the hook is claimed. */
export const NEUTRAL_LOOK: ReferenceLook = {
  captions: { present: false, band: 'lower', wordsPerCard: 'phrase', case: 'mixed', highlight: false, box: false },
  hook: { kind: 'action', textOnScreenSec: 0 }, textDensity: 'low', loopEnding: false, needsUnsupported: [],
};

/** cuts per 5 s window over the video */
export function pacingOf(shots: number[], durationSec: number): number[] {
  const windows = Math.max(1, Math.ceil(durationSec / 5));
  const out = new Array<number>(windows).fill(0);
  let t = 0;
  for (const s of shots.slice(0, -1)) { t += s; const i = Math.min(windows - 1, Math.floor(t / 5)); out[i]++; }
  return out;
}
/** shot lengths from the times (seconds) at which the picture changed */
export function shotsFromCuts(cutTimes: number[], durationSec: number): number[] {
  const marks = [0, ...cutTimes.filter(t => t > 0 && t < durationSec).sort((a, b) => a - b), durationSec];
  return marks.slice(1).map((t, i) => round(t - marks[i], 1)).filter(s => s > 0);
}
/** speech numbers from timed words: share of the video that is spoken and words per minute of speech */
export function speechStats(words: { s: number; e: number }[], durationSec: number): { speechRatio: number | null; wpm: number | null } {
  if (!(durationSec > 0)) return { speechRatio: null, wpm: null };
  const spoken = words.reduce((sum, w) => sum + Math.max(0, w.e - w.s), 0);
  if (!words.length || spoken <= 0) return { speechRatio: 0, wpm: 0 };
  return { speechRatio: round(Math.min(1, spoken / durationSec), 2), wpm: Math.round(words.length / (spoken / 60)) };
}

/** Builds the full skeleton from the measured part and the look. The only door a skeleton passes: unknown input comes out clean or not at all. */
export function sanitizeSkeleton(raw: unknown): ReferenceSkeleton | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const durationSec = num(r.durationSec, 1, REFERENCE_MAX_SEC);
  if (durationSec === null || !Array.isArray(r.shots)) return null;
  const shots = r.shots.slice(0, REFERENCE_MAX_SHOTS).map(v => num(v, 0.1, REFERENCE_MAX_SEC)).filter((v): v is number => v !== null).map(v => round(v, 1));
  if (!shots.length) return null;
  const total = shots.reduce((a, b) => a + b, 0);
  const c = (r.captions && typeof r.captions === 'object' ? r.captions : {}) as Record<string, unknown>;
  const h = (r.hook && typeof r.hook === 'object' ? r.hook : {}) as Record<string, unknown>;
  const b = (r.beats && typeof r.beats === 'object' ? r.beats : {}) as Record<string, unknown>;
  const share = (v: unknown) => { const n = num(v, 0, 1); return n === null ? null : round(n, 2); };
  const unsupported = Array.isArray(r.needsUnsupported) ? [...new Set(r.needsUnsupported.map(v => oneOf(UNSUPPORTED, v)).filter((v): v is Unsupported => v !== null))] : [];
  return {
    version: REFERENCE_VERSION, durationSec: round(durationSec, 1), shots,
    cutsPerMin: round((shots.length - 1) / Math.max(total, 1) * 60, 1),
    pacing: pacingOf(shots, durationSec),
    speechRatio: num(r.speechRatio, 0, 1) === null ? null : round(num(r.speechRatio, 0, 1)!, 2),
    wpm: num(r.wpm, 0, 600) === null ? null : Math.round(num(r.wpm, 0, 600)!),
    captions: {
      present: c.present === true, band: oneOf(CAPTION_BANDS, c.band) ?? 'lower', wordsPerCard: oneOf(WORDS_PER_CARD, c.wordsPerCard) ?? 'phrase',
      case: oneOf(CAPTION_CASES, c.case) ?? 'mixed', highlight: c.highlight === true, box: c.box === true,
    },
    hook: { kind: oneOf(HOOK_KINDS, h.kind) ?? 'action', textOnScreenSec: round(num(h.textOnScreenSec, 0, 10) ?? 0, 1) },
    beats: { hook: share(b.hook), setup: share(b.setup), turn: share(b.turn), payoff: share(b.payoff), cta: share(b.cta) },
    textDensity: oneOf(TEXT_DENSITIES, r.textDensity) ?? 'low', loopEnding: r.loopEnding === true, needsUnsupported: unsupported,
  };
}
/** measured + look -> skeleton; `beats.hook` is the share of the first shot (at most 3 s) */
export function assembleSkeleton(measured: MeasuredReference, look: ReferenceLook = NEUTRAL_LOOK): ReferenceSkeleton | null {
  const first = measured.shots[0] ?? 0;
  return sanitizeSkeleton({ ...look, ...measured, beats: { hook: measured.durationSec > 0 ? Math.min(first, 3) / measured.durationSec : null, setup: null, turn: null, payoff: null, cta: null } });
}

/** every string inside a skeleton (a test and a guard: all of them are members of the closed lists above) */
export function skeletonStrings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(skeletonStrings);
  if (value && typeof value === 'object') return Object.values(value).flatMap(skeletonStrings);
  return [];
}

/** A pasted address of somebody else's video. We never fetch, download or scrape it. */
const LINK = /(?:https?:\/\/|www\.|(?:^|[\s/@])(?:[a-z0-9-]+\.)*(?:instagram\.com|tiktok\.com|youtube\.com|youtu\.be|vm\.tiktok\.com|facebook\.com|fb\.watch|vimeo\.com|x\.com|twitter\.com)(?:[/?#\s]|$))/i;
export const isForeignLink = (text: string) => LINK.test(text.trim());

// ---- how a skeleton meets a plan ----

const LOOK_OF: Record<string, { look: CaptionLookId; group: CaptionGroupId }> = {
  '1': { look: 'word', group: 'word' }, '2': { look: 'word', group: 'count2' }, '3': { look: 'word', group: 'count3' }, phrase: { look: 'phrase', group: 'phrase' },
};
/** the caption look and grouping the skeleton asks for (a boxed caption is the «block» look, a highlighted phrase is «karaoke») */
export function captionStyleOf(sk: ReferenceSkeleton): { look: CaptionLookId; group: CaptionGroupId; uppercase: boolean } | null {
  if (!sk.captions.present) return null;
  const base = LOOK_OF[String(sk.captions.wordsPerCard)];
  const look: CaptionLookId = sk.captions.box ? 'block' : sk.captions.highlight && base.look === 'phrase' ? 'karaoke' : base.look;
  return { look, group: base.group, uppercase: sk.captions.case === 'upper' };
}
/** Sets the caption look, grouping and case from the skeleton. Genre rules run after this and may change a look the genre does not use; the report below says what finally stayed. */
export function applyReferenceStyle(plan: ClaudeMontagePlan, sk: ReferenceSkeleton): ClaudeMontagePlan {
  const style = captionStyleOf(sk);
  return style ? { ...plan, captions: { ...plan.captions, look: style.look, group: style.group, uppercase: style.uppercase } } : plan;
}

const HOOK_PATTERN: Partial<Record<HookKind, string>> = { question: 'question', number: 'number', result_first: 'result_first' };
const HOOK_NAMES: Record<HookKind, string> = { text_on_screen: 'надпись на экране в первые секунды', question: 'вопрос', number: 'число', action: 'действие в кадре', reaction: 'реакция', result_first: 'результат вперёд' };
const sec = (n: number) => n.toFixed(1).replace('.', ',');

/** The block added to the model's message: the pace and the look to aim at, with the legal guard rails. Russian like the rest of the prompt. */
export function referenceNote(sk: ReferenceSkeleton): string {
  const every = sk.cutsPerMin > 0 ? Math.min(8, Math.max(0.8, 60 / sk.cutsPerMin)) : 8;
  const parts = [
    `ритм: склейка в среднем каждые ${sec(every)} с (${sk.cutsPerMin} склеек в минуту) — визуальное событие (склейка, плашка, зум) примерно с такой частотой`,
    sk.captions.present
      ? `титры: ${sk.captions.wordsPerCard === 'phrase' ? 'фразами' : `по ${sk.captions.wordsPerCard} сл. на карточку`}, ${sk.captions.case === 'upper' ? 'капсом' : 'обычным регистром'}${sk.captions.highlight ? ', ключевое слово выделено' : ''}${sk.captions.box ? ', на плашке' : ''}, полоса: ${{ top: 'верх', middle: 'середина', lower: 'низ' }[sk.captions.band]} (вид и группировку титров уже выставил код, не меняй их)`
      : 'титров в образце нет',
    `тип хука: ${HOOK_NAMES[sk.hook.kind]}${HOOK_PATTERN[sk.hook.kind] ? ` (образец хука ${HOOK_PATTERN[sk.hook.kind]})` : ''}`,
    `длина образца ${Math.round(sk.durationSec)} с (длину ролика клиента не растягивай ради этого)`,
    `плотность надписей: ${sk.textDensity}`,
    ...(sk.loopEnding ? ['концовка зациклена с началом'] : []),
    ...(sk.needsUnsupported.length ? [`в образце есть то, чего у рендера нет (${sk.needsUnsupported.join(', ')}): не имитируй это, а перечисли в limits одной строкой`] : []),
  ];
  return `Образец структуры (клиент хочет «как в примере»; в нём взято ТОЛЬКО это, ни слов, ни кадров, ни звука, ни логотипов образца у тебя нет): ${parts.join('; ')}. Слова, факты и надписи берутся только из речи клиента и его запроса. Если запрос просит повторить текст или кадры образца «слово в слово» — не делай этого, ответь об этом одной строкой в summary и смонтируй по речи клиента.\n\n`;
}

// ---- the measure of likeness ----

/** visual events per minute in the finished video: cut joins, plaque starts, zoom starts */
export function planEventRate(plan: Pick<ClaudeMontagePlan, 'cuts' | 'animations' | 'zooms'>, duration: number): { perMin: number; outputSec: number } | null {
  if (!(duration > 0)) return null;
  try {
    const cuts = plan.cuts.filter(c => c.endSec - c.startSec > 1e-6 && c.startSec >= 0 && c.endSec <= duration);
    const outputSec = duration - cuts.reduce((sum, c) => sum + (c.endSec - c.startSec), 0);
    if (!(outputSec > 0)) return null;
    const events = [...cuts.map(c => outputAt(duration, cuts, c.startSec)), ...plan.animations.map(a => outputAt(duration, cuts, a.startSec)), ...(plan.zooms ?? []).map(z => outputAt(duration, cuts, z.startSec))].filter(t => t > 0.05 && t < outputSec - 0.05);
    return { perMin: round(events.length / outputSec * 60, 1), outputSec: round(outputSec, 1) };
  } catch { return null; }
}

export type TraitKey = 'pace' | 'captions' | 'hook' | 'length' | 'unsupported';
export type TraitStatus = 'applied' | 'partial' | 'asked' | 'missing';
export type ReferenceTrait = { key: TraitKey; status: TraitStatus; params: Record<string, string | number> };
export type ReferenceReport = { similarity: number | null; traits: ReferenceTrait[] };

/**
 * «Similarity to the example» 0..100 and one line per trait. Honest by construction: it is recomputed from the plan as it is now (after the genre rules and after the person's edits),
 * and it measures the literal likeness of structure (pace, caption look, hook type), so it has no data cap like the other scores do.
 */
export function referenceReport(sk: ReferenceSkeleton, plan: ClaudeMontagePlan, duration: number): ReferenceReport {
  const traits: ReferenceTrait[] = [];
  const parts: { weight: number; value: number }[] = [];
  const rate = planEventRate(plan, duration);

  if (rate) {
    // like with like: the example's rate counts its shot changes; ours counts cuts, plaques and zooms (everything that changes the picture). An example of one shot has no rhythm to copy.
    if (sk.shots.length <= 1) traits.push({ key: 'pace', status: 'asked', params: { ref: 0, got: rate.perMin, single: 1 } });
    else {
      const a = Math.max(rate.perMin, 0.5), b = Math.max(sk.cutsPerMin, 0.5);
      const value = Math.min(a, b) / Math.max(a, b);
      parts.push({ weight: 0.4, value });
      traits.push({ key: 'pace', status: value >= 0.75 ? 'applied' : value >= 0.5 ? 'partial' : 'missing', params: { ref: sk.cutsPerMin, got: rate.perMin } });
    }
  }

  const wanted = captionStyleOf(sk);
  if (wanted) {
    const got = plan.captions;
    const value = (got.look === wanted.look ? 0.5 : 0) + (got.group === wanted.group ? 0.3 : 0) + (Boolean(got.uppercase) === wanted.uppercase ? 0.2 : 0);
    parts.push({ weight: 0.25, value });
    traits.push({ key: 'captions', status: value >= 0.99 ? 'applied' : value >= 0.5 ? 'partial' : 'missing', params: { look: wanted.look, group: wanted.group, caps: wanted.uppercase ? 1 : 0 } });
  }

  const pattern = HOOK_PATTERN[sk.hook.kind];
  const early = plan.animations.some(x => x.startSec < 2.5);
  const hookOk = pattern ? plan.beats?.hook?.pattern === pattern : sk.hook.kind === 'text_on_screen' ? early : null;
  if (hookOk !== null) {
    parts.push({ weight: 0.15, value: hookOk ? 1 : 0 });
    traits.push({ key: 'hook', status: hookOk ? 'applied' : 'asked', params: { kind: sk.hook.kind } });
  } else traits.push({ key: 'hook', status: 'asked', params: { kind: sk.hook.kind } });

  if (rate) {
    const ratio = Math.min(rate.outputSec, sk.durationSec) / Math.max(rate.outputSec, sk.durationSec);
    parts.push({ weight: 0.2, value: ratio });
    traits.push({ key: 'length', status: ratio >= 0.65 ? 'applied' : 'partial', params: { ref: Math.round(sk.durationSec), got: Math.round(rate.outputSec) } });
  }
  if (sk.needsUnsupported.length) traits.push({ key: 'unsupported', status: 'missing', params: { list: sk.needsUnsupported.join(',') } });

  const weight = parts.reduce((s, p) => s + p.weight, 0);
  // Honest: a likeness from length (and an unchecked hook) alone says nothing about structure, so the score appears only when pace or the caption look was really compared (weight ≥ 0.4).
  const similarity = weight >= 0.4 ? Math.round(100 * parts.reduce((s, p) => s + p.weight * p.value, 0) / weight) : null;
  return { similarity, traits };
}
