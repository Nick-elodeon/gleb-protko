import { MONTAGE_GENRES, type ClaudeWord, type MontageGenre } from './claude/plan';
import { LIST_COUNT_PHRASE, lexiconHits } from './genre-lexicon';

/**
 * MONTAGE-GENRES MG2: genre auto-detection. Step 1 is this file (rules in code, free, instant, same result every run);
 * only when the rules are unsure does the server ask a cheap model (src/server/montage-genre.ts) and blend the two.
 * The client then confirms with one tap BEFORE credits are charged; below 0.75 no genre is chosen for the client.
 */
export const GENRE_CONFIDENCE_MIN = 0.75;
/** rules alone decide (no model call) when they are this sure and the leader is at least twice the runner-up */
export const RULES_SURE_CONFIDENCE = 0.85;
export const RULES_SURE_LEAD = 2;

/** Genres that make sense without speech (a montage with no words): MONTAGE-GENRES §3.19 NOSPEECH. */
export const NO_SPEECH_GENRES: readonly MontageGenre[] = ['before_after', 'process_asmr', 'meme_trend', 'vlog'];
/** Family B (show, don't tell): the action is visible, so the model gets one still per second (up to 40). */
export const DENSE_STILL_GENRES: readonly MontageGenre[] = ['tutorial', 'product_review', 'before_after', 'case_result', 'process_asmr'];
export const SPEECHLESS_RATIO = 0.2;

export type Aspect = 'landscape' | 'portrait' | 'square';
export type GenreSignals = {
  durationSec: number; wordCount: number;
  /** seconds of speech / video length, 0..1 */
  speechRatio: number; wpm: number;
  /** changes of speaker, guessed from pauses after questions (there is no diarization) */
  turns: number;
  /** visual cuts per minute from the dense local stills; null = not measured */
  sceneRate: number | null;
  aspect: Aspect;
  numberFirst: boolean; listCountPhrase: boolean;
  price: boolean; domain: boolean; address: boolean; productMentioned: boolean;
  /** stem hits per genre in the speech and the client's request (request counts double) */
  lexicon: Partial<Record<MontageGenre, number>>;
  hasRequest: boolean;
};

export type WhyCode = 'noSpeech' | 'list' | 'price' | 'static' | 'dialog' | 'product' | 'longLandscape' | 'request' | 'lexicon' | 'fastCuts' | 'default';
export type GenreCandidate = { genre: MontageGenre; confidence: number; why?: string; whyCode?: WhyCode };
export type GenreDetection = { top: GenreCandidate[]; decided: boolean; source: 'rules' | 'llm' | 'blend'; speechless: boolean };

export const isSpeechless = (s: Pick<GenreSignals, 'speechRatio' | 'wordCount' | 'durationSec'>) => s.speechRatio < SPEECHLESS_RATIO || (s.durationSec > 5 && s.wordCount < 4);
export const speechRequired = (genre: MontageGenre | undefined | null) => !genre || !NO_SPEECH_GENRES.includes(genre);
/** Genres the person may pick: without speech only those that work without words. */
export const selectableGenres = (speechless: boolean): readonly MontageGenre[] => speechless ? NO_SPEECH_GENRES : MONTAGE_GENRES;
/** One still per second for family B, up to 35 (stillTimes adds up to five edge frames; the server accepts 40). */
export const stillCountForGenre = (genre: MontageGenre | undefined | null, durationSec: number) => genre && DENSE_STILL_GENRES.includes(genre) ? Math.min(35, Math.max(24, Math.ceil(durationSec))) : 24;

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

export function aspectOf(width: number, height: number): Aspect {
  const ratio = width / Math.max(1, height);
  return ratio > 1.15 ? 'landscape' : ratio < 0.87 ? 'portrait' : 'square';
}

