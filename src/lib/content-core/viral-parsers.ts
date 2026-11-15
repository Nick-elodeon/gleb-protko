/** Pure parsers for the viral-video adapters (fixtures in tests, no network). Only metadata and links are kept, never media. */
import { extractHashtags, parseCount, velocityOf, type ViralVideo } from './viral-videos';

const clean = (value: string) => value.replace(/\s+/gu, ' ').trim();
const shorten = (value: string, limit: number) => value.length <= limit ? value : `${value.slice(0, limit - 1).replace(/\s+\S*$/u, '')}…`;
const decode = (value: string) => value.replace(/&quot;/gu, '"').replace(/&#0?39;|&apos;/gu, "'").replace(/&lt;/gu, '<').replace(/&gt;/gu, '>').replace(/&nbsp;/gu, ' ').replace(/&amp;/gu, '&');
const isoSeconds = (iso?: string) => { const m = iso?.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/u); return m ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : undefined; };

type YtItem = {
  id?: string | { videoId?: string };
  snippet?: { title?: string; description?: string; channelTitle?: string; publishedAt?: string; liveBroadcastContent?: string; tags?: string[]; thumbnails?: Record<string, { url?: string }> };
  statistics?: { viewCount?: string; likeCount?: string; commentCount?: string };
  contentDetails?: { duration?: string };
};
const num = (value: string | undefined) => { const n = Number(value); return value !== undefined && Number.isFinite(n) ? n : undefined; };

/** YouTube videos.list payload → normalised videos. `maxSeconds` keeps Shorts-length clips only. */
export function parseYoutubeViral(payload: unknown, o: { now: number; region?: string; source: string; maxSeconds?: number }): ViralVideo[] {
  const items = (payload as { items?: YtItem[] })?.items ?? [];
  return items.flatMap(item => {
    const id = typeof item.id === 'string' ? item.id : item.id?.videoId, snippet = item.snippet;
    const title = snippet?.title ? clean(decode(snippet.title)) : '', views = num(item.statistics?.viewCount);
    if (!id || !/^[\w-]{6,20}$/u.test(id) || !title || !snippet?.publishedAt || snippet.liveBroadcastContent === 'live' || snippet.liveBroadcastContent === 'upcoming') return [];
    const seconds = isoSeconds(item.contentDetails?.duration);
    if (o.maxSeconds !== undefined && (seconds === undefined || seconds > o.maxSeconds)) return [];
    const thumb = snippet.thumbnails?.medium?.url ?? snippet.thumbnails?.high?.url ?? snippet.thumbnails?.default?.url;
    return [{
      id: `y:${id}`, network: 'youtube' as const, title: shorten(title, 140),
      url: seconds !== undefined && seconds <= 180 ? `https://www.youtube.com/shorts/${id}` : `https://www.youtube.com/watch?v=${id}`,
      thumbnail: thumb && /^https:\/\/i\d?\.ytimg\.com\//u.test(thumb) ? thumb : undefined,
      views, likes: num(item.statistics?.likeCount), comments: num(item.statistics?.commentCount),
      publishedAt: new Date(snippet.publishedAt).toISOString(), region: o.region,
      hashtags: extractHashtags(`${title} ${(snippet.description ?? '').slice(0, 400)}`, (snippet.tags ?? []).slice(0, 3)),
      velocity: velocityOf(views, snippet.publishedAt, o.now), source: o.source, fetchedAt: new Date(o.now).toISOString(),
      author: snippet.channelTitle, durationSec: seconds,
    }];
  });
}

