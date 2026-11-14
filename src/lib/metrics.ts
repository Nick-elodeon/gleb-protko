import { and, gte, lt, sql, desc, eq } from "drizzle-orm";
import { db, schema } from "./db";
import { formatInTimeZone } from "date-fns-tz";
import { env } from "./env";

/** Calendar day in the business timezone (Europe/Riga), not UTC. */
const bizDay = (d: Date) => formatInTimeZone(d, env().TZ_BUSINESS, "yyyy-MM-dd");

export type PeriodMetrics = {
  from: string; to: string;
  bookings: number; attended: number; firstVisits: number; noShows: number; cancelled: number; revenue: number;
  adSpend: number; adLeads: number; adClicks: number; adImpressions: number; cpl: number | null; costPerFirstVisit: number | null;
  published: Record<string, number>; views: number; reach: number; saves: number; shares: number; interactions: number;
  followersStart: number | null; followersEnd: number | null;
  topPosts: { igMediaId: string; permalink: string | null; mediaType: string | null; views: number; saves: number; postId: string | null }[];
  byPillar: { pillar: string; posts: number; views: number; saves: number }[];
};

const n = (v: unknown) => Number(v ?? 0) || 0;

export async function periodMetrics(from: Date, to: Date): Promise<PeriodMetrics> {
  const d = db();
  const fromDay = bizDay(from), toDay = bizDay(to);

  const [b] = await d.select({
    total: sql<number>`count(*) filter (where ${schema.bookings.status} <> 'cancelled')`,
    attended: sql<number>`count(*) filter (where ${schema.bookings.status} = 'attended')`,
    first: sql<number>`count(*) filter (where ${schema.bookings.isFirstVisit} and ${schema.bookings.status} <> 'cancelled')`,
    noShow: sql<number>`count(*) filter (where ${schema.bookings.status} = 'no_show')`,
    cancelled: sql<number>`count(*) filter (where ${schema.bookings.status} = 'cancelled')`,
    revenue: sql<string>`coalesce(sum(${schema.bookings.amount}) filter (where ${schema.bookings.status} in ('attended','booked')),0)`,
  }).from(schema.bookings).where(and(gte(schema.bookings.startsAt, from), lt(schema.bookings.startsAt, to)));

  const [a] = await d.select({
    spend: sql<string>`coalesce(sum(${schema.adInsightsDaily.spend}),0)`,
    leads: sql<number>`coalesce(sum(${schema.adInsightsDaily.leads} + ${schema.adInsightsDaily.messages}),0)`,
    clicks: sql<number>`coalesce(sum(${schema.adInsightsDaily.clicks}),0)`,
    impressions: sql<number>`coalesce(sum(${schema.adInsightsDaily.impressions}),0)`,
  }).from(schema.adInsightsDaily).where(and(gte(schema.adInsightsDaily.day, fromDay), lt(schema.adInsightsDaily.day, toDay)));

  const pub = await d.select({ format: schema.posts.format, c: sql<number>`count(*)` }).from(schema.posts)
    .where(and(eq(schema.posts.status, "published"), gte(schema.posts.publishedAt, from), lt(schema.posts.publishedAt, to)))
    .groupBy(schema.posts.format);

  const [m] = await d.select({
    views: sql<number>`coalesce(sum(${schema.mediaInsights.views}),0)`,
    reach: sql<number>`coalesce(sum(${schema.mediaInsights.reach}),0)`,
    saves: sql<number>`coalesce(sum(${schema.mediaInsights.saves}),0)`,
    shares: sql<number>`coalesce(sum(${schema.mediaInsights.shares}),0)`,
    interactions: sql<number>`coalesce(sum(${schema.mediaInsights.interactions}),0)`,
  }).from(schema.mediaInsights).where(and(gte(schema.mediaInsights.postedAt, from), lt(schema.mediaInsights.postedAt, to)));

  const top = await d.select().from(schema.mediaInsights)
    .where(and(gte(schema.mediaInsights.postedAt, from), lt(schema.mediaInsights.postedAt, to)))
    .orderBy(desc(schema.mediaInsights.views)).limit(3);

  const pillars = await d.select({
    pillar: sql<string>`coalesce(${schema.posts.pillar}::text, 'other')`,
    posts: sql<number>`count(distinct ${schema.posts.id})`,
    views: sql<number>`coalesce(sum(${schema.mediaInsights.views}),0)`,
    saves: sql<number>`coalesce(sum(${schema.mediaInsights.saves}),0)`,
  }).from(schema.posts)
    .leftJoin(schema.mediaInsights, eq(schema.mediaInsights.postId, schema.posts.id))
    .where(and(eq(schema.posts.status, "published"), gte(schema.posts.publishedAt, from), lt(schema.posts.publishedAt, to)))
    .groupBy(sql`1`);

  const fol = await d.select().from(schema.accountDaily)
    .where(and(gte(schema.accountDaily.day, fromDay), lt(schema.accountDaily.day, toDay))).orderBy(schema.accountDaily.day);

  const spend = n(a?.spend), leads = n(a?.leads), first = n(b?.first);
  return {
    from: fromDay, to: toDay,
    bookings: n(b?.total), attended: n(b?.attended), firstVisits: first, noShows: n(b?.noShow), cancelled: n(b?.cancelled), revenue: n(b?.revenue),
    adSpend: spend, adLeads: leads, adClicks: n(a?.clicks), adImpressions: n(a?.impressions),
    cpl: leads ? +(spend / leads).toFixed(2) : null, costPerFirstVisit: first && spend ? +(spend / first).toFixed(2) : null,
    published: Object.fromEntries(pub.map((p) => [p.format, n(p.c)])),
    views: n(m?.views), reach: n(m?.reach), saves: n(m?.saves), shares: n(m?.shares), interactions: n(m?.interactions),
    followersStart: fol[0]?.followers ?? null, followersEnd: fol[fol.length - 1]?.followers ?? null,
    topPosts: top.map((t) => ({ igMediaId: t.igMediaId, permalink: t.permalink, mediaType: t.mediaType, views: t.views, saves: t.saves, postId: t.postId })),
    byPillar: pillars.map((p) => ({ pillar: p.pillar, posts: n(p.posts), views: n(p.views), saves: n(p.saves) })),
  };
}

export function delta(cur: number | null, prev: number | null) {
  if (cur === null || prev === null || prev === 0) return null;
  return Math.round(((cur - prev) / prev) * 100);
}

/** Bookings per day for sparkline charts. */
export async function dailySeries(from: Date, to: Date) {
  const rows = await db().execute(sql`
    with days as (select generate_series(${bizDay(from)}::date, (${bizDay(to)}::date - 1), interval '1 day')::date as d)
    select to_char(days.d,'YYYY-MM-DD') as day,
      (select count(*) from bookings where starts_at::date = days.d and status <> 'cancelled')::int as bookings,
      (select coalesce(sum(spend),0) from ad_insights_daily where day = days.d)::float as spend,
      (select coalesce(sum(views),0) from media_insights where posted_at::date = days.d)::int as views
    from days order by days.d`);
  return rows as unknown as { day: string; bookings: number; spend: number; views: number }[];
}
