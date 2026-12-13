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

/**
 * The person's taps on the summary line (absent = what the text and the files say). `wholeAt`: how many clips were on the list when
 * «целиком / нарезка» was tapped — a tap made for ONE video never makes a list of several whole (live 13.12: a whole kept from an earlier
 * single-video visit turned 7 picked Polar clips into «только картинка»); 0 = always (the «Только титры» link).
 */
export type IntentOverrides = { whole?: boolean; wholeAt?: number; plaques?: boolean; captions?: boolean; broll?: boolean; captionLang?: Lang };
/** A single video longer than this that nobody asked to cut stays whole (an edited reel is 1–5 min; raw footage to cut comes with a task). */
export const KEEP_WHOLE_AFTER_SEC = 60;

export type ResolvedIntent = {
  /** no cuts, no pause removal: every talking clip goes whole, in the list's order (several clips: each one whole, one after another) */
  whole: boolean;
  /** the brand's plaques / motion graphics, made on the server inside the build */
  plaques: boolean;
  captions: boolean;
  /** b-roll from the other videos is used (false: only the talking videos go to the build) */
  broll: boolean;
  /** only the captions of the main video, nothing else (the «Только титры» path: the editor or the server captions build) */
  captionsOnly: boolean;
  captionLang: Lang;
  speechLang: Lang;
  /**
   * why `whole` is what it is (the screen says it under the line): person = a tap; text = «не резать» / «уже смонтировано»; long / additions =
   * one video; cut = the text asks to cut; several = several clips and no «не резать» → the best pieces; default = one short clip
   */
  wholeWhy: "person" | "text" | "long" | "additions" | "cut" | "several" | "default";
};

/** Is a stored «целиком / нарезка» tap still the person's choice for a list of `count` clips? */
export function wholeTapHolds(o: IntentOverrides, count: number): boolean {
  if (o.whole === undefined) return false;
  if (o.wholeAt === 0) return true;
  // a tap from before `wholeAt` existed was made on the one-video screen
  return (o.wholeAt ?? 1) > 1 === count > 1;
}

/**
 * Signals + files + taps → what the build does. Rules (owner 12.12, 13.12):
 *  - a tap wins (when it was made for a list of this kind, `wholeTapHolds`); «не резать» / «уже смонтировано» / «только титры» in the text →
 *    whole; a cut asked in the text → cut;
 *  - SEVERAL clips and no such words → the best pieces (never whole by default: the clips' speech is the material — owner 13.12);
 *  - one video and the text names only additions (plaques, captions, music) → whole;
 *  - one video longer than ~60 s that nobody asked to cut → whole (an already edited reel);
 *  - otherwise the montage cuts (a short raw clip).
 * `files.brollCount` = the OTHER clips on the list (talking or not). Captions-only = whole, no plaques, no b-roll.
 */
