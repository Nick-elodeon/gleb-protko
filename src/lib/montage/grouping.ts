import type { Card, GroupMode, Word } from './types';

const HARD_END = /[.!?…]+["')»”]*$/u;
const SOFT_END = /[,;:–—]+["')»”]*$/u;
const TAIL = 0.18;

export const isSentenceEnd = (word: string) => HARD_END.test(word);
export const isSoftBreak = (word: string) => SOFT_END.test(word);

function makeCard(words: Word[], from: number, to: number, nextStart?: number): Card {
  const start = words[from].start;
  let end = words[to].end + TAIL;
  if (nextStart !== undefined) end = Math.min(end, Math.max(words[to].end, nextStart));
  return { id: `c${from}`, from, to, start, end: Math.max(end, start + 0.05) };
}

/** Pure grouping of timed words into cards. The mode is a style setting; cards stay editable afterwards. */
export function groupWords(words: Word[], mode: GroupMode): Card[] {
  const ranges: Array<[number, number]> = [];
  let from = 0;
  const flush = (to: number) => { if (to >= from) { ranges.push([from, to]); from = to + 1; } };
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const count = i - from + 1;
    const chars = words.slice(from, i + 1).reduce((n, x) => n + x.text.length + 1, 0);
    const gapAfter = i + 1 < words.length ? words[i + 1].start - w.end : Infinity;
    let cut = i === words.length - 1;
    switch (mode.kind) {
      case 'word': cut = true; break;
      case 'count': cut ||= count >= mode.n || isSentenceEnd(w.text); break;
      case 'pause': cut ||= gapAfter >= mode.gap || count >= mode.maxWords || isSentenceEnd(w.text); break;
      case 'phrase': {
        const next = words[i + 1];
        const overflow = next ? chars + next.text.length + 1 > mode.maxChars || count + 1 > mode.maxWords : false;
        cut ||= isSentenceEnd(w.text) || (isSoftBreak(w.text) && count >= 2) || gapAfter >= 0.45 || overflow;
        break;
      }
      case 'sentence': {
        const next = words[i + 1];
        cut ||= isSentenceEnd(w.text) || (next ? chars + next.text.length + 1 > mode.maxChars : false);
        break;
      }
    }
    if (cut) flush(i);
  }
  return ranges.map(([a, b], idx) => makeCard(words, a, b, ranges[idx + 1] ? words[ranges[idx + 1][0]].start : undefined));
}

/** Split a card after word index `at` (inclusive for the first half). Returns the cards unchanged if invalid. */
export function splitCard(words: Word[], cards: Card[], cardId: string, at: number): Card[] {
  const i = cards.findIndex(c => c.id === cardId);
  if (i < 0) return cards;
  const c = cards[i];
  if (at < c.from || at >= c.to) return cards;
  const first = { ...c, to: at, end: Math.min(words[at].end + TAIL, words[at + 1].start) };
  // a free text edit can shift word indices: the new card's id must not repeat another card's
  let id = `c${at + 1}`;
  for (let k = 2; cards.some(x => x.id === id); k++) id = `c${at + 1}-${k}`;
  const second: Card = { ...c, id, from: at + 1, start: words[at + 1].start, offset: c.offset ? { ...c.offset } : undefined };
  return [...cards.slice(0, i), first, second, ...cards.slice(i + 1)];
}

/** Merge a card with the next one. */
export function mergeWithNext(cards: Card[], cardId: string): Card[] {
  const i = cards.findIndex(c => c.id === cardId);
  if (i < 0 || i === cards.length - 1) return cards;
  const a = cards[i], b = cards[i + 1];
  return [...cards.slice(0, i), { ...a, to: b.to, end: b.end }, ...cards.slice(i + 2)];
}

export const cardText = (words: Word[], card: Card) => words.slice(card.from, card.to + 1).map(w => w.text).join(' ');

/** Named grouping choices shared by the editor and by planner style tweaks. */
export const GROUP_PRESETS: Record<string, GroupMode> = {
  word: { kind: 'word' }, count2: { kind: 'count', n: 2 }, count3: { kind: 'count', n: 3 },
  phrase: { kind: 'phrase', maxWords: 4, maxChars: 26 }, pause: { kind: 'pause', gap: 0.35, maxWords: 6 }, sentence: { kind: 'sentence', maxChars: 44 },
};
