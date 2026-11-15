/**
 * Viral-videos layer: videos that took off on any network, normalised to one shape, brand-safe filtered, de-duplicated and ranked.
 * Pure code, no network (adapters live in src/server/trends/viral). Inspiration only: we keep metadata and a link, never the video.
 */
import { isBlockedTopic, matchesNiche, type TrendCard } from './trends';

export type ViralNetwork = 'youtube' | 'telegram' | 'tiktok' | 'reddit' | 'pinterest' | 'x';

export type ViralVideo = {
  id: string; network: ViralNetwork; title: string; url: string; thumbnail?: string;
  views?: number; likes?: number; comments?: number;
  publishedAt: string; region?: string; hashtags: string[];
  /** Views per hour since publishing. */
  velocity: number;
  /** Which adapter produced it, e.g. "youtube:mostPopular", "telegram:t.me/s". */
  source: string; fetchedAt: string;
  author?: string; durationSec?: number;
};

export type WhyCode = 'fast' | 'engaged' | 'short' | 'fresh' | 'number' | 'question' | 'niche' | 'tags' | 'popular';
export type RankedViralVideo = ViralVideo & { score: number; engagement: number; nicheMatch: boolean; why: Array<{ code: WhyCode; n?: number }>; alsoOn: ViralNetwork[] };

const HOUR = 3_600_000, DAY = 86_400_000;
export const velocityOf = (views: number | undefined, publishedAt: string, now: number) => {
  const published = Date.parse(publishedAt);
  if (!Number.isFinite(views) || !views || Number.isNaN(published)) return 0;
  return Math.round((views / Math.max(1, (now - published) / HOUR)) * 10) / 10;
};

/** "4.79M", "12.5K", "1 234" → number. */
export function parseCount(value: string | undefined): number | undefined {
  const match = value?.trim().replace(/\s|,(?=\d{3}\b)/gu, '').match(/^(\d+(?:[.,]\d+)?)([KkMm])?$/u);
  if (!match) return undefined;
  const base = Number(match[1].replace(',', '.'));
  return Math.round(base * (match[2] ? (match[2].toLowerCase() === 'k' ? 1e3 : 1e6) : 1));
}

