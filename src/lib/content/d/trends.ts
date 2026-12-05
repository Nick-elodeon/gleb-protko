/**
 * Trends without AI (SOCIAL-ASSIST-PORT F18–F21, rows 60–68): Google Trends RSS and Wikipedia top (general), the brand's niche
 * (matching topics + search suggestions of its keywords), the season (LV/EU occasions + the owner's own dates), the owner's
 * manual trends of the week, viral videos from a manual list of links and Telegram channels. Every source goes through
 * `safeFetch`; a source that fails or has no key shows an honest reason, never invented data. A card without source link and
 * date is never shown. Pure parsing and ranking live in `content-core`.
 */
import { and, eq, lt, ne, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import type { Session } from "@/lib/auth";
import { NotFound, UserError } from "@/lib/crm/errors";
import { safeFetch, SafeFetchError } from "@/lib/safe-fetch";
import { getSetting, setSetting } from "@/lib/settings";
import { parseGoogleTrendsRss, parseWikipediaTop, parseSuggestions, safeTrends, matchesNiche, type TrendCard } from "@/lib/content-core/trends";
import { parseYoutubeViral, parseTelegramPreview, normalizeTelegramChannel, robotsAllowsPreview } from "@/lib/content-core/viral-parsers";
import { rankViral, isBrandSafe, extractHashtags, type ViralNetwork, type ViralVideo } from "@/lib/content-core/viral-videos";
import { ymd } from "@/lib/time";
import { fetchYoutubeNiche, fetchYoutubePopular, nicheTag, youtubeQueriesOf } from "./trends-youtube";
import { assertContent, assertScope } from "./access";
import { mondayOf } from "./pure";

type Fetcher = typeof safeFetch;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = 86_400_000;

export const TREND_GEOS: Record<string, { label: string; wiki: string; hl: string }> = {
  LV: { label: "Латвия", wiki: "lv", hl: "lv-lv" }, LT: { label: "Литва", wiki: "lt", hl: "lt-lt" }, EE: { label: "Эстония", wiki: "et", hl: "ee-et" },
  FI: { label: "Финляндия", wiki: "fi", hl: "fi-fi" }, PL: { label: "Польша", wiki: "pl", hl: "pl-pl" }, DE: { label: "Германия", wiki: "de", hl: "de-de" },
  GB: { label: "Великобритания", wiki: "en", hl: "uk-en" }, US: { label: "США", wiki: "en", hl: "us-en" },
  // markets added from Social Assist (nov 2026): search suggestions and Wikipedia follow the brand's country
  SE: { label: "Швеция", wiki: "sv", hl: "se-sv" }, FR: { label: "Франция", wiki: "fr", hl: "fr-fr" }, ES: { label: "Испания", wiki: "es", hl: "es-es" },
  IT: { label: "Италия", wiki: "it", hl: "it-it" }, NL: { label: "Нидерланды", wiki: "nl", hl: "nl-nl" }, IE: { label: "Ирландия", wiki: "en", hl: "ie-en" },
  CA: { label: "Канада", wiki: "en", hl: "ca-en" }, AU: { label: "Австралия", wiki: "en", hl: "au-en" }, AE: { label: "ОАЭ", wiki: "en", hl: "wt-wt" }, KZ: { label: "Казахстан", wiki: "ru", hl: "wt-wt" },
};
export const isGeo = (v: unknown): v is string => typeof v === "string" && v in TREND_GEOS;

export const SOURCE_LABEL: Record<string, string> = {
  google_trends: "Google Trends", wikipedia: "Википедия", suggest: "Подсказки поиска", youtube: "YouTube", telegram: "Telegram", instagram: "Instagram (конкуренты)",
};
const REASON: Record<string, string> = {
  "no-key": "Нужен ключ YouTube Data API: пока источник выключен.", "approval": "Нужен доступ Meta (App Review): пока источник выключен.", "no-channels": "Не указаны каналы для наблюдения.",
  quota: "Дневной лимит запросов YouTube исчерпан: продолжим завтра.", error: "Источник не ответил. Попробуйте позже.", robots: "Сайт запрещает чтение роботам.",
};
export const reasonText = (r?: string) => (r ? REASON[r] ?? r : "");

// ------------------------------------------------------------------ refresh (general, niche)

type Sources = Record<string, { at: string; state: "on" | "off" | "error"; reason?: string; items: number }>;
async function note(source: string, state: "on" | "off" | "error", items: number, reason?: string) {
  const cur = await getSetting("content.trend_sources");
  await setSetting("content.trend_sources", { ...cur, [source]: { at: new Date().toISOString(), state, items, ...(reason ? { reason } : {}) } });
}

type Row = typeof schema.trendCards.$inferInsert;
const weekKey = (d: Date) => mondayOf(ymd(d));

async function upsertCards(rows: Row[]): Promise<number> {
  let n = 0;
  for (const r of rows) {
    if (!r.sourceUrl || !r.observedAt || !r.title.trim()) continue; // a card without a source and a date is never stored
    const [x] = await db().insert(schema.trendCards).values(r).onConflictDoUpdate({
      target: schema.trendCards.dedupeKey, targetWhere: sql`${schema.trendCards.dedupeKey} is not null`,
      set: { observedAt: r.observedAt, expiresAt: r.expiresAt ?? null, evidence: r.evidence },
    }).returning({ id: schema.trendCards.id });
    if (x) n++;
  }
  return n;
}

const cardRow = (c: TrendCard, o: { geo: string; now: Date; level: "general" | "niche"; business: Business | null; kind: string; ttlDays: number; angle?: string }): Row => ({
  business: o.business, level: o.level, kind: o.kind, title: c.title.slice(0, 200), angle: o.angle ?? c.headline?.title?.slice(0, 280) ?? null,
  evidence: { traffic: c.traffic ?? null, headline: c.headline ?? null, outlet: c.headline?.outlet ?? null, geo: o.geo, date: c.date || ymd(o.now) },
  sourceUrl: c.headline?.url && o.kind === "google_trends" ? c.headline.url : c.url, observedAt: o.now, expiresAt: new Date(o.now.getTime() + o.ttlDays * DAY),
  dedupeKey: `${o.level}:${o.kind}:${o.geo}:${o.business ?? "all"}:${c.title.toLowerCase().replace(/\s+/g, " ").trim().slice(0, 80)}:${weekKey(o.now)}`,
});

async function get(fetcher: Fetcher, url: string, accept: RegExp, maxBytes = 1_500_000) {
  const r = await fetcher(url, { accept, maxBytes, timeoutMs: 9_000 });
  if (!r.ok) throw new Error(`HTTP_${r.status}`);
  return r;
}

/** Google Trends (RSS) + Wikipedia top for a country; blocked topics and private persons dropped by `safeTrends`. */
export async function fetchGeneral(geo: string, fetcher: Fetcher, now = new Date()): Promise<{ cards: TrendCard[]; google: number; wiki: number; errors: string[] }> {
  const errors: string[] = [];
  const g = TREND_GEOS[geo] ?? TREND_GEOS.LV;
  const day = new Date(now.getTime() - 2 * DAY), p = (n: number) => String(n).padStart(2, "0");
  const path = `${day.getUTCFullYear()}/${p(day.getUTCMonth() + 1)}/${p(day.getUTCDate())}`;
  const [google, wiki] = await Promise.allSettled([
    get(fetcher, `https://trends.google.com/trending/rss?geo=${encodeURIComponent(geo)}`, /xml|rss|text\/plain/i).then((r) => parseGoogleTrendsRss(r.text(), geo)),
    get(fetcher, `https://wikimedia.org/api/rest_v1/metrics/pageviews/top/${g.wiki}.wikipedia/all-access/${path}`, /json/i).then((r) => parseWikipediaTop(JSON.parse(r.text()), path.replaceAll("/", "-"), g.wiki)),
  ]);
  const gs = google.status === "fulfilled" ? safeTrends(google.value) : [], ws = wiki.status === "fulfilled" ? safeTrends(wiki.value) : [];
  if (google.status === "rejected") errors.push(`google_trends:${googleMsg(google.reason)}`);
  if (wiki.status === "rejected") errors.push(`wikipedia:${googleMsg(wiki.reason)}`);
  return { cards: [...gs.slice(0, 12), ...ws.slice(0, 200)], google: gs.length, wiki: ws.length, errors };
}
const googleMsg = (e: unknown) => (e instanceof SafeFetchError ? e.code : e instanceof Error ? e.message : "error");

let suggestBudget = { day: "", used: 0 };
const SUGGEST_PER_DAY = 200;
const SUGGEST_TTL = 6 * 3_600_000;
const suggestCache = new Map<string, { at: number; items: string[] }>();
const suggestInflight = new Map<string, Promise<string[]>>();
/** Test hook: forget the remembered suggestions and the daily count. */
export function resetSuggestCache() { suggestCache.clear(); suggestInflight.clear(); suggestBudget = { day: "", used: 0 }; }

async function suggestFor(word: string, geo: string, fetcher: Fetcher): Promise<string[]> {
  const key = `${geo}:${word.toLowerCase()}`, hit = suggestCache.get(key);
  if (hit && Date.now() - hit.at < SUGGEST_TTL) return hit.items; // empty answers are remembered too: random words cannot force repeated calls
  const pending = suggestInflight.get(key);
  if (pending) return pending;
  const day = new Date().toISOString().slice(0, 10);
  if (suggestBudget.day !== day) suggestBudget = { day, used: 0 };
  if (suggestBudget.used >= SUGGEST_PER_DAY) return [];
  suggestBudget.used++;
  const request = (async () => {
    let items: string[] = [];
    try {
      const r = await get(fetcher, `https://duckduckgo.com/ac/?type=list&kl=${(TREND_GEOS[geo] ?? TREND_GEOS.LV).hl}&q=${encodeURIComponent(word)}`, /json|javascript|text\/plain/i, 200_000);
      items = parseSuggestions(JSON.parse(r.text()), word);
    } catch { /* a failing word is skipped */ }
    suggestCache.set(key, { at: Date.now(), items });
    if (suggestCache.size > 1000) suggestCache.delete(suggestCache.keys().next().value as string);
    return items;
  })().finally(() => suggestInflight.delete(key));
  suggestInflight.set(key, request);
  return request;
}

/** What people type for the brand's niche words (public autocomplete, no key). A daily cap and a 6 hour memory keep our address out of bans. */
export async function fetchSuggestions(words: string[], geo: string, fetcher: Fetcher): Promise<{ word: string; items: string[] }[]> {
  const out: { word: string; items: string[] }[] = [];
  for (const word of [...new Set(words.map((w) => w.trim()).filter((w) => w.length >= 2 && w.length <= 40))].slice(0, 8)) {
    const items = await suggestFor(word, geo, fetcher);
    if (items.length) out.push({ word, items });
  }
  return out;
}

export type RefreshReport = { general: number; niche: number; suggestions: number; viral: number; errors: string[]; skipped?: string };

/**
 * Daily refresh (rule `content.trends_refresh`, or the button). Without network the screens stay honestly empty; nothing is invented.
 * `force` ignores the 6 hour pause between refreshes.
 */
export async function refreshTrends(o: { fetcher?: Fetcher; now?: Date; force?: boolean; businesses?: Business[] } = {}): Promise<RefreshReport> {
  const fetcher = o.fetcher ?? safeFetch, now = o.now ?? new Date();
  const report: RefreshReport = { general: 0, niche: 0, suggestions: 0, viral: 0, errors: [] };
  const src = await getSetting("content.trend_sources");
  const last = Date.parse(src.google_trends?.at ?? "");
  if (!o.force && Number.isFinite(last) && now.getTime() - last < 6 * 3_600_000) return { ...report, skipped: "Обновлялось меньше 6 часов назад." };
  const brands = await db().select().from(schema.brand);
  const targets = brands.filter((b) => !o.businesses || o.businesses.includes(b.id === 2 ? "homestory" : "polar"));
  const geos = [...new Set(targets.map((b) => (isGeo(b.trendGeo) ? b.trendGeo : "LV")))];
  let anyGoogle = 0, anyWiki = 0;
  for (const geo of geos) {
    const g = await fetchGeneral(geo, fetcher, now);
    report.errors.push(...g.errors);
    anyGoogle += g.google; anyWiki += g.wiki;
    report.general += await upsertCards(g.cards.map((c) => cardRow(c, { geo, now, level: "general", business: null, kind: c.source === "wikipedia" ? "wikipedia" : "google_trends", ttlDays: 7 })));
    for (const b of targets.filter((x) => (isGeo(x.trendGeo) ? x.trendGeo : "LV") === geo)) {
      const business: Business = b.id === 2 ? "homestory" : "polar";
      const kws = (b.nicheKeywords ?? []) as string[];
      if (!kws.length) continue;
      const match = g.cards.filter((c) => matchesNiche(c, kws));
      report.niche += await upsertCards(match.map((c) => cardRow(c, { geo, now, level: "niche", business, kind: c.source === "wikipedia" ? "wikipedia" : "google_trends", ttlDays: 7 })));
      const sug = await fetchSuggestions(kws, geo, fetcher);
      for (const s of sug) {
        report.suggestions += await upsertCards(s.items.map((phrase) => ({
          business, level: "niche", kind: "suggest", title: phrase, angle: `Люди ищут это рядом со словом «${s.word}»`, evidence: { word: s.word, geo, date: ymd(now) },
          sourceUrl: `https://duckduckgo.com/?q=${encodeURIComponent(phrase)}`, observedAt: now, expiresAt: new Date(now.getTime() + 14 * DAY),
          dedupeKey: `niche:suggest:${geo}:${business}:${phrase.toLowerCase().slice(0, 80)}:${weekKey(now)}`,
        })));
      }
    }
  }
  const failed = (name: string) => report.errors.some((e) => e.startsWith(name));
  await note("google_trends", failed("google_trends") && !anyGoogle ? "error" : "on", anyGoogle, failed("google_trends") && !anyGoogle ? "error" : undefined);
  await note("wikipedia", failed("wikipedia") && !anyWiki ? "error" : "on", anyWiki, failed("wikipedia") && !anyWiki ? "error" : undefined);
  await note("suggest", "on", report.suggestions);
  report.viral = await refreshViral({ fetcher, now, businesses: o.businesses });
  // expired cards are removed after two weeks so the table does not grow
  await db().delete(schema.trendCards).where(and(lt(schema.trendCards.expiresAt, new Date(now.getTime() - 14 * DAY)), ne(schema.trendCards.level, "season")));
  return report;
}

// ------------------------------------------------------------------ viral videos (manual lists)

const YT_ID = /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/)|youtu\.be\/)([\w-]{6,20})/iu;
const TG_POST = /^https?:\/\/t\.me\/(?:s\/)?([A-Za-z][A-Za-z0-9_]{3,31})\/(\d{1,10})/iu;

