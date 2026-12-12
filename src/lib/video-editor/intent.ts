/**
 * What the person asked for in «Новый ролик» (owner 12.12: «тебе по запросу всё это понимать надо. я всё пишу конкретно там»). His case: an
 * already edited 4:19 Polar reel and the text «плашки в премиум стиле Polar и титры» — the video must stay whole (no cuts), with the brand's
 * plaques and captions. Two buttons and a «не резать» tick made him guess; now the text decides and the screen shows ONE line of what will be
 * done («Видео целиком · плашки Polar · титры LV»), each part tappable.
 *
 *  - `roughSignals(text)`: what the text says, by phrases (RU / LV / EN) — instant on the screen, the fallback when the AI is off, and the
 *    server's safety net (a «не режь» in the text is never cut, whatever else said otherwise);
 *  - `mergeSignals(rough, ai)`: the AI reading (`intent-ai.ts`) refines the rough one; «не резать» from either side always wins;
 *  - `resolveIntent(...)`: signals + the chosen files + the person's taps → the plan of the build (whole / cut, plaques, captions, b-roll,
 *    languages) and the parts of the summary line.
 * Pure and browser-safe: the start screen, the server build and the tests use it.
 */
import { wantsKeepWhole } from "./build-rules";

export type Lang = "lv" | "ru" | "en";
/** What the text says; `null` = it says nothing about it. */
export type IntentSignals = {
  /** «не резать», «уже смонтировано», «оставь как есть» */
  keep: boolean;
  /** asks to cut: «нарежь», «сократи», «до 30 секунд», «выбери лучшие куски» */
  cut: boolean;
  /** «только титры», «просто протитровать» */
  captionsOnly: boolean;
  plaques: boolean | null;
  captions: boolean | null;
  broll: boolean | null;
  captionLang: Lang | null;
  speechLang: Lang | null;
};
export const NO_SIGNALS: IntentSignals = { keep: false, cut: false, captionsOnly: false, plaques: null, captions: null, broll: null, captionLang: null, speechLang: null };

