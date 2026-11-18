/** Keyword text helpers (M2-4): one normal form is the key of uniqueness `(business, lang, normalized)`. */
import type { KwLang } from "../db/schema/kw";

/** Lower case, punctuation → space, single spaces. Diacritics are kept: «ledus vanna» ≠ «ledus vāna». */
export function normalizeKeyword(s: string): string {
  return s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, " ").replace(/\s+/g, " ").trim();
}

const LV_CHARS = /[āčēģīķļņšūž]/i;
const CYR = /[а-яё]/i;
const LATIN = /[a-z]/i;

/** Cheap check that the text is written in the language of the cluster (not a detector for free text). */
export function looksLikeLang(text: string, lang: KwLang): boolean {
  const cyr = CYR.test(text), lat = LATIN.test(text);
  if (lang === "ru") return cyr;
  if (cyr) return false;
  if (lang === "lv") return LV_CHARS.test(text) || lat;
  return lat && !LV_CHARS.test(text);
}

/** Phrase negative conflicts with a keyword when every word of the negative is a word of the keyword (phrase: in order, adjacent). */
export function negativeBlocks(negative: string, keyword: string, match: "phrase" | "exact" | "broad" = "phrase"): boolean {
  const n = normalizeKeyword(negative), k = normalizeKeyword(keyword);
  if (!n || !k) return false;
  if (match === "exact") return n === k;
  const nw = n.split(" "), kw = k.split(" ");
  if (match === "broad") return nw.every((w) => kw.includes(w));
  for (let i = 0; i + nw.length <= kw.length; i++) if (nw.every((w, j) => kw[i + j] === w)) return true;
  return false;
}

/** Language of a short phrase for the «add as idea» button: Cyrillic → ru, Latvian letters → lv, otherwise en (the owner can change it in the idea form). */
export function guessLang(text: string): KwLang {
  if (CYR.test(text)) return "ru";
  if (LV_CHARS.test(text)) return "lv";
  return "en";
}
