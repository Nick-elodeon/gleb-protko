import { describe, expect, it } from 'vitest';
import { normalizeTelegramChannel, parseTelegramPreview, parseYoutubeViral, robotsAllowsPreview, telegramChannelsFor } from '@/lib/content-core/viral-parsers';
import { parseCount, rankViral, viralBrief, velocityOf, type ViralVideo } from '@/lib/content-core/viral-videos';

const NOW = Date.parse('2026-11-15T12:00:00Z');
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
const video = (over: Partial<ViralVideo>): ViralVideo => ({ id: 'y:a', network: 'youtube', title: 'Garden lights ideas', url: 'https://www.youtube.com/shorts/aaaaaaaa', publishedAt: hoursAgo(10), hashtags: [], velocity: 0, source: 'test', fetchedAt: hoursAgo(0), views: 10_000, likes: 500, comments: 50, ...over });
const withVelocity = (v: ViralVideo) => ({ ...v, velocity: velocityOf(v.views, v.publishedAt, NOW) });

const ytPayload = { items: [
  { id: 'abcDEF12345', snippet: { title: '5 ideas for garden lights #garden', description: 'x #lights', channelTitle: 'Gardener', publishedAt: hoursAgo(20), tags: ['Lamps'], thumbnails: { medium: { url: 'https://i.ytimg.com/vi/abcDEF12345/mqdefault.jpg' } } }, statistics: { viewCount: '40000', likeCount: '2000', commentCount: '100' }, contentDetails: { duration: 'PT45S' } },
  { id: 'longVideo123', snippet: { title: 'Long documentary', publishedAt: hoursAgo(20), thumbnails: { medium: { url: 'https://evil.example/x.jpg' } } }, statistics: { viewCount: '9000' }, contentDetails: { duration: 'PT25M' } },
  { id: 'liveVideo123', snippet: { title: 'Live now', publishedAt: hoursAgo(1), liveBroadcastContent: 'live' }, statistics: { viewCount: '9000' } },
] };

it('parses YouTube, keeps only ytimg thumbnails and can restrict to short clips', () => {
  const all = parseYoutubeViral(ytPayload, { now: NOW, region: 'LV', source: 'youtube:test' });
  expect(all.map(item => item.id)).toEqual(['y:abcDEF12345', 'y:longVideo123']);
  expect(all[0]).toMatchObject({ network: 'youtube', views: 40000, likes: 2000, region: 'LV', url: 'https://www.youtube.com/shorts/abcDEF12345', velocity: 2000, hashtags: ['garden', 'lights', 'lamps'] });
  expect(all[0].thumbnail).toContain('ytimg.com');
  expect(all[1].thumbnail).toBeUndefined();
  expect(all[1].url).toContain('watch?v=');
  expect(parseYoutubeViral(ytPayload, { now: NOW, source: 's', maxSeconds: 180 }).map(item => item.id)).toEqual(['y:abcDEF12345']);
  expect(parseYoutubeViral(null, { now: NOW, source: 's' })).toEqual([]);
});

const tgHtml = `<div class="tgme_widget_message_wrap js-widget_message_wrap"><div class="tgme_widget_message" data-post="gardenlv/12">
<a class="tgme_widget_message_video_player" href="https://t.me/gardenlv/12"><i class="tgme_widget_message_video_thumb" style="background-image:url('https://cdn4.telesco.pe/file/abc.jpg')"></i><time class="message_video_duration js-message_video_duration">0:20</time></a>
<div class="tgme_widget_message_text js-message_text" dir="auto">Kā izvēlēties dārza lampas?<br/>Vienkārši &amp; lēti #dārzs #lampas</div>
<div class="tgme_widget_message_reactions js-message_reactions"><span class="tgme_reaction"><tg-emoji emoji-id="1"></tg-emoji>1.2K</span><span class="tgme_reaction">300</span></div>
<span class="tgme_widget_message_views">12.5K</span><a class="tgme_widget_message_date" href="x"><time datetime="${hoursAgo(5)}" class="time">10:00</time></a></div></div>
<div class="tgme_widget_message_wrap js-widget_message_wrap"><div class="tgme_widget_message" data-post="gardenlv/13"><div class="tgme_widget_message_text">Only text</div><span class="tgme_widget_message_views">99K</span><time datetime="${hoursAgo(5)}"></time></div></div>`;

it('parses a Telegram web preview: only video posts, views, reactions, hashtags, CDN thumbnail', () => {
  const [post, ...rest] = parseTelegramPreview(tgHtml, 'gardenlv', { now: NOW, region: 'LV' });
  expect(rest).toEqual([]);
  expect(post).toMatchObject({ id: 't:gardenlv/12', network: 'telegram', url: 'https://t.me/gardenlv/12', views: 12500, likes: 1500, durationSec: 20, hashtags: ['dārzs', 'lampas'], author: 'gardenlv', velocity: 2500 });
  expect(post.title).toBe('Kā izvēlēties dārza lampas? Vienkārši & lēti');
  expect(post.thumbnail).toBe('https://cdn4.telesco.pe/file/abc.jpg');
});