export function networkOf(url: string): ViralNetwork | null {
  let host = "";
  try { host = new URL(url).hostname.toLowerCase().replace(/^www\.|^m\./, ""); } catch { return null; }
  if (host === "youtube.com" || host === "youtu.be") return "youtube";
  if (host === "t.me") return "telegram";
  if (host.endsWith("tiktok.com")) return "tiktok";
  if (host === "reddit.com" || host.endsWith(".reddit.com")) return "reddit";
  if (host.endsWith("pinterest.com") || host === "pin.it") return "pinterest";
  if (host === "x.com" || host === "twitter.com") return "x";
  return null;
}

export type LinkLine = { url: string; note: string };
/** «https://… | комментарий» per line → links (https only, max 20). Pure. */
export function parseLinkLines(text: string): { lines: LinkLine[]; rejected: string[] } {
  const lines: LinkLine[] = [], rejected: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const [u, ...rest] = line.split("|");
    const url = u.trim();
    if (!/^https:\/\/\S+$/iu.test(url) || !networkOf(url)) { rejected.push(line.slice(0, 80)); continue; }
    if (!lines.some((l) => l.url === url)) lines.push({ url, note: rest.join("|").trim().slice(0, 140) });
  }
  return { lines: lines.slice(0, 20), rejected };
}

