import type { Word } from './types';

/**
 * Hidden learning memory: remembers how recognition misheard words and what people changed them to,
 * so the next transcription of the same brand comes out right. Pure data, no UI.
 */
export type Glossary = {
  /** misheard core (normalised) -> corrected spelling and how many times it was confirmed */
  pairs: Record<string, { to: string; n: number }>;
  /** known correct spellings (normalised key -> spelling) used for near-miss matching */
  terms: Record<string, string>;
};

export const emptyGlossary = (): Glossary => ({ pairs: {}, terms: {} });

const EDGE = /^([^\p{L}\p{N}€]*)([\s\S]*?)([^\p{L}\p{N}€]*)$/u;
const split = (t: string) => { const m = EDGE.exec(t); return { pre: m?.[1] ?? '', core: m?.[2] ?? t, post: m?.[3] ?? '' }; };
export const keyOf = (t: string) => split(t).core.toLowerCase().normalize('NFC').replace(/[^\p{L}\p{N}€]/gu, '');

export function distance(a: string, b: string): number {
  const d = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]; d[0] = i;
    for (let j = 1; j <= b.length; j++) { const tmp = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = tmp; }
  }
  return d[b.length];
}
export const similarity = (a: string, b: string) => { const m = Math.max(a.length, b.length); return m ? 1 - distance(a, b) / m : 1; };

export function recordCorrection(g: Glossary, heard: string, to: string): Glossary {
  const h = split(heard).core, t = split(to).core, k = keyOf(heard);
  if (!k || !t || h === t) return g;
  const cur = g.pairs[k];
  return {
    pairs: { ...g.pairs, [k]: cur && cur.to === t ? { to: t, n: cur.n + 1 } : { to: t, n: 1 } },
    terms: { ...g.terms, [keyOf(to)]: t },
  };
}

const NEAR = 0.8;
const MIN_FUZZY = 5;

/** Replace words that were corrected before, or that are a near miss of a known spelling. */
export function applyGlossary(words: Word[], g: Glossary): Word[] {
  const terms = Object.entries(g.terms);
  return words.map(w => {
    const { pre, core, post } = split(w.text), k = keyOf(w.text);
    if (!k) return w;
    let fix = g.pairs[k]?.to;
    if (!fix && k.length >= MIN_FUZZY) {
      let best = 0;
      for (const [tk, spelling] of terms) {
        if (tk.length < MIN_FUZZY || tk === k) continue;
        const s = similarity(k, tk);
        if (s >= NEAR && s > best) { best = s; fix = spelling; }
      }
    }
    if (!fix || fix === core) return w;
    return { ...w, text: `${pre}${fix}${post}`, raw: w.raw ?? w.text };
  });
}

const KEY = 'montage.glossary.v1';
export function loadGlossary(scope: string): Glossary {
  try { const all = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, Glossary>; return all[scope] ?? emptyGlossary(); } catch { return emptyGlossary(); }
}
export function saveGlossary(scope: string, g: Glossary): void {
  try { const all = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, Glossary>; all[scope] = g; localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* storage unavailable: learning just won't persist */ }
}