export function resolveIntent(s: IntentSignals, files: { brollCount: number; mainSec: number | null }, pair: { speech: Lang; captions: Lang }, o: IntentOverrides = {}): ResolvedIntent {
  const brollAvailable = files.brollCount > 0;
  const several = files.brollCount > 0;
  const broll = brollAvailable && (o.broll ?? (s.captionsOnly ? false : s.broll ?? true));
  const additionsOnly = !s.cut && (s.plaques === true || s.captions === true) && !several;
  let whole: boolean, wholeWhy: ResolvedIntent["wholeWhy"];
  if (wholeTapHolds(o, files.brollCount + 1)) { whole = o.whole!; wholeWhy = "person"; }
  else if (s.keep) { whole = true; wholeWhy = "text"; }
  else if (s.cut) { whole = false; wholeWhy = "cut"; }
  else if (several) { whole = false; wholeWhy = "several"; }
  else if (additionsOnly) { whole = true; wholeWhy = "additions"; }
  else if ((files.mainSec ?? 0) > KEEP_WHOLE_AFTER_SEC) { whole = true; wholeWhy = "long"; }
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

/**
 * Owner 13.12: «выбрал видео разные и пишу ниже: из этого смонтируй то и то, за основу можешь брать такой-то ролик». Which picked clips the
 * text names as the base (speech) and which as only the picture — by file name (case-insensitive, with or without the extension) or by order
 * («первое видео», «второе», «последнее»). `main`/`broll`: indices into `names`; empty = the text says nothing. The AI reading refines it
 * (intent-ai.ts); this is the phrase reading, used at once and when the AI is off. Pure.
 */
export type ClipPick = { main: number[]; broll: number[]; moments: string; base?: number[] };
export const NO_PICK: ClipPick = { main: [], broll: [], moments: "", base: [] };

const MAIN_WORDS = /основ|реч[ьи]|говор|главн|базов|galven|run[aā]|pamat|main|speech|base|talk/u;
/** «за основу» / «основное» — the backbone clip (leads the reel), a narrower sense than «речь из …» (owner 13.12, live Polar brief) */
const BASE_WORDS = /основ|главн|базов|galven|pamat|main|base/u;
const BROLL_WORDS = /картинк|подс[ъь]?[её]м|b-?roll|перебивк|attēl|papildkadr|picture|cutaway/u;
/** the rest explicitly without their sound («остальное только картинкой», «без звука», «muted») */
const MUTE_WORDS = /без\s+звук|беззвуч|bez\s+skaņ|no\s+sound|muted|without\s+sound/u;
const REST_WORDS = /остальн|pārēj|the rest|others/u;
const ORDINALS: Array<[RegExp, (n: number) => number]> = [
  [/перв|pirm|first|1-?е|1-?ое/u, () => 0], [/втор|otr|second|2-?е|2-?ое/u, () => 1], [/трет|treš|third|3-?е|3-?ье/u, () => 2],
  [/четв[её]рт|ceturt|fourth/u, () => 3], [/пят|piekt|fifth/u, () => 4], [/последн|pēdēj|last/u, (n) => n - 1],
];
const ORD_NOUN = /(видео|ролик|клип|video|klip|clip)/u;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/** The clips one sentence names: by file name, or «второе видео» / «otrais video» / «last clip». */
function clipsIn(sentence: string, names: readonly string[]): number[] {
  const out = new Set<number>();
  names.forEach((n, i) => {
    const base = norm(n).replace(/\.[a-z0-9]{2,4}$/u, "");
    if (base.length < 3) return;
    if (new RegExp(`(?<![\\p{L}\\p{N}])${esc(base)}(?:\\.[a-z0-9]{2,4})?(?![\\p{L}\\p{N}])`, "u").test(sentence)) out.add(i);
  });
  if (ORD_NOUN.test(sentence)) {
    for (const w of sentence.split(/\s+/u)) for (const [re, at] of ORDINALS) if (re.test(w)) { const k = at(names.length); if (k >= 0 && k < names.length) out.add(k); }
  }
  return [...out];
}

export function roughClipPick(text: string | null | undefined, names: readonly string[]): ClipPick {
  const t = norm(text);
  if (!t || names.length < 2) return { ...NO_PICK };
  const main = new Set<number>(), broll = new Set<number>(), base = new Set<number>();
  let restAny = false, restPic = false;
  // sentences (a dot inside «IMG_2454.MOV» is not an end)
  for (const s of t.split(/[;\n!?]|\.(?=\s|$)|,\s*(?=(?:а|и|из|no|un|and|from)\s|остальн|pārēj|the rest|others)/u)) {
    const named = clipsIn(s, names);
    const isMain = MAIN_WORDS.test(s), isBroll = BROLL_WORDS.test(s) || MUTE_WORDS.test(s);
    if (REST_WORDS.test(s) && !named.length) { restAny = true; if (isBroll && !isMain) restPic = true; }
    if (!named.length) continue;
    if (isMain && !isBroll) { named.forEach((k) => main.add(k)); if (BASE_WORDS.test(s)) named.forEach((k) => base.add(k)); }
    else if (isBroll && !isMain) named.forEach((k) => broll.add(k));
  }
  if (!main.size && !broll.size) return { ...NO_PICK };
  // owner 13.12 (live Polar brief): a base named does NOT make the others the picture — «из остальных интересные моменты: диалог, где
  // спрашивают как тебе» are SPOKEN moments; the others stay with listening (heard talking → «Основное») unless the text says
  // «остальное только картинкой / без звука»
  if (restPic) for (let i = 0; i < names.length; i++) { if (!main.has(i)) broll.add(i); }
  else if (!main.size && restAny) for (let i = 0; i < names.length; i++) { if (!broll.has(i)) main.add(i); }
  return { main: [...main].sort((a, b) => a - b), broll: [...broll].filter((k) => !main.has(k)).sort((a, b) => a - b), moments: "", base: [...base].sort((a, b) => a - b) };
}
