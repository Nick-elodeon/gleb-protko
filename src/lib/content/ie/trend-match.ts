/**
 * IE2: deterministic matching of an idea to the trend cards given to the plan (docs/design/IDEA-ENGINE.md §D.2 T_data).
 * The model is asked to cite cards, but it often forgets; this finds the cards whose words the idea really shares, so the
 * Trend score has a data basis either way. A match needs two shared word stems (or a card of one or two words fully contained),
 * so one generic word never makes a «trend». Cards of another business never match (general cards of the country may). Pure, no I/O.
 */
/** `brand` null = a general card of the country (Google Trends, Wikipedia): it may match an idea of any business. */
export type MatchCard = { id: string; brand: string | null; title: string; note?: string; strength: number };
export type IdeaWords = { brand: string; title: string; hook: string; category?: string | null; topicClass?: string | null; extra?: readonly string[] };
export const MAX_TREND_REFS = 3;

const STOP = new Set([
  'this', 'that', 'with', 'from', 'your', 'what', 'when', 'have', 'will', 'about', 'there', 'their', 'idea', 'post', 'tips', 'best', 'more', 'than',
  'как', 'что', 'это', 'для', 'или', 'при', 'если', 'есть', 'ваш', 'ваши', 'который', 'такой', 'тоже', 'только', 'самый', 'чтобы',
  'kas', 'tas', 'kā', 'ar', 'par', 'vai', 'jūs', 'jūsu', 'ir', 'uz', 'no', 'bet', 'kad', 'tik', 'visu',
]);

const normalize = (text: string) => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
/** Word stems: the first four letters, which drops most ru/lv/en endings («кухни» ~ «кухне», «освещение» ~ «освещения»). */
export function stems(text: string): Set<string> {
  const result = new Set<string>();
  for (const word of normalize(text).split(/[^\p{L}\p{N}]+/u)) {
    if (word.length < 4 || STOP.has(word) || /^\d+$/.test(word)) continue;
    result.add(word.length > 4 ? word.slice(0, 4) : word);
  }
  return result;
}

export type TrendMatch = { id: string; shared: number };

/** Cards that share words with the idea, best first (more shared words, then stronger card). At most `max`. */
export function matchTrendCards(idea: IdeaWords, cards: readonly MatchCard[], max = MAX_TREND_REFS): TrendMatch[] {
  const own = stems([idea.title, idea.hook, idea.category ?? '', (idea.topicClass ?? '').replace(/_/g, ' '), ...(idea.extra ?? [])].join(' '));
  if (!own.size) return [];
  const found: (TrendMatch & { strength: number })[] = [];
  for (const card of cards) {
    if (card.brand !== null && card.brand !== idea.brand) continue;
    const cardStems = stems(`${card.title} ${card.note ?? ''}`);
    const titleStems = stems(card.title);
    if (!cardStems.size) continue;
    let shared = 0;
    for (const stem of cardStems) if (own.has(stem)) shared++;
    const titleOnly = titleStems.size > 0 && titleStems.size <= 2 && [...titleStems].every(stem => own.has(stem));
    if (shared >= 2 || titleOnly) found.push({ id: card.id, shared: Math.max(shared, titleOnly ? titleStems.size : 0), strength: card.strength });
  }
  return found.sort((a, b) => b.shared - a.shared || b.strength - a.strength || a.id.localeCompare(b.id)).slice(0, Math.max(0, max)).map(({ id, shared }) => ({ id, shared }));
}

/** The model's own citations first, then deterministic matches, without repeats, at most `max` ids. */
export function mergeTrendRefs(modelRefs: readonly string[], matches: readonly TrendMatch[], max = MAX_TREND_REFS): string[] {
  return [...new Set([...modelRefs, ...matches.map(match => match.id)])].slice(0, max);
}