/** Signals from the transcript words and the video facts. Pure; the browser computes it, the server may recompute pieces of it. */
export function computeSignals(input: { words: ClaudeWord[]; durationSec: number; width: number; height: number; request?: string; products?: string[]; sceneRate?: number | null }): GenreSignals {
  const { words, durationSec } = input;
  const duration = Math.max(0.1, durationSec);
  const speechSec = Math.min(duration, words.reduce((sum, w) => sum + Math.max(0, w.e - w.s), 0));
  const text = words.map(w => w.w).join(' ');
  const lowered = text.toLowerCase();
  const first = words.slice(0, 12).map(w => w.w).join(' ');
  const request = (input.request ?? '').trim();
  const hits = lexiconHits(lowered);
  for (const [genre, count] of Object.entries(lexiconHits(request.toLowerCase())) as [MontageGenre, number][]) hits[genre] = Math.min(8, (hits[genre] ?? 0) + count * 2);
  let turns = 0;
  for (let i = 1; i < words.length; i++) {
    const gap = words[i].s - words[i - 1].e;
    if ((gap > 0.6 && /[?]$/.test(words[i - 1].w.trim())) || gap > 1.2) turns++;
  }
  const products = (input.products ?? []).map(p => p.trim().toLowerCase()).filter(p => p.length >= 3);
  return {
    durationSec: +duration.toFixed(2), wordCount: words.length,
    speechRatio: +clamp01(speechSec / duration).toFixed(3), wpm: speechSec > 1 ? Math.round(words.length / (speechSec / 60)) : 0,
    turns, sceneRate: typeof input.sceneRate === 'number' && Number.isFinite(input.sceneRate) ? +Math.max(0, input.sceneRate).toFixed(1) : null,
    aspect: aspectOf(input.width, input.height),
    numberFirst: /(?<![\p{L}\d])\d+(?:[.,]\d+)?(?![\p{L}\d])/u.test(first), listCountPhrase: LIST_COUNT_PHRASE.test(words.slice(0, 25).map(w => w.w).join(' ')),
    price: /(?:\d\s?(?:€|eur|euro|eiro|евро|\$|usd)|[€$]\s?\d)/iu.test(text), domain: /(?<![\p{L}\d])(?:[\p{L}\d-]+\.)+(?:lv|com|eu|ru|net|org|lt|ee|de|io|app)(?![\p{L}\d])/iu.test(text),
    address: /(?<![\p{L}\d])(?:iela|ielā|prospekts|bulvāris|street|avenue|улица|ул\.|проспект)(?![\p{L}\d])/iu.test(text),
    productMentioned: products.some(p => lowered.includes(p)),
    lexicon: hits, hasRequest: request.length > 0,
  };
}

type Scored = Record<MontageGenre, number>;
const zero = () => Object.fromEntries(MONTAGE_GENRES.map(g => [g, 0])) as Scored;

/** The rules: additive points per genre from the signals (kept in one readable table, each with the reason shown to the client). */
export function scoreGenres(s: GenreSignals): { points: Scored; why: Partial<Record<MontageGenre, WhyCode>> } {
  const pts = zero();
  const why: Partial<Record<MontageGenre, WhyCode>> = {};
  const add = (genre: MontageGenre, n: number, code: WhyCode) => { pts[genre] += n; if (!why[genre] || n >= 2) why[genre] = code; };
  const scenes = s.sceneRate ?? 0, measured = s.sceneRate !== null;
  const speechless = isSpeechless(s);
  const stillShot = measured ? scenes < 6 : true;

  // default: a person talking to the camera
  add('talking_head', 1.8, 'default');
  if (!speechless && s.speechRatio >= 0.75 && stillShot && s.turns <= 1) add('talking_head', 3.2, 'static');
  if (!speechless && s.speechRatio >= 0.75 && stillShot && s.turns <= 1) add('expert_tip', 0.8, 'static');

  // no speech: the four genres that work without words
  if (speechless) {
    add('process_asmr', 3, 'noSpeech'); add('before_after', 2, 'noSpeech'); add('meme_trend', 2, 'noSpeech'); add('vlog', 2, 'noSpeech');
    if (measured && scenes >= 14) { add('vlog', 1.5, 'fastCuts'); add('before_after', 1, 'fastCuts'); add('meme_trend', 1, 'fastCuts'); }
    if (measured && scenes < 6) add('process_asmr', 1.5, 'static');
    if (s.durationSec < 15) add('meme_trend', 1.5, 'noSpeech');
  } else if (s.speechRatio < 0.35) {
    add('process_asmr', 1, 'noSpeech'); add('vlog', 0.8, 'noSpeech'); add('before_after', 0.8, 'noSpeech');
  }

  // lists
  if (s.listCountPhrase) add('listicle', 4, 'list');
  if (s.numberFirst) add('listicle', 1.2, 'list');
  // selling
  if (s.price && s.domain) add('promo', 3, 'price'); else if (s.price) { add('promo', 1.5, 'price'); add('product_review', 0.5, 'price'); }
  if (s.domain && !s.price) add('promo', 0.8, 'price');
  if (s.address) add('promo', 0.8, 'price');
  if (s.productMentioned) { add('product_review', 2, 'product'); add('ugc_ad', 1, 'product'); add('promo', 0.5, 'product'); }
  // several voices
  if (s.turns >= 4 && measured && scenes >= 8) add('comedy_sketch', 2.5, 'dialog');
  else if (s.turns >= 4) { add('interview_clip', 1.5, 'dialog'); add('comedy_sketch', 1, 'dialog'); }
  if (s.aspect === 'landscape' && s.durationSec > 120) add('interview_clip', 2.5, 'longLandscape');
  if (s.turns >= 3 && s.aspect === 'landscape') add('interview_clip', 1.5, 'dialog');
  if (!speechless && measured && scenes >= 14) { add('vlog', 1.2, 'fastCuts'); add('before_after', 0.6, 'fastCuts'); }
  if (s.durationSec > 40 && s.speechRatio > 0.6) add('story', 0.6, 'default');
  if (s.durationSec < 15 && !speechless) add('meme_trend', 0.4, 'default');

  // words (the request counts double already)
  for (const [genre, count] of Object.entries(s.lexicon) as [MontageGenre, number][]) {
    const bonus = Math.min(4, count) * 1.6;
    // a word list is weak evidence for genres that need a picture to be true
    add(genre, bonus, s.hasRequest && count >= 2 ? 'request' : 'lexicon');
  }
  // the more the words say about another genre, the less «just a person talking» explains the video
  const strongestWords = Math.max(0, ...(Object.entries(s.lexicon) as [MontageGenre, number][]).filter(([g]) => g !== 'talking_head').map(([, count]) => Math.min(4, count) * 1.6));
  if (strongestWords > 0) pts.talking_head -= Math.min(2.5, strongestWords * 0.6);
  if (speechless) for (const g of MONTAGE_GENRES) if (!NO_SPEECH_GENRES.includes(g)) pts[g] *= 0.2;
  return { points: pts, why };
}