const norm = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/ё/gu, "е").replace(/[«»"“”„]/gu, " ").replace(/\s+/gu, " ").trim();

const KEEP_MORE = [
  /без\s*монтажа|не\s*монтируй|оставь(те)?\s*(как\s*есть|целиком|все\s*как\s*есть)|не\s*трогай(те)?\s*(видео|ролик|рилс)/u,
  /(рилс|reels?|ролик|видео)\s*уже\s*(смонтирован|готов|нарезан)/u,
  /nemontē|atstāj(iet)?\s*(kā\s*ir|visu)|nav\s*jāgriež|negriezīsim/u,
  /leave\s*(it\s*)?as\s*is|no\s*editing|don'?t\s*edit/u,
];
const CUT = [
  /(?<!не\s)(нарежь|нарежьте|нарезать|нарезку|сократи|сократить|сократите|укороти|покороче|сделай\s*короче|выреж|вырежи|склей|выбери\s*(лучшие|лучшее|куски|моменты)|убери\s*(паузы|лишнее|повторы)|смонтируй\s*из|собери\s*из)/u,
  /до\s*\d{1,3}\s*(с\b|сек)/u,
  /(?<!ne)(sagriez|saīsini|saīsināt|īsāk|izgriez|izvēlies\s*labāk)/u,
  /\b(cut\s*(it|down|into|the\s*best)|shorten|trim\s*to|make\s*it\s*shorter|best\s*(bits|moments|parts)|highlights)\b/u,
];
const CAPTIONS_ONLY = [
  /(только|просто|лишь)\s*(титры|субтитры|сабы|титровка|протитр)/u,
  /(^|\s)(просто\s*)?протитр(уй|уйте|овать)/u,
  /(tikai|vienkārši)\s*(titr|subtitr)|tikai\s*sataisi\s*titrus/u,
  /\b(only|just)\s*(captions|subtitles|subs)\b|\bjust\s*caption\s*it\b/u,
];
const PLAQUES_NO = /без\s*(плашек|графики|анимаци|моушн)|(плашки|графика|анимации)\s*не\s*(нужны|надо)|не\s*(нужны|надо)\s*(плашки|графика|анимации)|bez\s*(plāksn|grafik|animācij)|\bno\s*(graphics|overlays|plaques|animations)\b/u;
const PLAQUES_YES = /плашк|графи|моушн|анимац|инфограф|заголов|plāksn|grafik|animācij|\b(graphics|overlays?|plaques?|lower\s*thirds?|motion)\b/u;
const CAPTIONS_NO = /без\s*(титров|субтитров|сабов)|(титры|субтитры)\s*не\s*(нужны|надо)|bez\s*(titriem|subtitriem)|\bno\s*(captions|subtitles)\b/u;
const CAPTIONS_YES = /титр|субтитр|сабы|протитр|titr|subtitr|\b(captions?|subtitles?|subs)\b/u;
const BROLL_NO = /без\s*(подсъ[её]м|перебивок|вставок|b-?roll)|(подсъ[её]мы|перебивки)\s*не\s*(нужны|надо)|bez\s*(papildkadr|b-?roll)|\bno\s*b-?roll\b/u;
const BROLL_YES = /подсъ[её]м|перебивк|b-?roll|papildkadr/u;

const LANG_WORD: Array<[RegExp, Lang]> = [
  [/^(латыш|латвийск|lv$|latv|latvisk|latviešu)/u, "lv"],
  [/^(русск|рус$|ru$|krievu|krievisk|russian)/u, "ru"],
  [/^(английск|англ|en$|eng|angļu|anglisk)/u, "en"],
];
const langOf = (w: string | undefined): Lang | null => { if (!w) return null; for (const [re, l] of LANG_WORD) if (re.test(w)) return l; return null; };

/** «титры LV», «латышские титры», «титры на латышском», «titri latviski», «latviešu subtitri», «captions in English». */
function captionLangOf(t: string): Lang | null {
  const after = /(?:титр\p{L}*|субтитр\p{L}*|сабы|titr\p{L}*|subtitr\p{L}*|captions?|subtitles?)\s+(?:на\s+|in\s+|-\s*)?([\p{L}]+)/u.exec(t);
  const a = langOf(after?.[1]);
  if (a) return a;
  const before = /([\p{L}]+)\s+(?:титр\p{L}*|субтитр\p{L}*|сабы|titr\p{L}*|subtitr\p{L}*|captions?|subtitles?)/u.exec(t);
  return langOf(before?.[1]);
}
/** «говорит по-русски», «речь на русском», «runā krieviski», «speech in Russian». */
function speechLangOf(t: string): Lang | null {
  const m = /(?:речь|говор\p{L}*|по-)\s*(?:на\s+)?([\p{L}]+)|runā\s+([\p{L}]+)|(?:speech|spoken|speaks?)\s+(?:is\s+)?(?:in\s+)?([\p{L}]+)/u.exec(t);
  return langOf(m?.[1] ?? m?.[2] ?? m?.[3]);
}

/** The person's text → signals, by phrases. Pure. */
export function roughSignals(text: string | null | undefined): IntentSignals {
  const t = norm(text);
  if (!t) return { ...NO_SIGNALS };
  const plaques = PLAQUES_NO.test(t) ? false : PLAQUES_YES.test(t) ? true : null;
  const captions = CAPTIONS_NO.test(t) ? false : CAPTIONS_YES.test(t) ? true : null;
  const broll = BROLL_NO.test(t) ? false : BROLL_YES.test(t) ? true : null;
  // «только титры и плашки» asks for plaques too: that is not «captions only»
  const captionsOnly = CAPTIONS_ONLY.some((r) => r.test(t)) && plaques !== true;
  const keep = wantsKeepWhole(t) || KEEP_MORE.some((r) => r.test(t)) || captionsOnly;
  return { keep, cut: !keep && CUT.some((r) => r.test(t)), captionsOnly, plaques, captions, broll, captionLang: captionLangOf(t), speechLang: speechLangOf(t) };
}

/**
 * The AI reading refines the phrases: its non-null answers win, except that «не резать» from the phrases is never undone (owner: never cut
 * when the text says not to) and a cut the AI hears is dropped when the text says «не резать».
 */
export function mergeSignals(rough: IntentSignals, ai: Partial<IntentSignals> | null | undefined): IntentSignals {
  if (!ai) return rough;
  const pick = <K extends keyof IntentSignals>(k: K): IntentSignals[K] => (ai[k] === null || ai[k] === undefined ? rough[k] : (ai[k] as IntentSignals[K]));
  const keep = rough.keep || ai.keep === true || ai.captionsOnly === true;
  const plaques = pick("plaques");
  return {
    keep, cut: !keep && (ai.cut ?? rough.cut) === true, captionsOnly: (ai.captionsOnly ?? rough.captionsOnly) === true && plaques !== true,
    plaques, captions: pick("captions"), broll: pick("broll"), captionLang: pick("captionLang"), speechLang: pick("speechLang"),
  };
}

/** The person's taps on the summary line (absent = what the text and the files say). */
export type IntentOverrides = { whole?: boolean; plaques?: boolean; captions?: boolean; broll?: boolean; captionLang?: Lang };
/** A single video longer than this that nobody asked to cut stays whole (an edited reel is 1–5 min; raw footage to cut comes with a task). */
export const KEEP_WHOLE_AFTER_SEC = 60;

export type ResolvedIntent = {
  /** the main video stays whole: no cuts, no pause removal */
  whole: boolean;
  /** the brand's plaques / motion graphics, made on the server inside the build */
  plaques: boolean;
  captions: boolean;
  /** b-roll from the other videos is used (false: only the main video goes to the build) */
  broll: boolean;
  /** only the captions of the main video, nothing else (the «Только титры» path: the editor or the server captions build) */
  captionsOnly: boolean;
  captionLang: Lang;
  speechLang: Lang;
  /** why `whole` is what it is (the summary says «по тексту» / «длинное видео» / «вы выбрали») */
  wholeWhy: "person" | "text" | "long" | "additions" | "cut" | "default";
};

/**
 * Signals + files + taps → what the build does. Rules (owner 12.12):
 *  - a tap wins; «не резать» / «уже смонтировано» / «только титры» in the text → whole; a cut asked in the text → cut;
 *  - one video (no b-roll used) and the text names only additions (plaques, captions, music) → whole;
 *  - one video longer than ~60 s that nobody asked to cut → whole (an already edited reel);
 *  - otherwise the montage cuts (several clips, a short raw clip, an empty text with b-roll).
 * Captions-only = whole, no plaques, no b-roll.
 */
export function resolveIntent(s: IntentSignals, files: { brollCount: number; mainSec: number | null }, pair: { speech: Lang; captions: Lang }, o: IntentOverrides = {}): ResolvedIntent {
  const brollAvailable = files.brollCount > 0;
  const broll = brollAvailable && (o.broll ?? (s.captionsOnly ? false : s.broll ?? true));
  const additionsOnly = !s.cut && (s.plaques === true || s.captions === true) && !brollAvailable;
  let whole: boolean, wholeWhy: ResolvedIntent["wholeWhy"];
  if (o.whole !== undefined) { whole = o.whole; wholeWhy = "person"; }
  else if (s.keep) { whole = true; wholeWhy = "text"; }
  else if (s.cut) { whole = false; wholeWhy = "cut"; }
  else if (additionsOnly) { whole = true; wholeWhy = "additions"; }
  else if (!broll && (files.mainSec ?? 0) > KEEP_WHOLE_AFTER_SEC) { whole = true; wholeWhy = "long"; }
  else { whole = false; wholeWhy = "default"; }
  const plaques = o.plaques ?? (s.captionsOnly ? false : s.plaques ?? true);
  const captions = o.captions ?? s.captions ?? true;
  return {
    whole, plaques, captions, broll, captionsOnly: whole && !plaques && !broll && captions, wholeWhy,
    captionLang: o.captionLang ?? s.captionLang ?? pair.captions, speechLang: s.speechLang ?? pair.speech,
  };
}

/** The parts of the summary line, in order; each is one tap target. */
export type IntentPart = { id: "whole" | "plaques" | "captions" | "broll"; on: boolean; lang?: Lang; n?: number };
export function intentParts(r: ResolvedIntent, brollCount: number): IntentPart[] {
  return [
    { id: "whole", on: r.whole },
    { id: "plaques", on: r.plaques },
    { id: "captions", on: r.captions, lang: r.captionLang },
    ...(brollCount > 0 ? [{ id: "broll" as const, on: r.broll, n: brollCount }] : []),
  ];
}
