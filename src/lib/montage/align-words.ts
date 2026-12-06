import { alignScript } from './align';
import { keyOf, similarity } from './glossary';
import type { Word } from './types';

/**
 * SA's `alignScript` (text from the script, time from recognition) plus two panel guards:
 *  - a word that recognition heard in two pieces («aiz» + «kari» for «aizkari») gets the time of both pieces, not only of the piece it matched
 *    (the caption appears when the word starts, not halfway through it);
 *  - `matched`: the share of script words that found a heard word — a low share means the text and the sound are not the same speech.
 */
export function alignWords(heard: readonly Word[], script: string): { words: Word[]; matched: number } {
  const { words } = alignScript(heard as Word[], script);
  if (!words.length) return { words, matched: 0 };
  const used = new Set<number>();
  const index = words.map(w => (w.raw === undefined ? -1 : heard.findIndex((h, j) => !used.has(j) && h.start === w.start && h.end === w.end && (used.add(j), true))));
  const taken = new Set(index.filter(j => j >= 0));
  const out = words.map((w, i) => {
    const j = index[i];
    if (j < 0) return w;
    const key = keyOf(w.text), own = similarity(key, keyOf(heard[j].text));
    let { start, end } = w;
    const before = heard[j - 1], after = heard[j + 1];
    if (before && !taken.has(j - 1) && similarity(key, keyOf(before.text + heard[j].text)) > own) { start = before.start; taken.add(j - 1); }
    if (after && !taken.has(j + 1) && similarity(key, keyOf(heard[j].text + after.text)) > own) { end = after.end; taken.add(j + 1); }
    return { ...w, start, end };
  });
  const matched = index.filter(j => j >= 0).length / words.length;
  return { words: out.map((w, i) => ({ ...w, id: i })), matched };
}
