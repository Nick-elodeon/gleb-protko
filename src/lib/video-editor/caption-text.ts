/** Pure caption text helpers (browser and server). */
import type { MontageDoc } from "./doc";

export type CapLang = "lv" | "ru" | "en";

/** Pure: the card texts replaced by the translations; word slots of a card share the phrase (time of each card is untouched). */
export function applyCardTexts(doc: MontageDoc, texts: string[], lang: CapLang): MontageDoc {
  const words = doc.words.map((w) => ({ ...w }));
  doc.cards.forEach((c, i) => {
    const tr = (texts[i] ?? "").replace(/\s+/gu, " ").trim();
    if (!tr) return;
    const slots = c.to - c.from + 1;
    const toks = tr.split(" ");
    for (let k = 0; k < slots; k++) {
      const w = words[c.from + k];
      if (!w) continue;
      // spread the phrase over the slots; the last slot takes the rest
      const part = k < slots - 1 ? toks.slice(Math.floor((k * toks.length) / slots), Math.floor(((k + 1) * toks.length) / slots)) : toks.slice(Math.floor((k * toks.length) / slots));
      w.raw = w.raw ?? w.text;
      w.text = part.join(" ").slice(0, 80);
    }
  });
  // the speech keeps its language; only the subtitles on screen change
  return { ...doc, words, captionLanguage: lang };
}

export const cardTexts = (doc: MontageDoc) => doc.cards.map((c) => doc.words.slice(c.from, c.to + 1).map((w) => w.text).join(" ").replace(/\s+/gu, " ").trim());


/** Words on the plaques (animation props): plain text strings and string lists; colours, icons, numbers and code are skipped. */
type Slot = { a: number; key: string; idx: number | null };
const SKIP_KEYS = /^(dur|icon|color|colou?r\w*|accent|bg|background|font\w*|size|align|pos\w*|x|y|w|h|kind|variant|style|look|id|src|url|logo)$/iu;
const isText = (v: unknown): v is string => typeof v === "string" && /\p{L}/u.test(v) && !/^#|^rgb|^https?:/iu.test(v) && v.length <= 200;

export function plaqueSlots(doc: { anims?: unknown }): { slots: Slot[]; texts: string[] } {
  const slots: Slot[] = [], texts: string[] = [];
  const anims = Array.isArray(doc.anims) ? (doc.anims as { props?: Record<string, unknown> }[]) : [];
  anims.forEach((an, a) => {
    for (const [key, v] of Object.entries(an.props ?? {})) {
      if (SKIP_KEYS.test(key)) continue;
      if (isText(v)) { slots.push({ a, key, idx: null }); texts.push(v); }
      else if (Array.isArray(v)) v.forEach((x, idx) => { if (isText(x)) { slots.push({ a, key, idx }); texts.push(x); } });
    }
  });
  return { slots, texts };
}

export function applyPlaqueTexts<T extends { anims?: unknown }>(doc: T, slots: Slot[], texts: string[]): T {
  if (!Array.isArray(doc.anims) || !slots.length) return doc;
  const anims = (doc.anims as { props?: Record<string, unknown> }[]).map((an) => ({ ...an, props: { ...(an.props ?? {}) } }));
  slots.forEach((s, i) => {
    const tr = (texts[i] ?? "").trim();
    if (!tr) return;
    const props = anims[s.a].props!;
    const cur = props[s.key];
    // keep the case style of the original (titles in capitals stay in capitals)
    const orig = s.idx === null ? String(cur) : String((cur as unknown[])[s.idx]);
    const val = orig === orig.toUpperCase() && orig !== orig.toLowerCase() ? tr.toUpperCase() : tr;
    if (s.idx === null) props[s.key] = val; else { const arr = [...(cur as unknown[])]; arr[s.idx] = val; props[s.key] = arr; }
  });
  return { ...doc, anims };
}

/**
 * Subtitles in another language than the speech: cards are joined into whole sentences (up to . ! ?), each sentence is
 * translated as a whole, then its words are laid back over the same cards in proportion to the original words — so the
 * timing and the cut points stay and the text reads as one phrase, not as word-by-word fragments.
 */