export const TELEGRAM_CHANNEL = /^[A-Za-z][A-Za-z0-9_]{3,31}$/u;
/** Accepts "name", "@name" or a t.me link; returns the bare public channel name or null. */
export function normalizeTelegramChannel(value: string): string | null {
  const name = value.trim().replace(/^https?:\/\/t\.me\/(s\/)?/iu, '').replace(/^@/u, '').replace(/[/?#].*$/u, '');
  return TELEGRAM_CHANNEL.test(name) ? name : null;
}
const CDN = /^https:\/\/[\w.-]+\.(?:telesco\.pe|cdn-telegram\.org)\//u;

/** t.me/s/<channel> public web preview → the channel's video posts with views and reactions (reactions are stored as `likes`). */
export function parseTelegramPreview(html: string, channel: string, o: { now: number; region?: string }): ViralVideo[] {
  return html.split('<div class="tgme_widget_message_wrap').slice(1).flatMap(block => {
    if (!/tgme_widget_message_(?:round)?video_player/u.test(block)) return [];
    const post = block.match(/data-post="([A-Za-z0-9_]+)\/(\d+)"/u);
    const datetime = block.match(/<time[^>]*datetime="([^"]+)"/u)?.[1];
    if (!post || !datetime || Number.isNaN(Date.parse(datetime))) return [];
    const views = parseCount(block.match(/tgme_widget_message_views">([^<]+)</u)?.[1]);
    const reactionBlock = block.match(/tgme_widget_message_reactions[^>]*>([\s\S]*?)<\/div>/u)?.[1] ?? '';
    const reactions = [...reactionBlock.matchAll(/<span class="tgme_reaction[^"]*">([\s\S]*?)<\/span>/gu)].reduce((sum, m) => sum + (parseCount(m[1].replace(/<[^>]*>/gu, '').trim()) ?? 0), 0);
    const rawText = block.match(/tgme_widget_message_text[^>]*>([\s\S]*?)<\/div>/u)?.[1] ?? '';
    const text = clean(decode(rawText.replace(/<br\s*\/?>/gu, ' ').replace(/<[^>]*>/gu, ' ')));
    const thumb = block.match(/tgme_widget_message_(?:round)?video_thumb"[^>]*background-image:url\('([^']+)'\)/u)?.[1];
    const duration = block.match(/message_video_duration[^>]*>(?:(\d+):)?(\d+):(\d+)</u);
    const hashtags = extractHashtags(text);
    return [{
      id: `t:${post[1]}/${post[2]}`, network: 'telegram' as const, title: shorten(text.replace(/#[\p{L}\p{N}_]+/gu, '').trim() || text || `t.me/${channel}`, 140),
      url: `https://t.me/${post[1]}/${post[2]}`, thumbnail: thumb && CDN.test(thumb) ? thumb : undefined,
      views, likes: reactions || undefined, publishedAt: new Date(datetime).toISOString(), region: o.region, hashtags,
      velocity: velocityOf(views, datetime, o.now), source: 'telegram:t.me/s', fetchedAt: new Date(o.now).toISOString(),
      author: channel, durationSec: duration ? Number(duration[1] ?? 0) * 3600 + Number(duration[2]) * 60 + Number(duration[3]) : undefined,
    }];
  });
}

/** True when robots.txt forbids /s/ (or everything) for all robots. A missing robots.txt (404) means allowed. */
export function robotsAllowsPreview(robots: string | null): boolean {
  if (!robots) return true;
  let applies = false, allowed = true;
  for (const raw of robots.split(/\r?\n/u)) {
    const line = raw.replace(/#.*/u, '').trim(), [key, ...rest] = line.split(':'), value = rest.join(':').trim();
    if (/^user-agent$/iu.test(key)) applies = value === '*';
    else if (applies && /^disallow$/iu.test(key) && (value === '/' || value === '/s' || value.startsWith('/s/'))) allowed = false;
  }
  return allowed;
}

/** VIRAL_TELEGRAM_CHANNELS="LV:channelA,channelB;EE:channelC;*:channelD" → channels for this country (plus "*" for all). */
export function telegramChannelsFor(env: string | undefined, geo: string, brandChannels: string[] = [], limit = 8): string[] {
  const fromEnv = (env ?? '').split(';').flatMap(group => {
    const [scope, list = ''] = group.split(':');
    return scope.trim() === '*' || scope.trim().toUpperCase() === geo.toUpperCase() ? list.split(',') : [];
  });
  return [...new Set([...brandChannels, ...fromEnv].map(item => normalizeTelegramChannel(item)).filter((item): item is string => Boolean(item)))].slice(0, limit);
}
