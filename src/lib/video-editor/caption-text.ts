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
  return { ...doc, words, speechLanguage: lang };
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
