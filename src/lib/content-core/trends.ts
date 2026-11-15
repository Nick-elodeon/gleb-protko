/** Trend cards for the Create tab (P2.8 T4). Pure parsing and filtering; no network here. */
export type TrendSource = 'google-trends' | 'wikipedia' | 'youtube' | 'instagram' | 'tiktok';
export type TrendCard = {
  id: string; source: TrendSource; title: string; traffic?: string;
  headline?: { title: string; url: string; outlet?: string }; date: string; url: string;
  /** Who posted it (YouTube channel, competitor's Instagram username). */
  author?: string;
  /** How far above the author's usual result, e.g. 3.2 = 3.2× their median. */
  lift?: number;
  /** Format hint for the idea: carousel, reels/video, sound, hashtag. */
  format?: 'carousel' | 'video' | 'image' | 'sound' | 'hashtag' | 'topic';
  /** A person's own note (manual trends). */
  note?: string;
};

const decode = (value: string) => value.replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();
const tag = (block: string, name: string) => decode(block.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1] ?? '');

/** Google "Trending now" RSS for one country. Unofficial format: unparseable input yields an empty list. */
export function parseGoogleTrendsRss(xml: string, geo = 'LV'): TrendCard[] {
  const items = xml.match(/<item>[\s\S]*?<\/item>/g) ?? [];
  return items.flatMap(block => {
    const title = tag(block, 'title');
    if (!title) return [];
    const news = block.match(/<ht:news_item>[\s\S]*?<\/ht:news_item>/)?.[0];
    const headlineUrl = news ? tag(news, 'ht:news_item_url') : '';
    const published = new Date(tag(block, 'pubDate'));
    return [{
      id: `g:${title.toLowerCase()}`, source: 'google-trends' as const, title,
      traffic: tag(block, 'ht:approx_traffic') || undefined,
      headline: news && /^https:\/\//.test(headlineUrl) ? { title: tag(news, 'ht:news_item_title'), url: headlineUrl, outlet: tag(news, 'ht:news_item_source') || undefined } : undefined,
      date: Number.isNaN(published.getTime()) ? '' : published.toISOString().slice(0, 10),
      url: `https://trends.google.com/trending?geo=${geo}`,
    }];
  });
}

/** Wikimedia daily top articles; service pages and the front page are dropped. */
export function parseWikipediaTop(json: unknown, day: string, language = 'lv'): TrendCard[] {
  const articles = (json as { items?: Array<{ articles?: Array<{ article?: string; views?: number }> }> })?.items?.[0]?.articles ?? [];
  return articles.flatMap(entry => {
    const name = entry.article ?? '';
    if (!name || /^(Special|Speciāls|Wikipedia|Wikipēdija|Palīdzība|Help|Category|Kategorija|File|Fails|Talk|Diskusija|Portal|Portāls|Template|Veidne):/i.test(name) || /^(Sākumlapa|Main_Page|Заглавная_страница|Hauptseite|Pagrindinis_puslapis|Esileht|Wikipedia:Etusivu|Strona_główna|Huvudsida|Accueil_principal|Portada|Pagina_principale)$/.test(name) || (language !== 'lv' && /^[\p{L}]+:\S/u.test(name))) return [];
    const title = decodeURIComponent(name).replace(/_/g, ' ');
    return [{ id: `w:${name}`, source: 'wikipedia' as const, title, traffic: typeof entry.views === 'number' ? `${entry.views}` : undefined, date: day, url: `https://${language}.wikipedia.org/wiki/${encodeURIComponent(name)}` }];
  });
}

// Topics that never make a fitting reason for a brand post: politics, crime, accidents, deaths, war, health scares,
// data leaks, adult content. Matched as word starts in Latvian, Russian and English, on the topic and its headline.
const BLOCKED = [
  'saeim', 'valdīb', 'vēlēšan', 'partij', 'ministr', 'prezident', 'politi', 'korupc', 'skandāl', 'tiesa', 'tiesas', 'apcietin', 'arest', 'policij', 'krimin', 'slepkav', 'noziegum', 'uzbrukum', 'ugunsgrēk', 'avārij', 'nogalin', 'bojā', 'mirst', 'miris', 'nāve', 'bēres', 'traģēdij', 'sprādz', 'karš', 'kara ', 'ukrain', 'krievij', 'sankcij', 'terror', 'datu noplūd', 'datubāz', 'krāpni', 'viruss', 'slimnīc', 'epidēmij',
  'пожар', 'убий', 'погиб', 'авари', 'суд ', 'арест', 'полици', 'политик', 'выбор', 'войн', 'украин', 'санкци', 'теракт', 'взрыв', 'умер', 'смерт', 'мошенни', 'утечк',
  'election', 'politic', 'scandal', 'arrest', 'police', 'murder', 'killed', 'crash', 'fire ', 'war ', 'ukraine', 'russia', 'sanction', 'terror', 'explosion', 'dies', 'dead', 'death', 'leak', 'fraud', 'porn', 'xxx', 'casino', 'bet ', 'sex', 'seks', 'erot', 'nude', 'эрот', 'секс',
];
// A word starts a match only at a word boundary ("studies" must not match "dies"); a trailing space means the whole word.
const BLOCKED_PATTERNS = BLOCKED.map(word => new RegExp(`(?<![\\p{L}])${word.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${word.endsWith(' ') ? '(?![\\p{L}])' : ''}`, 'iu'));
export function isBlockedTopic(...texts: Array<string | undefined>) {
  const haystack = texts.filter(Boolean).join(' \n ');
  return BLOCKED_PATTERNS.some(pattern => pattern.test(haystack));
}
// Two capitalised words ("Andris Kulbergs") is almost always a person: not a safe peg for a brand post.
const LOOKS_LIKE_PERSON = /^\p{Lu}\p{Ll}+ \p{Lu}\p{Ll}+$/u;
export function safeTrends(cards: TrendCard[]) {
  return cards.filter(card => !isBlockedTopic(card.title, card.headline?.title) && !(card.source === 'wikipedia' && LOOKS_LIKE_PERSON.test(card.title)));
}

const plain = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
/** A keyword matches when its stem (without a one-letter ending, so "flīzes" finds "flīzēm") appears in the topic or its headline, ignoring diacritics. */
export function matchesNiche(card: TrendCard, keywords: string[]) {
  const haystack = plain(`${card.title} ${card.headline?.title ?? ''}`);
  return keywords.some(word => { const w = plain(word.trim()); if (w.length < 3) return false; const stem = w.length > 5 ? w.slice(0, -1) : w; return haystack.includes(stem); });
}

/** Search-box suggestions for a niche word: what people actually type. Pure parser, safe to reuse for any provider returning `[query, [suggestions…]]`. */
export function parseSuggestions(payload: unknown, word: string, limit = 8): string[] {
  const list = Array.isArray(payload) && Array.isArray(payload[1]) ? payload[1] : [];
  const base = word.trim().toLowerCase();
  const seen = new Set<string>(), result: string[] = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const text = item.replace(/\s+/gu, ' ').trim();
    const key = text.toLowerCase();
    if (text.length < 4 || text.length > 70 || key === base || seen.has(key) || isBlockedTopic(text) || /https?:|www\.|\.(lv|com|ru|eu)\b/iu.test(text)) continue;
    seen.add(key); result.push(text);
    if (result.length >= limit) break;
  }
  return result;
}
