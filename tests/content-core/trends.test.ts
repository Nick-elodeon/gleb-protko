import { describe, expect, it } from 'vitest';
import { isBlockedTopic, matchesNiche, parseGoogleTrendsRss, parseWikipediaTop, safeTrends } from '@/lib/content-core/trends';

const rss = `<?xml version="1.0"?><rss xmlns:ht="x"><channel><title>Daily Search Trends</title>
<item><title>skandāls</title><ht:approx_traffic>500+</ht:approx_traffic><pubDate>Fri, 13 Nov 2026 00:00:00 -0800</pubDate>
 <ht:news_item><ht:news_item_title>Atklāta milzīga drošības nepilnība &quot;Swedbank&quot;</ht:news_item_title><ht:news_item_url>https://www.delfi.lv/a</ht:news_item_url><ht:news_item_source>DELFI</ht:news_item_source></ht:news_item></item>
<item><title>rail baltica</title><ht:approx_traffic>200+</ht:approx_traffic><pubDate>Fri, 13 Nov 2026 00:00:00 -0800</pubDate>
 <ht:news_item><ht:news_item_title>Rail Baltica &amp; budžets</ht:news_item_title><ht:news_item_url>javascript:alert(1)</ht:news_item_url></ht:news_item></item>
<item><title>black friday</title><ht:approx_traffic>1000+</ht:approx_traffic><pubDate>Fri, 13 Nov 2026 00:00:00 -0800</pubDate></item>
<item><title>пожар</title><ht:approx_traffic>200+</ht:approx_traffic></item>
</channel></rss>`;

it('parses the Google RSS and keeps only https headline links', () => {
  const cards = parseGoogleTrendsRss(rss);
  expect(cards.map(card => card.title)).toEqual(['skandāls', 'rail baltica', 'black friday', 'пожар']);
  expect(cards[0]).toMatchObject({ traffic: '500+', date: '2026-11-13', headline: { outlet: 'DELFI', url: 'https://www.delfi.lv/a' } });
  expect(cards[0].headline?.title).toContain('"Swedbank"');
  expect(cards[1].headline).toBeUndefined();
  expect(parseGoogleTrendsRss('not xml')).toEqual([]);
});

it('drops sensitive and unrelated topics, using the headline as well', () => {
  const safe = safeTrends(parseGoogleTrendsRss(rss)).map(card => card.title);
  expect(safe).toEqual(['rail baltica', 'black friday']);
  expect(isBlockedTopic('Studies show a bright home', 'alphabet')).toBe(false);
  expect(isBlockedTopic('Valdības krīze')).toBe(true);
  expect(isBlockedTopic('Man died in a crash')).toBe(true);
  expect(isBlockedTopic('LED lentes')).toBe(false);
});

it('drops adult topics and Wikipedia titles that look like a person', () => {
  const cards = parseWikipediaTop({ items: [{ articles: [{ article: 'Andris_Kulbergs', views: 5 }, { article: '69_(seksa_poza)', views: 5 }, { article: 'Brīvības_piemineklis', views: 5 }] }] }, 'd');
  expect(safeTrends(cards).map(card => card.title)).toEqual(['Brīvības piemineklis']);
});

it('turns Wikipedia top articles into cards without service pages', () => {
  const cards = parseWikipediaTop({ items: [{ articles: [{ article: 'Lāčplēša_diena', views: 8701 }, { article: 'Sākumlapa', views: 1227 }, { article: 'Special:Search', views: 892 }, { article: 'Ziemassvētki', views: 300 }] }] }, '2026-11-11');
  expect(cards.map(card => card.title)).toEqual(['Lāčplēša diena', 'Ziemassvētki']);
  expect(cards[0]).toMatchObject({ source: 'wikipedia', traffic: '8701', date: '2026-11-11', url: 'https://lv.wikipedia.org/wiki/L%C4%81%C4%8Dpl%C4%93%C5%A1a_diena' });
  expect(parseWikipediaTop(null, 'x')).toEqual([]);
});

it('matches niche keywords by stem and ignores diacritics', () => {
  const card = (title: string, headline?: string) => ({ id: title, source: 'google-trends' as const, title, date: '', url: 'u', headline: headline ? { title: headline, url: 'https://x' } : undefined });
  expect(matchesNiche(card('Flizes vannas istabai'), ['flīzes'])).toBe(true);
  expect(matchesNiche(card('x', 'Jaunas LED lentes veikalos'), ['LED lentes'])).toBe(true);
  expect(matchesNiche(card('Rail Baltica'), ['flīzes', 'LED lentes'])).toBe(false);
  expect(matchesNiche(card('Rail Baltica'), ['ra'])).toBe(false);
  expect(matchesNiche(card('Rail Baltica'), [])).toBe(false);
});

import { parseSuggestions } from '@/lib/content-core/trends';
describe('parseSuggestions', () => {
  it('keeps real queries, drops the word itself, duplicates, links and blocked topics', () => {
    const payload = ['flīzes', ['flīzes', 'flīzes vannas istabai', 'Flīzes Vannas istabai', 'flīzes depo.lv', 'flīzes grīdai', 'ab', 'skandāls ar flīzēm']];
    expect(parseSuggestions(payload, 'flīzes')).toEqual(['flīzes vannas istabai', 'flīzes grīdai']);
  });
  it('tolerates a malformed answer', () => { expect(parseSuggestions(null, 'x')).toEqual([]); expect(parseSuggestions(['x', 'oops'], 'x')).toEqual([]); });
});
