/**
 * Pure planning and parsing helpers of the Search Console sync (port of Social Assist `gsc-sync-plan.ts`). No network, no database.
 * Days are UTC calendar dates `YYYY-MM-DD`, as the Search Console API names them.
 */
import { createHash } from "node:crypto";

export const GSC_PAGE_SIZE = 25_000;
export const GSC_HORIZON_MONTHS = 16;
/** Google finalises a day 2–3 days late: the last 8 days are read again on every run. */
export const GSC_RECENT_DAYS = 8;
export const GSC_WINDOW_DAYS = 7;
/** One 7-day window of query × page rows is cut here (rows come sorted by clicks; the 1-impression tail goes first). */
export const GSC_MAX_QUERY_ROWS_PER_WINDOW = 100_000;

export const isoDay = (d: Date) => d.toISOString().slice(0, 10);
export const parseDay = (v: string) => new Date(`${v}T00:00:00.000Z`);
export const addDays = (v: string, days: number) => isoDay(new Date(parseDay(v).getTime() + days * 86_400_000));

/** The oldest day Search Console still serves (16 months back). */
export function horizonDay(today: string, months = GSC_HORIZON_MONTHS): string {
  const d = parseDay(today);
  d.setUTCMonth(d.getUTCMonth() - months);
  return isoDay(d);
}

export type SyncWindow = { startDate: string; endDate: string };
export const recentWindow = (today: string): SyncWindow => ({ startDate: addDays(today, -(GSC_RECENT_DAYS - 1)), endDate: today });

/** Windows from `before` (exclusive, newest first) back to `horizon`, each at most `size` days. */
export function backfillWindows(before: string, horizon: string, size = GSC_WINDOW_DAYS): SyncWindow[] {
  const out: SyncWindow[] = [];
  let end = addDays(before, -1);
  while (end >= horizon) {
    const start = addDays(end, -(size - 1));
    out.push({ startDate: start < horizon ? horizon : start, endDate: end });
    end = addDays(start, -1);
  }
  return out;
}

const md5 = (v: string) => createHash("md5").update(v).digest("hex");

export type ApiRow = { keys: string[]; clicks: number; impressions: number; ctr: number; position: number };
export type DailyRow = { date: string; rowKey: string; clicks: number; impressions: number; ctr: number; position: number };
export type QueryDailyRow = DailyRow & { query: string; page: string };
export type PageDailyRow = DailyRow & { page: string };
export type SiteDailyRow = Omit<DailyRow, "rowKey">;

const nums = (r: ApiRow) => ({ clicks: Math.max(0, Math.round(r.clicks)), impressions: Math.max(0, Math.round(r.impressions)), ctr: Number.isFinite(r.ctr) ? r.ctr : 0, position: Number.isFinite(r.position) ? r.position : 0 });
const validDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
function merge<T extends DailyRow>(a: T, b: T): T {
  const impressions = a.impressions + b.impressions, clicks = a.clicks + b.clicks;
  return { ...a, clicks, impressions, ctr: impressions ? clicks / impressions : 0, position: impressions ? (a.position * a.impressions + b.position * b.impressions) / impressions : a.position };
}

/** Rows of [date, query, page]. A repeated key after clipping the text is summed, so one batch never writes a key twice. */
export function parseQueryRows(rows: ApiRow[]): QueryDailyRow[] {
  const m = new Map<string, QueryDailyRow>();
  for (const r of rows) {
    const [date, q, p] = r.keys ?? [];
    if (!validDay(date) || typeof q !== "string" || typeof p !== "string" || !q) continue;
    const query = q.slice(0, 500), page = p.slice(0, 2000);
    const next = { date, rowKey: md5(`${query}\u0000${page}`), query, page, ...nums(r) };
    const k = `${date}|${next.rowKey}`, prev = m.get(k);
    m.set(k, prev ? merge(prev, next) : next);
  }
  return [...m.values()];
}

export function parsePageRows(rows: ApiRow[]): PageDailyRow[] {
  const m = new Map<string, PageDailyRow>();
  for (const r of rows) {
    const [date, p] = r.keys ?? [];
    if (!validDay(date) || typeof p !== "string") continue;
    const page = p.slice(0, 2000);
    const next = { date, rowKey: md5(page), page, ...nums(r) };
    const k = `${date}|${next.rowKey}`, prev = m.get(k);
    m.set(k, prev ? merge(prev, next) : next);
  }
  return [...m.values()];
}

export function parseSiteRows(rows: ApiRow[]): SiteDailyRow[] {
  const m = new Map<string, SiteDailyRow>();
  for (const r of rows) { const [date] = r.keys ?? []; if (validDay(date)) m.set(date, { date, ...nums(r) }); }
  return [...m.values()];
}

/** Share of traffic Google hides (rare, anonymised queries are in the totals but not in the query rows); null without totals. */
export function anonymisedShare(site: { clicks: number; impressions: number }, queries: { clicks: number; impressions: number }) {
  if (site.impressions <= 0 && site.clicks <= 0) return null;
  const share = (t: number, p: number) => (t > 0 ? Math.min(1, Math.max(0, (t - p) / t)) : 0);
  return { impressions: share(site.impressions, queries.impressions), clicks: share(site.clicks, queries.clicks) };
}

/** Property as Search Console names it: `sc-domain:example.com` or a URL prefix ending in a slash. */
export const GSC_PROPERTY = /^(?:sc-domain:[a-z0-9][a-z0-9.-]*|https?:\/\/[^\s/]+\/[^\s]*)$/i;

export const hostOf = (url: string | null | undefined): string | null => {
  if (!url) return null;
  try { return new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname.replace(/^www\./, "").toLowerCase(); } catch { return null; }
};

/** Which visible properties fit a website, best first: the domain property, then a URL prefix of the same host. */
export function suggestProperties(sites: { siteUrl: string }[], websiteUrl: string | null | undefined): string[] {
  const host = hostOf(websiteUrl);
  if (!host) return [];
  const score = (s: string) => {
    const l = s.toLowerCase();
    if (l === `sc-domain:${host}`) return 3;
    return hostOf(l.startsWith("sc-domain:") ? null : l) === host ? 2 : 0;
  };
  return sites.map((s) => ({ s: s.siteUrl, n: score(s.siteUrl) })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n).map((x) => x.s);
}
