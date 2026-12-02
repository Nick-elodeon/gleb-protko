/**
 * Read side of «Позиции» (port of Social Assist `gsc-read.ts` + the Search-Console-only opportunity rules). Everything is computed from the
 * stored daily rows of ONE site of ONE business (every query carries `site_id` and `business`). No network, no AI.
 * Positions are averaged weighted by impressions, as Search Console does. Gains are never promised: cards say «примерно».
 */
import { sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";
import type { Business, GscSite } from "@/lib/db/schema";
import { addDays } from "./gsc-plan";

export const PAGE_SIZE = 50;
export type Bucket = "all" | "top3" | "top10" | "p11-20" | "21+";
export type BrandedFilter = "all" | "branded" | "non";
export type QuerySort = "clicks" | "impressions" | "position" | "ctr" | "query";
export type TableParams = { sort: QuerySort; dir: "asc" | "desc"; search: string; bucket: Bucket; branded: BrandedFilter; offset: number; days: number };
export type Periods = { current: { from: string; to: string }; previous: { from: string; to: string }; days: number };

const rows = async <T,>(q: SQL) => (await db().execute(q)) as unknown as T[];
const weighted = sql`case when sum(q.impressions) > 0 then sum(q.position * q.impressions) / sum(q.impressions) else 0 end`;

/** Brand words of a business: a query that contains one is «брендовый» (people already know the brand). */
export function brandTerms(business: Business, extra: string[] = []): string[] {
  const base = business === "homestory" ? ["homestory", "home story", "хоумстори", "хоум стори"] : ["polar recovery", "polar club", "поляр", "polar"];
  return [...new Set([...base, ...extra.map((x) => x.trim().toLowerCase()).filter((x) => x.length >= 3)])];
}
const brandedSql = (terms: string[]) => (terms.length ? sql`(${sql.join(terms.map((t) => sql`strpos(lower(q.query), ${t}) > 0`), sql` or `)})` : sql`false`);

/** The newest day with data, and the period of `days` ending there + the same length before it. */
export async function periodsFor(site: Pick<GscSite, "id">, days: number): Promise<Periods | null> {
  const [r] = await rows<{ d: string | null }>(sql`select max(date)::text as d from gsc_site_daily where site_id = ${site.id} and impressions > 0`);
  if (!r?.d) return null;
  const to = r.d, from = addDays(to, -(days - 1));
  return { days, current: { from, to }, previous: { from: addDays(from, -days), to: addDays(from, -1) } };
}

export type Totals = { clicks: number; impressions: number; ctr: number; position: number };
async function siteTotals(siteId: string, p: { from: string; to: string }): Promise<Totals> {
  const [r] = await rows<{ clicks: number; impressions: number; position: number }>(sql`
    select coalesce(sum(clicks),0)::int as clicks, coalesce(sum(impressions),0)::int as impressions,
      case when sum(impressions) > 0 then sum(position * impressions) / sum(impressions) else 0 end as position
    from gsc_site_daily where site_id = ${siteId} and date between ${p.from}::date and ${p.to}::date`);
  return { clicks: r?.clicks ?? 0, impressions: r?.impressions ?? 0, ctr: r?.impressions ? r.clicks / r.impressions : 0, position: Number(r?.position ?? 0) };
}
async function queryTotals(siteId: string, p: { from: string; to: string }) {
  const [r] = await rows<{ clicks: number; impressions: number }>(sql`select coalesce(sum(clicks),0)::int as clicks, coalesce(sum(impressions),0)::int as impressions from gsc_query_daily where site_id = ${siteId} and date between ${p.from}::date and ${p.to}::date`);
  return { clicks: r?.clicks ?? 0, impressions: r?.impressions ?? 0 };
}

export type Overview = { now: Totals; before: Totals; hidden: { clicks: number; impressions: number } | null; daily: { date: string; clicks: number; impressions: number }[]; buckets: Record<Exclude<Bucket, "all">, number> };
export async function readOverview(site: Pick<GscSite, "id">, p: Periods): Promise<Overview> {
  const [now, before, q] = await Promise.all([siteTotals(site.id, p.current), siteTotals(site.id, p.previous), queryTotals(site.id, p.current)]);
  const daily = await rows<{ date: string; clicks: number; impressions: number }>(sql`select date::text as date, clicks, impressions from gsc_site_daily where site_id = ${site.id} and date between ${p.current.from}::date and ${p.current.to}::date order by date`);
  const b = await rows<{ bucket: string; n: number }>(sql`
    select case when pos <= 3 then 'top3' when pos <= 10 then 'top10' when pos <= 20 then 'p11-20' else '21+' end as bucket, count(*)::int as n
    from (select q.query, ${weighted} as pos from gsc_query_daily q where q.site_id = ${site.id} and q.date between ${p.current.from}::date and ${p.current.to}::date group by q.query) x group by 1`);
  const buckets = { top3: 0, top10: 0, "p11-20": 0, "21+": 0 } as Overview["buckets"];
  for (const r of b) buckets[r.bucket as keyof typeof buckets] = r.n;
  const hidden = now.impressions > 0 ? { impressions: Math.max(0, Math.min(1, (now.impressions - q.impressions) / now.impressions)), clicks: now.clicks > 0 ? Math.max(0, Math.min(1, (now.clicks - q.clicks) / now.clicks)) : 0 } : null;
  return { now, before, hidden, daily, buckets };
}

const having = (b: Bucket) => b === "top3" ? sql`having ${weighted} <= 3` : b === "top10" ? sql`having ${weighted} > 3 and ${weighted} <= 10` : b === "p11-20" ? sql`having ${weighted} > 10 and ${weighted} <= 20` : b === "21+" ? sql`having ${weighted} > 20` : sql``;
const orderOf = (s: QuerySort, d: "asc" | "desc", key: SQL) => {
  const col = s === "clicks" ? sql`sum(q.clicks)` : s === "impressions" ? sql`sum(q.impressions)` : s === "position" ? weighted : s === "ctr" ? sql`(case when sum(q.impressions) > 0 then sum(q.clicks)::float8 / sum(q.impressions) else 0 end)` : key;
  return d === "asc" ? sql`order by ${col} asc, ${key} asc` : sql`order by ${col} desc, ${key} asc`;
};
const like = (v: string) => `%${v.trim().slice(0, 100).replace(/[\\%_]/g, (m) => `\\${m}`)}%`;

export type QueryRow = { query: string; clicks: number; impressions: number; ctr: number; position: number; positionBefore: number | null; change: number | null; branded: boolean; page: string | null };
export async function readQueryTable(site: Pick<GscSite, "id">, p: Periods, terms: string[], t: TableParams): Promise<{ rows: QueryRow[]; total: number }> {
  const { from, to } = p.current;
  const search = t.search.trim() ? sql`and q.query ilike ${like(t.search)}` : sql``;
  const branded = t.branded === "branded" ? sql`and ${brandedSql(terms)}` : t.branded === "non" ? sql`and not ${brandedSql(terms)}` : sql``;
  const list = await rows<{ query: string; clicks: number; impressions: number; position: number; total: number }>(sql`
    select q.query, sum(q.clicks)::int as clicks, sum(q.impressions)::int as impressions, ${weighted} as position, (count(*) over())::int as total
    from gsc_query_daily q where q.site_id = ${site.id} and q.date between ${from}::date and ${to}::date ${search} ${branded}
    group by q.query ${having(t.bucket)} ${orderOf(t.sort, t.dir, sql`min(q.query)`)} limit ${PAGE_SIZE} offset ${t.offset}`);
  const names = list.map((r) => r.query);
  const before = names.length ? await rows<{ query: string; position: number }>(sql`
    select q.query, ${weighted} as position from gsc_query_daily q where q.site_id = ${site.id} and q.date between ${p.previous.from}::date and ${p.previous.to}::date
    and q.query in (${sql.join(names.map((n) => sql`${n}`), sql`, `)}) group by q.query`) : [];
  const pages = names.length ? await rows<{ query: string; page: string }>(sql`
    select distinct on (q.query) q.query, q.page from gsc_query_daily q where q.site_id = ${site.id} and q.date between ${from}::date and ${to}::date
    and q.query in (${sql.join(names.map((n) => sql`${n}`), sql`, `)}) group by q.query, q.page order by q.query, sum(q.impressions) desc`) : [];
  const bb = new Map(before.map((r) => [r.query, Number(r.position)])), pb = new Map(pages.map((r) => [r.query, r.page]));
  return {
    total: list[0]?.total ?? 0,
    rows: list.map((r) => {
      const prior = bb.get(r.query) ?? null, pos = Number(r.position);
      return { query: r.query, clicks: r.clicks, impressions: r.impressions, ctr: r.impressions ? r.clicks / r.impressions : 0, position: pos, positionBefore: prior, change: prior && prior > 0 ? prior - pos : null, branded: terms.some((x) => r.query.toLowerCase().includes(x)), page: pb.get(r.query) ?? null };
    }),
  };
}

export type PageRow = { page: string; clicks: number; impressions: number; ctr: number; position: number; clicksBefore: number };
export async function readPageTable(site: Pick<GscSite, "id">, p: Periods, t: Pick<TableParams, "sort" | "dir" | "search" | "offset">): Promise<{ rows: PageRow[]; total: number }> {
  const search = t.search.trim() ? sql`and q.page ilike ${like(t.search)}` : sql``;
  const list = await rows<{ page: string; clicks: number; impressions: number; position: number; total: number }>(sql`
    select q.page, sum(q.clicks)::int as clicks, sum(q.impressions)::int as impressions, ${weighted} as position, (count(*) over())::int as total
    from gsc_page_daily q where q.site_id = ${site.id} and q.date between ${p.current.from}::date and ${p.current.to}::date ${search}
    group by q.page ${orderOf(t.sort, t.dir, sql`min(q.page)`)} limit ${PAGE_SIZE} offset ${t.offset}`);
  const names = list.map((r) => r.page);
  const before = names.length ? await rows<{ page: string; clicks: number }>(sql`select page, sum(clicks)::int as clicks from gsc_page_daily where site_id = ${site.id} and date between ${p.previous.from}::date and ${p.previous.to}::date and page in (${sql.join(names.map((n) => sql`${n}`), sql`, `)}) group by page`) : [];
  const bb = new Map(before.map((r) => [r.page, r.clicks]));
  return { total: list[0]?.total ?? 0, rows: list.map((r) => ({ page: r.page, clicks: r.clicks, impressions: r.impressions, ctr: r.impressions ? r.clicks / r.impressions : 0, position: Number(r.position), clicksBefore: bb.get(r.page) ?? 0 })) };
}

// ------------------------------------------------------------------ opportunities (pure rules on aggregates)

/** Approximate organic click share by position (typical published curve; the card says «примерно»). */
export const INDUSTRY_CTR = [0.28, 0.15, 0.1, 0.07, 0.05, 0.04, 0.03, 0.025, 0.02, 0.018];
export const expectedCtr = (pos: number) => (pos <= 1 ? INDUSTRY_CTR[0] : pos >= 10 ? INDUSTRY_CTR[9] : INDUSTRY_CTR[Math.floor(pos) - 1] + (INDUSTRY_CTR[Math.floor(pos)] - INDUSTRY_CTR[Math.floor(pos) - 1]) * (pos - Math.floor(pos)));

export type Opportunity = { key: string; type: "striking" | "low_ctr" | "decay"; query?: string; page?: string; impressions: number; clicks: number; position: number; before?: number; gainLow: number; gainHigh: number };
export type Agg = { query: string; clicks: number; impressions: number; position: number; branded: boolean };
export type PageAgg = { page: string; clicks: number; before: number };

/** O1 «Почти в топе» (4–20, enough impressions), O2 «Показывается, но не кликают» (top-5, clicks far below the curve), O5 «Страница теряет клики». */
export function findOpportunities(queries: Agg[], pages: PageAgg[], days: number, minImpressions = 50): Opportunity[] {
  const perMonth = 30 / Math.max(1, days);
  const out: Opportunity[] = [];
  for (const q of queries) {
    if (q.branded || q.impressions < minImpressions) continue;
    if (q.position > 3.5 && q.position <= 20) {
      const target = Math.max(1, Math.min(3, q.position - 3));
      const gain = Math.max(0, q.impressions * (expectedCtr(target) - Math.max(q.clicks / q.impressions, expectedCtr(q.position))) * perMonth);
      if (gain >= 1) out.push({ key: `striking:${q.query}`, type: "striking", query: q.query, impressions: q.impressions, clicks: q.clicks, position: q.position, gainLow: Math.round(gain * 0.5), gainHigh: Math.round(gain) });
    } else if (q.position <= 5) {
      const exp = expectedCtr(q.position), ctr = q.clicks / q.impressions;
      if (ctr < exp * 0.5) { const gain = q.impressions * (exp * 0.75 - ctr) * perMonth; if (gain >= 1) out.push({ key: `low_ctr:${q.query}`, type: "low_ctr", query: q.query, impressions: q.impressions, clicks: q.clicks, position: q.position, gainLow: Math.round(gain * 0.5), gainHigh: Math.round(gain) }); }
    }
  }
  for (const p of pages) if (p.before >= 10 && p.clicks <= p.before * 0.6) out.push({ key: `decay:${p.page}`, type: "decay", page: p.page, impressions: 0, clicks: p.clicks, position: 0, before: p.before, gainLow: Math.round((p.before - p.clicks) * 0.3 * perMonth), gainHigh: Math.round((p.before - p.clicks) * perMonth) });
  return out.sort((a, b) => b.gainHigh - a.gainHigh).slice(0, 12);
}

export async function readOpportunities(site: Pick<GscSite, "id">, p: Periods, terms: string[]): Promise<Opportunity[]> {
  const q = await rows<{ query: string; clicks: number; impressions: number; position: number }>(sql`
    select q.query, sum(q.clicks)::int as clicks, sum(q.impressions)::int as impressions, ${weighted} as position
    from gsc_query_daily q where q.site_id = ${site.id} and q.date between ${p.current.from}::date and ${p.current.to}::date group by q.query
    having sum(q.impressions) >= 20 order by sum(q.impressions) desc limit 2000`);
  const pg = await rows<{ page: string; clicks: number; before: number }>(sql`
    select page, sum(case when date >= ${p.current.from}::date then clicks else 0 end)::int as clicks, sum(case when date < ${p.current.from}::date then clicks else 0 end)::int as before
    from gsc_page_daily where site_id = ${site.id} and date between ${p.previous.from}::date and ${p.current.to}::date group by page order by 3 desc limit 300`);
  return findOpportunities(q.map((r) => ({ ...r, position: Number(r.position), branded: terms.some((t) => r.query.toLowerCase().includes(t)) })), pg, p.days);
}

/** Our position per phrase (last `days` days): the «запросы и топы» analysis joins it with demand and the competitors. */
export async function positionsFor(business: Business, phrases: string[], days = 28): Promise<Map<string, { position: number; clicks: number; impressions: number }>> {
  const out = new Map<string, { position: number; clicks: number; impressions: number }>();
  const list = [...new Set(phrases.map((p) => p.trim().toLowerCase()).filter(Boolean))].slice(0, 500);
  if (!list.length) return out;
  const r = await rows<{ query: string; position: number; clicks: number; impressions: number }>(sql`
    select lower(q.query) as query, ${weighted} as position, sum(q.clicks)::int as clicks, sum(q.impressions)::int as impressions
    from gsc_query_daily q join gsc_sites s on s.id = q.site_id and s.business = ${business}
    where q.business = ${business} and q.date >= (select coalesce(max(date), current_date) from gsc_query_daily where business = ${business}) - ${days - 1}::int
    and lower(q.query) in (${sql.join(list.map((n) => sql`${n}`), sql`, `)}) group by lower(q.query)`);
  for (const x of r) out.set(x.query, { position: Number(x.position), clicks: x.clicks, impressions: x.impressions });
  return out;
}

/** Top non-branded queries of the site (impressions), for the analysis when the keyword core is empty. */
export async function topQueries(business: Business, terms: string[], limit = 40, days = 28): Promise<{ query: string; impressions: number; clicks: number; position: number }[]> {
  const r = await rows<{ query: string; impressions: number; clicks: number; position: number }>(sql`
    select lower(q.query) as query, sum(q.impressions)::int as impressions, sum(q.clicks)::int as clicks, ${weighted} as position
    from gsc_query_daily q join gsc_sites s on s.id = q.site_id and s.business = ${business}
    where q.business = ${business} and q.date >= (select coalesce(max(date), current_date) from gsc_query_daily where business = ${business}) - ${days - 1}::int
    and not ${brandedSql(terms)} group by lower(q.query) order by 2 desc limit ${limit}`);
  return r.map((x) => ({ ...x, position: Number(x.position) }));
}