it('helpers: counts, channel names, channel lists, robots', () => {
  expect(parseCount('4.79M')).toBe(4_790_000); expect(parseCount('12K')).toBe(12000); expect(parseCount('1 234')).toBe(1234); expect(parseCount('x')).toBeUndefined();
  expect(normalizeTelegramChannel('https://t.me/s/GardenLV?before=5')).toBe('GardenLV'); expect(normalizeTelegramChannel('@ab')).toBeNull(); expect(normalizeTelegramChannel('a b c d')).toBeNull();
  expect(telegramChannelsFor('LV:chanOne,chanTwo;EE:chanEst;*:chanAll', 'LV', ['@chanOne'])).toEqual(['chanOne', 'chanTwo', 'chanAll']);
  expect(telegramChannelsFor(undefined, 'LV')).toEqual([]);
  expect(robotsAllowsPreview(null)).toBe(true);
  expect(robotsAllowsPreview('User-agent: *\nDisallow: /s/')).toBe(false);
  expect(robotsAllowsPreview('User-agent: *\nDisallow: /admin\nUser-agent: bad\nDisallow: /')).toBe(true);
});

describe('rankViral', () => {
  it('treats videos found by the niche search as on topic, with a lower view floor', () => {
    const found = withVelocity(video({ id: 'found', title: 'Gaismas lente virtuvē', views: 40, source: 'youtube:search' }));
    const chart = withVelocity(video({ id: 'chart', title: 'Random dance', views: 40, source: 'youtube:mostPopular' }));
    const ranked = rankViral([found, chart], { now: NOW, keywords: ['LED lentes'] });
    expect(ranked.map(item => item.id)).toEqual(['found']);
    expect(ranked[0].nicheMatch).toBe(true);
    expect(rankViral([found], { now: NOW })).toEqual([]);
  });
  it('drops unsafe, stale, tiny and non-https items', () => {
    const list = [video({ id: '1' }), video({ id: '2', title: 'War scandal video' }), video({ id: '3', publishedAt: hoursAgo(24 * 40) }), video({ id: '4', views: 20 }), video({ id: '5', url: 'http://x.example/v' }), video({ id: '6', title: 'Lovely', hashtags: ['porn'] })].map(withVelocity);
    expect(rankViral(list, { now: NOW }).map(item => item.id)).toEqual(['1']);
  });
  it('scores by velocity × engagement × recency and puts niche matches first', () => {
    const fast = withVelocity(video({ id: 'fast', title: 'Random dance', views: 100_000 }));
    const niche = withVelocity(video({ id: 'niche', title: 'Dārza lampas ideja', views: 3000, likes: 90 }));
    expect(rankViral([fast, niche], { now: NOW }).map(item => item.id)).toEqual(['fast', 'niche']);
    const ranked = rankViral([fast, niche], { now: NOW, keywords: ['dārza lampas'] });
    expect(ranked.map(item => item.id)).toEqual(['niche', 'fast']);
    expect(ranked[0].nicheMatch).toBe(true);
    expect(ranked[1].score).toBeGreaterThan(ranked[0].score);
  });
  it('compares networks by their own best video so one big network does not bury the rest', () => {
    const yt = withVelocity(video({ id: 'yt', title: 'Alpha beta gamma one', views: 5_000_000 }));
    const tg = withVelocity(video({ id: 'tg', network: 'telegram', title: 'Delta epsilon zeta two', views: 5000 }));
    expect(rankViral([yt, tg], { now: NOW }).map(item => item.id).sort()).toEqual(['tg', 'yt']);
    const second = withVelocity(video({ id: 'yt2', title: 'Eta theta iota three', views: 120_000 }));
    expect(rankViral([yt, second, tg], { now: NOW }).map(item => item.id)).toEqual(['yt', 'tg', 'yt2']);
  });
  it('de-duplicates the same video across networks by normalised title and remembers where else it is', () => {
    const a = withVelocity(video({ id: 'a', title: '5 Ideas for Garden Lights! #garden', views: 50_000 }));
    const b = withVelocity(video({ id: 'b', network: 'telegram', title: '5 ideas for garden lights', views: 4000, url: 'https://t.me/x/1' }));
    const ranked = rankViral([b, a], { now: NOW });
    expect(ranked).toHaveLength(1);
    expect(ranked[0]).toMatchObject({ id: 'a', alsoOn: ['telegram'] });
  });
  it('explains why in at most two heuristic reasons', () => {
    const [first] = rankViral([withVelocity(video({ views: 80_000, durationSec: 30, title: '7 ideas?' }))], { now: NOW });
    expect(first.why.length).toBeLessThanOrEqual(2);
    expect(first.why[0].code).toBe('fast');
  });
});

it('the brief is inspiration only: own words and own photos', () => {
  for (const lang of ['ru', 'en', 'lv'] as const) {
    const brief = viralBrief({ title: 'T', url: 'https://youtu.be/x', network: 'youtube' }, lang);
    expect(brief).toContain('https://youtu.be/x');
  }
  expect(viralBrief({ title: 'T', url: 'https://u', network: 'youtube' }, 'ru')).toContain('своими словами и со своими фото');
});
