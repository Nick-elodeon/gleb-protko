/**
 * YouTube viral videos of a business's niche (port of Social Assist `viral/youtube-viral.ts`): one OR-query over the niche words
 * (short videos of the last 30 days, by views) + the country's «most popular» chart. Official Data API with the owner's key, every call
 * has a timeout, the daily quota is capped here (units) and the network goes through an injected `fetcher`, so tests never touch it.
 * Only metadata and links are kept, never the video. Rows are tagged with the business they were found for (`~niche:<business>`), so one
 * brand's niche videos never show up in the other brand's list.
 */
import type { Business } from "@/lib/db/schema";
import type { safeFetch } from "@/lib/safe-fetch";
import { parseYoutubeViral } from "@/lib/content-core/viral-parsers";
import type { ViralVideo } from "@/lib/content-core/viral-videos";
import { getSetting, setSetting } from "@/lib/settings";

type Fetcher = typeof safeFetch;
export const NICHE_DAYS = 30;
/** Search is 100 units + 1 for the details; the free quota is 10 000 a day, the panel keeps to a quarter of it. */
export const YOUTUBE_DAILY_UNITS = 2500;
const NICHE_UNITS = 101;
const API = "https://www.googleapis.com/youtube/v3";
export const nicheTag = (business: Business) => `~niche:${business}`;

let budget = { day: "", used: 0 };
export const resetYoutubeBudget = () => { budget = { day: "", used: 0 }; };
function spend(units: number, now: number): boolean {
  const day = new Date(now).toISOString().slice(0, 10);
  if (budget.day !== day) budget = { day, used: 0 };
  if (budget.used + units > YOUTUBE_DAILY_UNITS) return false;
  budget.used += units;
  return true;
}

/** Cleans the owner's niche queries: 3–40 characters, no operators, up to 6. */
export function cleanQueries(list: readonly string[], limit = 6): string[] {
  return [...new Set(list.map((w) => w.replace(/[|"]/gu, " ").replace(/\s+/gu, " ").trim().toLowerCase()).filter((w) => w.length >= 3 && w.length <= 40))].slice(0, limit);
}

/** The queries of a business: its own list, else the niche words of the brand kit. */
export async function youtubeQueriesOf(business: Business, brandKeywords: readonly string[]): Promise<string[]> {
  const own = cleanQueries((await getSetting("content.trend_prefs", business)).youtubeQueries ?? []);
  return own.length ? own : cleanQueries(brandKeywords);
}
export async function saveYoutubeQueries(business: Business, queries: readonly string[]) {
  const cur = await getSetting("content.trend_prefs", business);
  await setSetting("content.trend_prefs", { ...cur, youtubeQueries: cleanQueries(queries, 8) }, business);
}

async function call(fetcher: Fetcher, path: string, params: Record<string, string>, key: string): Promise<unknown> {
  const q = new URLSearchParams({ ...params, key });
  const r = await fetcher(`${API}/${path}?${q}`, { accept: /json/i, maxBytes: 3_000_000, timeoutMs: 9_000 });
  if (!r.ok) throw new Error(r.status === 403 || r.status === 429 ? "QUOTA" : `HTTP_${r.status}`);
  return JSON.parse(r.text());
}

export type NicheResult = { videos: ViralVideo[]; queries: string[]; skipped?: "no-queries" | "quota" };
/** Niche search for one business. Throws `QUOTA` / `HTTP_x` when the API refuses; `skipped` when there is nothing to ask. */
export async function fetchYoutubeNiche(o: { key: string; queries: readonly string[]; geo: string; language: string; now: number; fetcher: Fetcher }): Promise<NicheResult> {
  const queries = cleanQueries(o.queries);
  if (!queries.length) return { videos: [], queries, skipped: "no-queries" };
  if (!spend(NICHE_UNITS, o.now)) return { videos: [], queries, skipped: "quota" };
  const found = (await call(o.fetcher, "search", {
    part: "id", type: "video", videoDuration: "short", q: queries.join("|"), order: "viewCount", maxResults: "25", regionCode: o.geo, relevanceLanguage: o.language,
    publishedAfter: new Date(o.now - NICHE_DAYS * 86_400_000).toISOString(), safeSearch: "strict",
  }, o.key)) as { items?: { id?: { videoId?: string } }[] };
  const ids = (found.items ?? []).map((i) => i.id?.videoId).filter((id): id is string => typeof id === "string" && /^[\w-]{6,20}$/u.test(id));
  if (!ids.length) return { videos: [], queries };
  const details = await call(o.fetcher, "videos", { part: "snippet,statistics,contentDetails", id: ids.join(",") }, o.key);
  return { videos: parseYoutubeViral(details, { now: o.now, region: o.geo, source: "youtube:search", maxSeconds: 180 }), queries };
}

/** The country's «most popular» chart (1 unit). */
export async function fetchYoutubePopular(o: { key: string; geo: string; now: number; fetcher: Fetcher }): Promise<ViralVideo[]> {
  if (!spend(1, o.now)) return [];
  const body = await call(o.fetcher, "videos", { part: "snippet,statistics,contentDetails", chart: "mostPopular", regionCode: o.geo, maxResults: "50" }, o.key);
  return parseYoutubeViral(body, { now: o.now, region: o.geo, source: "youtube:mostPopular" });
}
