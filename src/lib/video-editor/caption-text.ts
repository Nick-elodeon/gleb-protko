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

