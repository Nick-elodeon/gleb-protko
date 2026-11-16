import type { Word } from './types';

export type RepeatSuggestion = {
  /** The later occurrence is proposed; the first occurrence is retained. */
  wordId: number;
  text: string;
  start: number;
  end: number;
  reason: string;
};

function normaliseToken(text: string): string {
  return text.normalize('NFKC').toLocaleLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

/**
 * Find only immediate, short-gap repeated transcript tokens. These are review
 * candidates, not automatic edits: intentional emphasis and ASR errors remain
 * possible, so callers must require explicit user action before cutting.
 */
export function suggestAdjacentRepeats(words: readonly Word[], options: { maxGap?: number; excludedWordIds?: ReadonlySet<number> } = {}): RepeatSuggestion[] {
  const maxGap = options.maxGap ?? 0.8;
  const excluded = options.excludedWordIds ?? new Set<number>();
  const ids = new Set<number>();
  const suggestions: RepeatSuggestion[] = [];

  for (let i = 0; i < words.length; i++) {
    const current = words[i];
    if (ids.has(current.id) || !Number.isFinite(current.start) || !Number.isFinite(current.end) || current.start < 0 || current.end <= current.start) return [];
    ids.add(current.id);
    if (i === 0) continue;
    const previous = words[i - 1];
    const gap = current.start - previous.end;
    const token = normaliseToken(current.text);
    if (excluded.has(previous.id) || excluded.has(current.id)) continue;
    if (token.length < 2 || token !== normaliseToken(previous.text) || gap < 0 || gap > maxGap) continue;
    suggestions.push({ wordId: current.id, text: current.text, start: current.start, end: current.end, reason: `Слово «${current.text}» сразу повторяет предыдущее; проверьте, не было ли это намеренным.` });
  }
  return suggestions;
}
