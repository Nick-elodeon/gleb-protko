import type { Word } from './types';
import type { CutRange } from './time-map';

export type SpeechLanguage = 'lv' | 'ru' | 'en';
export type FillerSuggestion = { wordId: number; text: string; start: number; end: number; reason: string };

// Deliberately narrow: only standalone vocalized hesitations. Discourse words
// such as “ну”, “like”, and Latvian “nu” are omitted because they can carry meaning.
const FILLERS: Record<SpeechLanguage, ReadonlySet<string>> = {
  lv: new Set(['ē', 'ēē', 'eee', 'em', 'emm', 'mmm']),
  ru: new Set(['э', 'ээ', 'э-э', 'эм', 'эмм', 'м-м', 'мм']),
  en: new Set(['uh', 'uhh', 'um', 'umm', 'erm', 'er']),
};

function token(text: string): string {
  return text.normalize('NFKC').toLocaleLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

/**
 * Return only exact, locale-specific vocalized hesitation tokens. This is a
 * deterministic local heuristic, not semantic analysis or an automatic cut.
 */
export function suggestFillers(
  words: readonly Word[],
  language: SpeechLanguage | undefined,
  options: { excludedWordIds?: ReadonlySet<number>; existingCuts?: readonly CutRange[] } = {},
): FillerSuggestion[] {
  if (!language) return [];
  const excluded = options.excludedWordIds ?? new Set<number>();
  const ids = new Set<number>();
  const result: FillerSuggestion[] = [];
  for (const word of words) {
    if (ids.has(word.id) || !Number.isFinite(word.start) || !Number.isFinite(word.end) || word.start < 0 || word.end <= word.start) return [];
    ids.add(word.id);
    if (excluded.has(word.id) || !FILLERS[language].has(token(word.text))) continue;
    if (options.existingCuts?.some(cut => word.start < cut.end && word.end > cut.start)) continue;
    result.push({
      wordId: word.id,
      text: word.text,
      start: word.start,
      end: word.end,
      reason: `Похоже на отдельную речевую заминку («${word.text}»). Прослушайте: распознавание могло ошибиться.`,
    });
  }
  return result;
}