export function sentencesOf(cards: string[]): number[][] {
  const out: number[][] = [];
  let cur: number[] = [];
  cards.forEach((t, i) => {
    cur.push(i);
    if (/[.!?…]["»)]?\s*$/u.test(t) || cur.length >= 6) { out.push(cur); cur = []; }
  });
  if (cur.length) out.push(cur);
  return out;
}

export function spreadOverCards(cards: string[], groups: number[][], translated: string[]): string[] {
  const res = [...cards];
  groups.forEach((g, gi) => {
    const words = (translated[gi] ?? "").replace(/\s+/gu, " ").trim().split(" ").filter(Boolean);
    if (!words.length) return;
    const weights = g.map((i) => Math.max(1, cards[i].split(/\s+/u).filter(Boolean).length));
    const total = weights.reduce((a, b) => a + b, 0);
    let pos = 0, acc = 0;
    g.forEach((i, k) => {
      acc += weights[k];
      const end = k === g.length - 1 ? words.length : Math.max(pos + 1, Math.round((acc / total) * words.length));
      res[i] = words.slice(pos, Math.min(end, words.length)).join(" ") || words[words.length - 1];
      pos = Math.min(end, words.length);
    });
  });
  return res;
}


// ------------------------------------------------------------------ stored tracks (one button switches the language)

type TrackDoc = { words: { text: string; start?: number }[]; anims?: unknown; speechLanguage?: CapLang; captionLanguage?: CapLang; tracks?: Partial<Record<CapLang, { words: string[]; plaques?: Record<string, Record<string, unknown>>; key?: string }>> };

/** Identity of the transcript a track was made for: word count and timings. */
export function transcriptKey(d: { words: { start?: number }[] }): string {
  let h = 0;
  for (const w of d.words) h = (h * 31 + Math.round((w.start ?? 0) * 100)) % 1_000_000_007;
  return `${d.words.length}:${h}`;
}

// ------------------------------------------------------------------ which language the words really are in

const LV_WORDS = new Set(["un", "ir", "ar", "no", "uz", "kas", "par", "es", "mēs", "jūs", "tas", "tā", "šis", "šī", "bet", "lai", "jā", "nē", "vai", "kā", "ka", "arī", "jau", "tikai", "mums", "jums", "šeit", "ļoti", "labi", "paldies", "aizkari", "mājas"]);
const EN_WORDS = new Set(["the", "and", "is", "you", "to", "of", "we", "it", "this", "that", "for", "with", "are", "our", "your", "in", "on", "what", "how", "so", "be", "have", "do", "not", "my", "can", "just", "very", "here", "curtains", "home"]);

/**
 * The language the given texts are written in, from their letters (06.12: «Язык ролика: LV» was taken for the speech language
 * while the speech was Russian — the LV button looked pressed and did nothing, and Russian words were stored as the LV track).
 * Cyrillic → ru; Latin with Latvian letters or Latvian function words → lv; Latin with English function words → en. Null when unclear.
 */
export function detectLanguage(texts: readonly string[]): CapLang | null {
  let cyr = 0, lat = 0, lvMarks = 0, enMarks = 0;
  for (const raw of texts) {
    for (const tok of raw.toLowerCase().split(/[^\p{L}]+/u)) {
      if (!tok) continue;
      if (/[\u0400-\u04FF]/u.test(tok)) { cyr++; continue; }
      if (!/[a-zāčēģīķļņšūž]/u.test(tok)) continue;
      lat++;
      if (/[āčēģīķļņšūž]/u.test(tok) || LV_WORDS.has(tok)) lvMarks++;
      if (EN_WORDS.has(tok)) enMarks++;
    }
  }
  if (cyr + lat < 2) return null;
  if (cyr > lat) return "ru";
  if (lat < cyr * 2) return null;
  if (lvMarks > enMarks && lvMarks >= Math.max(1, lat * 0.08)) return "lv";
  if (enMarks > lvMarks && enMarks >= Math.max(1, lat * 0.08)) return "en";
  return null;
}

/** Do these texts look written in `lang` (same alphabet; for lv/en also not clearly the other one)? Unclear texts pass. */
export function looksLike(texts: readonly string[], lang: CapLang): boolean {
  const d = detectLanguage(texts);
  if (!d) {
    // short or mixed text: only the alphabet is checked
    const words = texts.join(" ").split(/[^\p{L}]+/u).filter(Boolean);
    const cyr = words.filter((w) => /[\u0400-\u04FF]/u.test(w)).length;
    return lang === "ru" ? cyr >= words.length / 2 || !words.length : cyr <= words.length / 3;
  }
  return d === lang;
}

/** Language shown on screen now: the stored mark, unless the words on screen plainly say otherwise. */
export const shownLanguage = (d: TrackDoc): CapLang | null => {
  const declared = d.captionLanguage ?? d.speechLanguage ?? null;
  const seen = detectLanguage(d.words.map((w) => w.text));
  if (!seen) return declared;
  if (!declared) return seen;
  return seen === declared ? declared : seen;
};

/** Language of the speech: the stored mark, unless the spoken words (`raw` of translated ones) plainly say otherwise. */
export const speechLanguageOf = (d: TrackDoc): CapLang | null => {
  const seen = detectLanguage(d.words.map((w) => (w as { raw?: string }).raw ?? w.text));
  return seen ?? d.speechLanguage ?? null;
};

/** The words and plaque texts on screen now, as a track. */
export function currentTrack(d: TrackDoc): { words: string[]; plaques: Record<string, Record<string, unknown>>; key: string } {
  const plaques: Record<string, Record<string, unknown>> = {};
  const anims = Array.isArray(d.anims) ? (d.anims as { name: string; props?: Record<string, unknown> }[]) : [];
  const { slots } = plaqueSlots(d);
  for (const sl of slots) {
    const an = anims[sl.a];
    if (!an?.name) continue;
    (plaques[an.name] ??= {})[sl.key] = an.props?.[sl.key];
  }
  return { words: d.words.map((w) => w.text), plaques, key: transcriptKey(d) };
}

/** Saves what is on screen as the track of its language (before a switch or a translation). */
export function rememberTrack<T extends TrackDoc>(d: T): T {
  const lang = shownLanguage(d);
  if (!lang) return d;
  return { ...d, tracks: { ...(d.tracks ?? {}), [lang]: currentTrack(d) } };
}

/** Switches the subtitles and plaque texts to a stored track. Null when there is no usable track for that language. */
export function switchTrack<T extends TrackDoc>(d: T, lang: CapLang): T | null {
  const tr = d.tracks?.[lang];
  if (!tr || !usable(d, tr, lang)) {
    // back to the language of the speech: the spoken words are kept in `raw`, no AI needed
    if (lang === speechLanguageOf(d) && d.words.some((w) => (w as { raw?: string }).raw)) {
      const saved = rememberTrack(d);
      const words = saved.words.map((w) => { const r = (w as { raw?: string }).raw; return r ? { ...w, text: r } : w; });
      return { ...saved, words, captionLanguage: lang } as T;
    }
    return null;
  }
  const saved = rememberTrack(d);
  const words = saved.words.map((w, i) => ({ ...w, text: tr.words[i] ?? w.text }));
  const anims = Array.isArray(saved.anims)
    ? (saved.anims as { name: string; props?: Record<string, unknown> }[]).map((a) => (tr.plaques?.[a.name] ? { ...a, props: { ...(a.props ?? {}), ...tr.plaques[a.name] } } : a))
    : saved.anims;
  return { ...saved, words, anims, captionLanguage: lang } as T;
}

/** A track fits the transcript and is really written in its language (a track stored under a wrong mark is not used). */
const usable = (d: TrackDoc, tr: { words: string[]; key?: string } | undefined, lang?: CapLang) =>
  !!tr && tr.words.length === d.words.length && (!tr.key || tr.key === transcriptKey(d)) && (!lang || looksLike(tr.words, lang));
export const hasTrack = (d: TrackDoc, lang: CapLang) => usable(d, d.tracks?.[lang], lang);
