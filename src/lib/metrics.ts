import { and, gte, lt, sql, desc, eq } from "drizzle-orm";
import { db, schema } from "./db";
import { formatInTimeZone } from "date-fns-tz";
import { env } from "./env";
import { dayAdd, systemTotals, systemSpendByDay } from "./ads/repo";
import { bizRevenue } from "./overview";
import { crmLeads } from "./numbers/leads";
import { MIN_LEADS_FOR_COST } from "./numbers/cost";
import { rangeLabel } from "./numbers/period";

/** Calendar day in the business timezone (Europe/Riga), not UTC. */
const bizDay = (d: Date) => formatInTimeZone(d, env().TZ_BUSINESS, "yyyy-MM-dd");

export type PeriodMetrics = {
  from: string; to: string;
  bookings: number; attended: number; firstVisits: number; noShows: number; cancelled: number;
  /** «Получено»: платёжный журнал обоих бизнесов, евро (одна функция `bizRevenue`, как «Сегодня»). Не сумма цен записей Altegio. */
  revenue: number;
  /** Polar: посещённые записи Altegio без внесённой оплаты, оценка по прайсу, евро. В `revenue` не входит. */
  unpaidVisits: number;
  adSpend: number; adLeads: number; adClicks: number; adImpressions: number; cpl: number | null; costPerFirstVisit: number | null;
  published: Record<string, number>; views: number; reach: number; saves: number; shares: number; interactions: number;
  followersStart: number | null; followersEnd: number | null;
  topPosts: { igMediaId: string; permalink: string | null; mediaType: string | null; views: number; saves: number; postId: string | null }[];
  byPillar: { pillar: string; posts: number; views: number; saves: number }[];
};

const n = (v: unknown) => Number(v ?? 0) || 0;

/**
 * `business` narrows the Instagram side (posts, insights, followers) to one brand; without it both brands are summed. Instagram
 * numbers (views/reach/saves, top posts, followers) never mix in Facebook Page rows (`channel = 'facebook'`).
 */
