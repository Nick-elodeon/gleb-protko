import { buildTimeMap, type CutRange } from './time-map';
import type { Word } from './types';

export type WordSelection = { anchorId: number; focusId: number };
export type ResolvedWordSelection = { from: number; to: number; words: Word[]; ids: number[] };
export type ManualCutResult =
  | { ok: true; cut: CutRange }
  | { ok: false; reason: 'STALE_SELECTION' | 'INVALID_WORD_TIMING' | 'OVERLAPPING_WORDS' | 'CUT_OVERLAPS_EXISTING' | 'EMPTY_OUTPUT' };

/** Resolve a stable-ID anchor/focus pair to an inclusive contiguous run in transcript order. */
export function resolveWordSelection(words: readonly Word[], selection: WordSelection): ResolvedWordSelection | null {
  const positions = new Map<number, number>();
  for (let i = 0; i < words.length; i++) {
    if (positions.has(words[i].id)) return null;
    positions.set(words[i].id, i);
  }
  const anchor = positions.get(selection.anchorId), focus = positions.get(selection.focusId);
  if (anchor === undefined || focus === undefined) return null;
  const from = Math.min(anchor, focus), to = Math.max(anchor, focus);
  const selected = words.slice(from, to + 1);
  return { from, to, words: selected, ids: selected.map(word => word.id) };
}

/** Build a non-destructive, word-boundary cut; rejects invalid and overlapping time ranges. */
export function manualCutForSelection(
  words: readonly Word[],
  selection: WordSelection,
  duration: number,
  existingCuts: readonly CutRange[],
  id: string,
): ManualCutResult {
  const resolved = resolveWordSelection(words, selection);
  if (!resolved || !resolved.words.length) return { ok: false, reason: 'STALE_SELECTION' };
  let previousEnd = -Infinity;
  for (const word of resolved.words) {
    if (!Number.isFinite(word.start) || !Number.isFinite(word.end) || word.start < 0 || word.end > duration || word.end <= word.start) {
      return { ok: false, reason: 'INVALID_WORD_TIMING' };
    }
    if (word.start < previousEnd) return { ok: false, reason: 'OVERLAPPING_WORDS' };
    previousEnd = word.end;
  }
  const start = resolved.words[0].start;
  const end = resolved.words.at(-1)!.end;
  if (existingCuts.some(cut => start < cut.end && end > cut.start)) return { ok: false, reason: 'CUT_OVERLAPS_EXISTING' };
  const cut: CutRange = { id, start, end, wordIds: resolved.ids, reason: 'Выбрано вручную в расшифровке', origin: 'manual' };
  try { buildTimeMap(duration, [...existingCuts, cut]); }
  catch (error) {
    if (error instanceof Error && error.message === 'EMPTY_OUTPUT') return { ok: false, reason: 'EMPTY_OUTPUT' };
    return { ok: false, reason: 'INVALID_WORD_TIMING' };
  }
  return { ok: true, cut };
}

export function sameWordIds(a: readonly number[] | undefined, b: readonly number[]): boolean {
  return !!a && a.length === b.length && new Set(a).size === a.length && a.every(id => b.includes(id));
}

export function captionOmissionForSelection(current: readonly number[] = [], selected: readonly number[]): number[] {
  return [...new Set([...current, ...selected])];
}

export function restoreCaptionWords(current: readonly number[] = [], selected: readonly number[]): number[] {
  const remove = new Set(selected);
  return current.filter(id => !remove.has(id));
}