/** One link → a viral video row (title and numbers from the public page; what cannot be read stays empty). */
export async function readLink(link: LinkLine, fetcher: Fetcher, now: number): Promise<ViralVideo | { error: string }> {
  const network = networkOf(link.url)!;
  const base = { network, hashtags: [] as string[], velocity: 0, source: `manual:${network}`, fetchedAt: new Date(now).toISOString(), publishedAt: new Date(now).toISOString() };
  try {
    if (network === "telegram") {
      const m = link.url.match(TG_POST);
      if (m) {
        const robots = await fetcher("https://t.me/robots.txt", { accept: /text\/plain/i, maxBytes: 100_000, timeoutMs: 6_000 }).then((r) => (r.ok ? r.text() : null)).catch(() => null);
        if (!robotsAllowsPreview(robots)) return { error: "Telegram запрещает чтение превью роботам." };
        const page = await get(fetcher, `https://t.me/s/${m[1]}?before=${Number(m[2]) + 1}`, /text\/html/i, 2_000_000);
        const found = parseTelegramPreview(page.text(), m[1], { now }).find((v) => v.id === `t:${m[1]}/${m[2]}`);
        if (found) return { ...found, title: link.note || found.title, source: "manual:telegram" };
      }
      return { ...base, id: `t:${link.url}`, title: link.note || link.url, url: link.url, author: m?.[1] };
    }
    if (network === "youtube") {
      const id = link.url.match(YT_ID)?.[1];
      const r = await get(fetcher, `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(link.url)}`, /json/i, 100_000);
      const j = JSON.parse(r.text()) as { title?: string; author_name?: string; thumbnail_url?: string };
      return { ...base, id: `y:${id ?? link.url}`, title: (link.note || j.title || link.url).slice(0, 140), url: link.url, author: j.author_name, thumbnail: /^https:\/\/i\d?\.ytimg\.com\//u.test(j.thumbnail_url ?? "") ? j.thumbnail_url : undefined, hashtags: extractHashtags(j.title ?? "") };
    }
    if (network === "tiktok") {
      const r = await get(fetcher, `https://www.tiktok.com/oembed?url=${encodeURIComponent(link.url)}`, /json/i, 100_000);
      const j = JSON.parse(r.text()) as { title?: string; author_name?: string };
      return { ...base, id: `k:${link.url}`, title: (link.note || j.title || link.url).slice(0, 140), url: link.url, author: j.author_name, hashtags: extractHashtags(j.title ?? "") };
    }
  } catch (e) {
    if (e instanceof SafeFetchError) return { error: e.userText };
    // The page could not be read: the link is kept with the person's own words
  }
  return { ...base, id: `m:${link.url}`, title: (link.note || link.url).slice(0, 140), url: link.url };
}

export async function addViralLinks(s: Session, business: Business | null, text: string, o: { fetcher?: Fetcher; now?: number } = {}): Promise<{ added: number; skipped: string[] }> {
  assertContent(s, "content.write", business);
  if (business) assertScope(s, business);
  const { lines, rejected } = parseLinkLines(text);
  if (!lines.length) throw new UserError("Вставьте ссылки https на YouTube, Telegram, TikTok, Reddit, Pinterest или X: по одной в строке, после | — свои слова.");
  const now = o.now ?? Date.now();
  let added = 0;
  const skipped = [...rejected.map((r) => `Не ссылка или неизвестная сеть: ${r}`)];
  for (const l of lines) {
    const v = await readLink(l, o.fetcher ?? safeFetch, now);
    if ("error" in v) { skipped.push(`${l.url.slice(0, 60)}: ${v.error}`); continue; }
    await db().insert(schema.viralVideos).values({
      network: v.network, externalId: v.id, title: v.title, url: v.url, channel: v.author ?? null, views: v.views ?? null, velocity: v.velocity, publishedAt: v.views !== undefined ? new Date(v.publishedAt) : null,
      tags: v.hashtags, brandSafe: isBrandSafe(v),
    }).onConflictDoUpdate({ target: [schema.viralVideos.network, schema.viralVideos.externalId], set: { title: v.title, views: v.views ?? null, velocity: v.velocity, fetchedAt: new Date() } });
    added++;
  }
  return { added, skipped };
}

export async function removeViral(s: Session, id: string): Promise<void> {
  if (!UUID.test(id)) throw new NotFound("Ролик не найден.");
  assertContent(s, "content.write", null);
  await db().delete(schema.viralVideos).where(eq(schema.viralVideos.id, id));
}

/** Telegram channels the person asked to watch (public preview, robots checked) + YouTube charts when a key exists. */
export async function refreshViral(o: { fetcher?: Fetcher; now?: Date; businesses?: Business[] } = {}): Promise<number> {
  const fetcher = o.fetcher ?? safeFetch, now = (o.now ?? new Date()).getTime();
  const brands = await db().select().from(schema.brand);
  const channels = [...new Set(brands.flatMap((b) => ((b.kitAssets as { telegramChannels?: string[] })?.telegramChannels ?? []).map((c) => normalizeTelegramChannel(c)).filter((c): c is string => Boolean(c))))].slice(0, 8);
  let n = 0;
  if (!channels.length) await note("telegram", "off", 0, "no-channels");
  else {
    const robots = await fetcher("https://t.me/robots.txt", { accept: /text\/plain/i, maxBytes: 100_000, timeoutMs: 6_000 }).then((r) => (r.ok ? r.text() : null)).catch(() => null);
    if (!robotsAllowsPreview(robots)) await note("telegram", "off", 0, "robots");
    else {
      let failed = 0;
      for (const ch of channels) {
        try {
          const page = await get(fetcher, `https://t.me/s/${ch}`, /text\/html/i, 2_000_000);
          for (const v of parseTelegramPreview(page.text(), ch, { now, region: "LV" })) { await saveVideo(v); n++; }
        } catch { failed++; }
      }
      await note("telegram", failed === channels.length ? "error" : "on", n, failed === channels.length ? "error" : undefined);
    }
  }
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) await note("youtube", "off", 0, "no-key");
  else {
    let total = 0, failed = 0, quota = false;
    const targets = brands.filter((b) => !o.businesses || o.businesses.includes(b.id === 2 ? "homestory" : "polar"));
    const geos = [...new Set((targets.length ? targets : brands).map((b) => (isGeo(b.trendGeo) ? b.trendGeo : "LV")))];
    for (const geo of geos) {
      try { const vids = await fetchYoutubePopular({ key, geo, now, fetcher }); for (const v of vids) { await saveVideo(v); total++; } } catch (e) { failed++; quota ||= e instanceof Error && e.message === "QUOTA"; }
    }
    // the brand's niche: one OR-query over its niche words (or the owner's own YouTube queries), tagged with the business
    for (const b of targets) {
      const business: Business = b.id === 2 ? "homestory" : "polar";
      const geo = isGeo(b.trendGeo) ? b.trendGeo : "LV";
      try {
        const r = await fetchYoutubeNiche({ key, queries: await youtubeQueriesOf(business, (b.nicheKeywords ?? []) as string[]), geo, language: TREND_GEOS[geo].wiki, now, fetcher });
        if (r.skipped === "quota") quota = true;
        for (const v of r.videos) { await saveVideo({ ...v, hashtags: [...v.hashtags, nicheTag(business)] }); total++; }
      } catch (e) { failed++; quota ||= e instanceof Error && e.message === "QUOTA"; }
    }
    await note("youtube", failed && !total ? (quota ? "off" : "error") : "on", total, failed && !total ? (quota ? "quota" : "error") : undefined);
    n += total;
  }
  await note("instagram", "off", 0, "approval");
  // the cache keeps the newest 500 rows
  await db().execute(sql`delete from viral_videos where id in (select id from viral_videos order by fetched_at desc offset 500)`);
  return n;
}

async function saveVideo(v: ViralVideo) {
  await db().insert(schema.viralVideos).values({
    network: v.network, externalId: v.id, title: v.title, url: v.url, channel: v.author ?? null, views: v.views ?? null, velocity: v.velocity, publishedAt: new Date(v.publishedAt), tags: v.hashtags, brandSafe: isBrandSafe(v),
  }).onConflictDoUpdate({ target: [schema.viralVideos.network, schema.viralVideos.externalId], set: {
    views: v.views ?? null, velocity: v.velocity, fetchedAt: new Date(), title: v.title,
    // tags of two refreshes are merged: a video found for both businesses keeps both niche markers
    tags: sql`(select coalesce(jsonb_agg(distinct x), '[]'::jsonb) from jsonb_array_elements(${schema.viralVideos.tags} || excluded.tags) x)`,
  } });
}
export { rankViral };