/** Points -> probabilities (softmax, baseline zero): one clear leader gets a high share, a tie splits it. */
export function genreProbabilities(points: Scored): Scored {
  const exps = MONTAGE_GENRES.map(g => Math.exp(points[g]));
  const total = exps.reduce((a, b) => a + b, 0);
  return Object.fromEntries(MONTAGE_GENRES.map((g, i) => [g, exps[i] / total])) as Scored;
}

const ranked = (p: Scored, allowed: readonly MontageGenre[]) => [...allowed].sort((a, b) => p[b] - p[a] || MONTAGE_GENRES.indexOf(a) - MONTAGE_GENRES.indexOf(b));

/** Step 1: the rules alone. top[] holds the three best (restricted to the genres that work without speech when there is none). */
export function detectByRules(signals: GenreSignals): GenreDetection {
  const { points, why } = scoreGenres(signals);
  const speechless = isSpeechless(signals);
  const allowed = selectableGenres(speechless);
  const probabilities = genreProbabilities(points);
  // inside a restricted list the shares are renormalised, so they still add up to one
  const sum = allowed.reduce((a, g) => a + probabilities[g], 0) || 1;
  const top = ranked(probabilities, allowed).slice(0, 3).map(genre => ({ genre, confidence: +(probabilities[genre] / sum).toFixed(3), ...(why[genre] ? { whyCode: why[genre] } : {}) }));
  return { top, decided: top[0].confidence >= GENRE_CONFIDENCE_MIN, source: 'rules', speechless };
}

/** The rules are sure enough that no model call is needed (§4.3 step 1). */
export function rulesAreSure(detection: GenreDetection): boolean {
  const [a, b] = detection.top;
  return Boolean(a) && a.confidence >= RULES_SURE_CONFIDENCE && (!b || a.confidence >= RULES_SURE_LEAD * b.confidence);
}

export type ModelPick = { genre: MontageGenre; confidence: number; why?: string };
/** A model's "why" line is shown to the client, so code checks it: at most 90 characters, one line, no digits that are not in the signals. */
export function cleanWhy(why: unknown, signals: Pick<GenreSignals, 'durationSec' | 'wordCount' | 'wpm' | 'turns'>): string | undefined {
  if (typeof why !== 'string') return undefined;
  const text = why.replace(/\s+/g, ' ').trim();
  if (!text || text.length > 90) return undefined;
  const known = new Set<string>([signals.durationSec, signals.wordCount, signals.wpm, signals.turns].flatMap(n => [String(n), String(Math.round(n))]));
  for (const digits of text.match(/\d+/g) ?? []) if (!known.has(digits)) return undefined;
  return text;
}

/** §4.3: 0.6·model + 0.4·rules. A genre the model did not name gets model confidence 0. Without the model's answer the rules stand alone. */
export function blendDetection(rules: GenreDetection, model: ModelPick[] | null, signals: GenreSignals): GenreDetection {
  if (!model?.length) return rules;
  const probabilities = new Map(rules.top.map(c => [c.genre, c.confidence] as const));
  const allowed = selectableGenres(rules.speechless);
  const byModel = new Map(model.filter(m => allowed.includes(m.genre)).map(m => [m.genre, m] as const));
  const scores = new Map<MontageGenre, number>();
  for (const genre of new Set<MontageGenre>([...rules.top.map(c => c.genre), ...byModel.keys()])) {
    scores.set(genre, 0.6 * clamp01(byModel.get(genre)?.confidence ?? 0) + 0.4 * (probabilities.get(genre) ?? 0));
  }
  const top = [...scores].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([genre, confidence]) => {
    const why = cleanWhy(byModel.get(genre)?.why, signals);
    const code = rules.top.find(c => c.genre === genre)?.whyCode;
    return { genre, confidence: +confidence.toFixed(3), ...(why ? { why } : code ? { whyCode: code } : {}) };
  });
  return { top, decided: top[0].confidence >= GENRE_CONFIDENCE_MIN, source: 'blend', speechless: rules.speechless };
}