export async function periodMetrics(from: Date, to: Date, business?: "polar" | "homestory"): Promise<PeriodMetrics> {
  const d = db();
  const MI = schema.mediaInsights;
  const miWhere = and(gte(MI.postedAt, from), lt(MI.postedAt, to), eq(MI.channel, "instagram"), business ? eq(MI.business, business) : undefined);
  const fromDay = bizDay(from), toDay = bizDay(to);

  const [b] = await d.select({
    total: sql<number>`count(*) filter (where ${schema.bookings.status} <> 'cancelled')`,
    attended: sql<number>`count(*) filter (where ${schema.bookings.status} = 'attended')`,
    first: sql<number>`count(*) filter (where ${schema.bookings.isFirstVisit} and ${schema.bookings.status} <> 'cancelled')`,
    noShow: sql<number>`count(*) filter (where ${schema.bookings.status} = 'no_show')`,
    // a record deleted in Altegio (moved, entered twice, removed by the admin) is kept as «cancelled» for history but is not a client's cancellation
    cancelled: sql<number>`count(*) filter (where ${schema.bookings.status} = 'cancelled' and coalesce(${schema.bookings.raw}->>'deleted', 'false') <> 'true')`,
  }).from(schema.bookings).where(and(gte(schema.bookings.startsAt, from), lt(schema.bookings.startsAt, to)));

  // Реклама: единая точка чтения (`ads/repo`, представление `ads_daily_v`); период [fromDay, toDay), в repo границы включительные.
  const lastDay = dayAdd(toDay, -1);
  const a = await systemTotals(fromDay, lastDay);
  // «Получено» — журнал платежей (не цены записей); заявки с рекламы — люди/сделки в CRM с меткой рекламы (B1: не результаты кабинетов, Meta и Google не складываются)
  const [revPolar, revHs, crmAd] = await Promise.all([
    bizRevenue("polar", from, to), bizRevenue("homestory", from, to),
    crmLeads({ biz: ["polar", "homestory"], unassigned: true }, { from: fromDay, to: lastDay < fromDay ? fromDay : lastDay, days: 1, label: rangeLabel(fromDay, lastDay < fromDay ? fromDay : lastDay), preset: "7d", through: "today" }, { fromAds: true }),
  ]);

  const pub = await d.select({ format: schema.posts.format, c: sql<number>`count(*)` }).from(schema.posts)
    .where(and(eq(schema.posts.status, "published"), gte(schema.posts.publishedAt, from), lt(schema.posts.publishedAt, to), business ? eq(schema.posts.business, business) : undefined))
    .groupBy(schema.posts.format);

  const [m] = await d.select({
    views: sql<number>`coalesce(sum(${schema.mediaInsights.views}),0)`,
    reach: sql<number>`coalesce(sum(${schema.mediaInsights.reach}),0)`,
    saves: sql<number>`coalesce(sum(${schema.mediaInsights.saves}),0)`,
    shares: sql<number>`coalesce(sum(${schema.mediaInsights.shares}),0)`,
    interactions: sql<number>`coalesce(sum(${schema.mediaInsights.interactions}),0)`,
  }).from(MI).where(miWhere);

  const top = await d.select().from(MI)
    .where(miWhere)
    .orderBy(desc(schema.mediaInsights.views)).limit(3);

  const pillars = await d.select({
    pillar: sql<string>`coalesce(${schema.posts.pillar}::text, 'other')`,
    posts: sql<number>`count(distinct ${schema.posts.id})`,
    views: sql<number>`coalesce(sum(${schema.mediaInsights.views}),0)`,
    saves: sql<number>`coalesce(sum(${schema.mediaInsights.saves}),0)`,
  }).from(schema.posts)
    .leftJoin(schema.mediaInsights, and(eq(schema.mediaInsights.postId, schema.posts.id), eq(schema.mediaInsights.channel, "instagram")))
    .where(and(eq(schema.posts.status, "published"), gte(schema.posts.publishedAt, from), lt(schema.posts.publishedAt, to), business ? eq(schema.posts.business, business) : undefined))
    .groupBy(sql`1`);

  const fol = await d.select().from(schema.accountDaily)
    .where(and(gte(schema.accountDaily.day, fromDay), lt(schema.accountDaily.day, toDay), business ? eq(schema.accountDaily.business, business) : undefined)).orderBy(schema.accountDaily.day);
  // followers: first and last day per brand, then summed (two accounts are two audiences, not one series)
  const perBrand = new Map<string, typeof fol>();
  for (const f of fol) perBrand.set(f.business ?? "", [...(perBrand.get(f.business ?? "") ?? []), f]);
  const edge = (pick: (r: typeof fol) => number | null | undefined) => {
    let sum = 0, any = false;
    for (const r of perBrand.values()) { const v = pick(r); if (v !== null && v !== undefined) { sum += v; any = true; } }
    return any ? sum : null;
  };

  const spend = a.spendCents / 100, leads = crmAd.value ?? 0, first = n(b?.first);
  return {
    from: fromDay, to: toDay,
    bookings: n(b?.total), attended: n(b?.attended), firstVisits: first, noShows: n(b?.noShow), cancelled: n(b?.cancelled),
    revenue: (revPolar.paymentsCents + revHs.paymentsCents) / 100, unpaidVisits: revPolar.altegioCents / 100,
    adSpend: spend, adLeads: leads, adClicks: a.clicks, adImpressions: a.impressions,
    cpl: leads >= MIN_LEADS_FOR_COST && spend > 0 ? +(spend / leads).toFixed(2) : null, costPerFirstVisit: first && spend ? +(spend / first).toFixed(2) : null,
    published: Object.fromEntries(pub.map((p) => [p.format, n(p.c)])),
    views: n(m?.views), reach: n(m?.reach), saves: n(m?.saves), shares: n(m?.shares), interactions: n(m?.interactions),
    followersStart: edge((r) => r[0]?.followers), followersEnd: edge((r) => r[r.length - 1]?.followers),
    topPosts: top.map((t) => ({ igMediaId: t.igMediaId, permalink: t.permalink, mediaType: t.mediaType, views: t.views, saves: t.saves, postId: t.postId })),
    byPillar: pillars.map((p) => ({ pillar: p.pillar, posts: n(p.posts), views: n(p.views), saves: n(p.saves) })),
  };
}

export function delta(cur: number | null, prev: number | null) {
  if (cur === null || prev === null || prev === 0) return null;
  return Math.round(((cur - prev) / prev) * 100);
}

/** Bookings per day for sparkline charts. */
export async function dailySeries(from: Date, to: Date, business?: "polar" | "homestory") {
  const bk = business ? sql` and business = ${business}` : sql``;
  const rows = await db().execute(sql`
    with days as (select generate_series(${bizDay(from)}::date, (${bizDay(to)}::date - 1), interval '1 day')::date as d)
    select to_char(days.d,'YYYY-MM-DD') as day,
      (select count(*) from bookings where starts_at::date = days.d and status <> 'cancelled')::int as bookings,
      (select coalesce(sum(views),0) from media_insights where posted_at::date = days.d and channel = 'instagram'${bk})::int as views
    from days order by days.d`);
  const spend = new Map((await systemSpendByDay(bizDay(from), dayAdd(bizDay(to), -1))).map((x) => [x.day, x.spendCents / 100]));
  return (rows as unknown as { day: string; bookings: number; views: number }[]).map((r) => ({ ...r, spend: spend.get(r.day) ?? 0 }));
}