export const normalizeTag = (value: string) => value.replace(/^#/u, '').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}_]/gu, '');
export function extractHashtags(text: string, extra: string[] = [], limit = 6): string[] {
  const found = [...(text.match(/#[\p{L}\p{N}_]{2,40}/gu) ?? []), ...extra].map(normalizeTag).filter(tag => tag.length >= 2);
  return [...new Set(found)].slice(0, limit);
}

const plain = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
/** Same video posted twice (or re-uploaded on another network) shares this key. */
export const dedupeKey = (title: string) => plain(title).replace(/#[\p{L}\p{N}_]+/gu, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const tokens = (key: string) => new Set(key.split(' ').filter(word => word.length > 2));
function similar(a: string, b: string) {
  if (a === b) return true;
  const ta = tokens(a), tb = tokens(b);
  if (ta.size < 3 || tb.size < 3) return false;
  let shared = 0; for (const word of ta) if (tb.has(word)) shared++;
  return shared / (ta.size + tb.size - shared) >= 0.75;
}

const UNKNOWN_ENGAGEMENT = 0.02;
/** Adapters whose results come from a search by the brand's niche words. */
const NICHE_SOURCES = new Set(['youtube:search']);
const NICHE_MIN_VIEWS = 20;
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
export const isBrandSafe = (video: Pick<ViralVideo, 'title' | 'hashtags' | 'author'>) => !isBlockedTopic(video.title, video.hashtags.join(' '), video.author);

function why(video: ViralVideo, engagement: number, known: boolean, nicheMatch: boolean, ageMs: number): RankedViralVideo['why'] {
  const reasons: RankedViralVideo['why'] = [];
  if (video.velocity >= 500) reasons.push({ code: 'fast', n: Math.round(video.velocity) });
  if (known && engagement >= 0.04) reasons.push({ code: 'engaged', n: Math.round(engagement * 100) });
  if (video.durationSec !== undefined && video.durationSec <= 60) reasons.push({ code: 'short', n: video.durationSec });
  if (ageMs <= 2 * DAY) reasons.push({ code: 'fresh' });
  if (/^\s*\d{1,2}\b|\b\d{1,2}\s+(?:ways|tips|ideas|things|veidi|padomi|idejas|способ|совет|идей|лайфхак)/iu.test(video.title)) reasons.push({ code: 'number' });
  if (video.title.includes('?')) reasons.push({ code: 'question' });
  if (nicheMatch) reasons.push({ code: 'niche' });
  if (video.hashtags.length) reasons.push({ code: 'tags', n: video.hashtags.length });
  return reasons.length ? reasons.slice(0, 2) : [{ code: 'popular' }];
}

export type RankOptions = { keywords?: string[]; now?: number; limit?: number; maxAgeDays?: number; minViews?: number };
/**
 * Brand-safe filter → niche match → score = velocity × engagement rate × recency → de-dup across networks.
 * Scores are only comparable inside one network (a Telegram channel and the YouTube charts differ by orders of magnitude),
 * so the list is ordered by niche match, then by score relative to the best video of the same network.
 */
export function rankViral(videos: ViralVideo[], options: RankOptions = {}): RankedViralVideo[] {
  const { keywords = [], now = Date.now(), limit = 12, maxAgeDays = 30, minViews = 100 } = options;
  const scored = videos.flatMap(video => {
    const published = Date.parse(video.publishedAt);
    if (Number.isNaN(published) || now - published > maxAgeDays * DAY || published > now + HOUR) return [];
    // Found by the brand's own niche search: it is on topic even when the title does not repeat the keyword, and a niche video
    // in a small country is worth showing with fewer views than the national charts.
    const fromNicheSearch = keywords.length > 0 && NICHE_SOURCES.has(video.source);
    if (!video.url.startsWith('https://') || !video.title.trim() || (video.views ?? 0) < (fromNicheSearch ? Math.min(minViews, NICHE_MIN_VIEWS) : minViews) || !isBrandSafe(video)) return [];
    const known = video.views !== undefined && video.views > 0 && (video.likes !== undefined || video.comments !== undefined);
    const engagement = known ? clamp(((video.likes ?? 0) + (video.comments ?? 0)) / (video.views as number), 0.002, 0.3) : UNKNOWN_ENGAGEMENT;
    const ageMs = Math.max(0, now - published), recency = 1 / (1 + ageMs / (3 * DAY));
    const card = { id: video.id, source: 'youtube', title: `${video.title} ${video.hashtags.join(' ')}`, date: '', url: video.url } as TrendCard;
    const nicheMatch = fromNicheSearch || (keywords.length > 0 && matchesNiche(card, keywords));
    return [{ ...video, score: Math.round(video.velocity * engagement * recency * 100) / 100, engagement, nicheMatch, why: why(video, engagement, known, nicheMatch, ageMs), alsoOn: [] as ViralNetwork[], key: dedupeKey(video.title) }];
  });
  // De-dup: the copy with the most views wins (scores of different networks are not comparable), the other networks are remembered.
  scored.sort((a, b) => (b.views ?? 0) - (a.views ?? 0));
  const kept: typeof scored = [];
  for (const item of scored) {
    const twin = kept.find(other => similar(other.key, item.key) || (item.hashtags.length >= 2 && other.network !== item.network && item.hashtags.filter(tag => other.hashtags.includes(tag)).length >= 2 && other.author === item.author));
    if (twin) { if (twin.network !== item.network && !twin.alsoOn.includes(item.network)) twin.alsoOn.push(item.network); continue; }
    kept.push(item);
  }
  const best = new Map<ViralNetwork, number>();
  for (const item of kept) best.set(item.network, Math.max(best.get(item.network) ?? 0, item.score));
  const relative = (item: (typeof kept)[number]) => item.score / (best.get(item.network) || 1);
  return kept.sort((a, b) => Number(b.nicheMatch) - Number(a.nicheMatch) || relative(b) - relative(a)).slice(0, limit)
    .map(({ key: _key, ...rest }) => rest);
}

/** Why a source returns nothing. Shown to the owner as is, so a missing key is never mistaken for "no trends". */
export type ViralReason = 'no-key' | 'no-channels' | 'quota' | 'error' | 'terms' | 'paid' | 'approval' | 'robots';
export type ViralSourceStatus = { network: ViralNetwork; state: 'on' | 'off' | 'error'; reason?: ViralReason; items: number };
export type ViralPayload = { videos: RankedViralVideo[]; sources: ViralSourceStatus[]; geo: string };

export const NETWORK_LABEL: Record<ViralNetwork, string> = { youtube: 'YouTube', telegram: 'Telegram', tiktok: 'TikTok', reddit: 'Reddit', pinterest: 'Pinterest', x: 'X' };

/** The brief handed to the carousel studio. Idea and mechanics only: own words, own photos. */
export function viralBrief(video: Pick<ViralVideo, 'title' | 'url' | 'network'>, language: 'ru' | 'en' | 'lv', stats?: string): string {
  const network = NETWORK_LABEL[video.network], title = video.title.replace(/\s+/gu, ' ').trim().slice(0, 140);
  const extra = stats ? ` ${stats}` : '';
  if (language === 'ru') return `Сделай карусель по мотивам ролика «${title}» (${network}, ${video.url}).${extra} Бери только идею и механику: пиши своими словами и со своими фото, ничего не копируй у автора: ни текст, ни кадры, ни музыку.`;
  if (language === 'lv') return `Izveido karuseli pēc motīviem no video “${title}” (${network}, ${video.url}).${extra} Ņem tikai ideju un mehāniku: raksti ar saviem vārdiem un ar saviem foto, neko nekopē no autora: ne tekstu, ne kadrus, ne mūziku.`;
  return `Make a carousel inspired by the video “${title}” (${network}, ${video.url}).${extra} Take only the idea and the mechanic: use your own words and your own photos, copy nothing from the author: no text, no frames, no music.`;
}
