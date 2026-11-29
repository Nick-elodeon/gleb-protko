/**
 * Формулы дня для каталога метрик. Только сервер. Деньги — через `bizRevenue` (src/lib/overview.ts), заново не считаются;
 * долг — через `receivables`. Результат одной метрики за один день: `{ value, n }` (n — вес для долей).
 * Наружу формулы не выходят: потребители берут числа из `metricPeriod()` (period.ts).
 */
import { and, eq, gte, lt, sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { db, schema } from "../db";
import { TZ, addRigaDays } from "../time";
import { bizRevenue, receivables } from "../overview";
import type { Business } from "../db/schema";
import { mustMetric } from "./registry";

export type DayValue = { value: number; n: number };
type Rev = Awaited<ReturnType<typeof bizRevenue>>;

/** Кэш на один расчёт: «Выручка», «Визиты» и «Первые визиты» берут один и тот же bizRevenue за день. */
export type Memo = Map<string, Promise<unknown>>;
const once = <T>(memo: Memo | undefined, key: string, f: () => Promise<T>): Promise<T> => {
  if (!memo) return f();
  const hit = memo.get(key);
  if (hit) return hit as Promise<T>;
  const p = f();
  memo.set(key, p);
  return p;
};

export const dayRange = (day: string): { from: Date; to: Date } => {
  const from = fromZonedTime(`${day}T00:00:00`, TZ);
  return { from, to: addRigaDays(from, 1) };
};

const rev = (b: Business, day: string, memo?: Memo): Promise<Rev> => once(memo, `rev:${b}:${day}`, () => { const r = dayRange(day); return bizRevenue(b, r.from, r.to); });

const rows = async <T>(q: ReturnType<typeof sql>): Promise<T[]> => (await db().execute(q)) as unknown as T[];
const num = (v: unknown) => Number(v ?? 0) || 0;

/** `day` — календарный день по Риге (`YYYY-MM-DD`). */
export async function resolveDay(key: string, day: string, memo?: Memo): Promise<DayValue> {
  mustMetric(key);
  const { from, to } = dayRange(day);
  const f = from.toISOString(), t = to.toISOString();
  switch (key) {
    case "polar.revenue": { const r = await rev("polar", day, memo); return { value: r.paymentsCents / 100, n: r.visits ?? 0 }; } // = «Получено»: журнал платежей, без визитов Altegio без оплаты
    case "hs.revenue": { const r = await rev("homestory", day, memo); return { value: r.paymentsCents / 100, n: 0 }; }
    case "polar.visits": { const r = await rev("polar", day, memo); return { value: r.visits ?? 0, n: r.visits ?? 0 }; }
    case "polar.first_visits": { const r = await rev("polar", day, memo); return { value: r.firstVisits ?? 0, n: r.firstVisits ?? 0 }; }
    case "polar.no_show_rate": {
      const [r] = await db().select({
        att: sql<number>`count(*) filter (where ${schema.bookings.status} = 'attended')::int`,
        no: sql<number>`count(*) filter (where ${schema.bookings.status} = 'no_show')::int`,
      }).from(schema.bookings).where(and(gte(schema.bookings.startsAt, from), lt(schema.bookings.startsAt, to)));
      const den = r.att + r.no;
      return { value: den ? r.no / den : 0, n: den };
    }
    case "polar.load_tomorrow": {
      const next = dayRange(new Intl.DateTimeFormat("sv-SE", { timeZone: TZ }).format(new Date(to.getTime() + 3 * 3600_000)));
      const [r] = await db().select({ n: sql<number>`count(*)::int` }).from(schema.bookings)
        .where(and(gte(schema.bookings.startsAt, next.from), lt(schema.bookings.startsAt, next.to), sql`${schema.bookings.status} <> 'cancelled'`));
      return { value: r.n, n: r.n };
    }
    case "polar.pass_sales": {
      const [r] = await db().select({ n: sql<number>`count(*)::int` }).from(schema.passes)
        .where(and(gte(schema.passes.createdAt, from), lt(schema.passes.createdAt, to), sql`${schema.passes.status} <> 'cancelled'`));
      return { value: r.n, n: r.n };
    }
    case "polar.repeat_30d": {
      const [r] = await rows<{ n: number; rep: number }>(sql`
        select count(*)::int as n,
          count(*) filter (where exists (select 1 from bookings p where p.contact_id = b.contact_id and p.status = 'attended'
            and p.starts_at < b.starts_at and p.starts_at >= b.starts_at - interval '30 days'))::int as rep
        from bookings b where b.status = 'attended' and b.contact_id is not null and b.starts_at >= ${f}::timestamptz and b.starts_at < ${t}::timestamptz`);
      return { value: r.n ? r.rep / r.n : 0, n: r.n };
    }
    case "hs.leads": {
      const [r] = await db().select({ n: sql<number>`count(*)::int` }).from(schema.deals)
        .where(and(eq(schema.deals.business, "homestory"), gte(schema.deals.createdAt, from), lt(schema.deals.createdAt, to)));
      return { value: r.n, n: r.n };
    }
    case "hs.quotes_sent": {
      const [r] = await db().select({ n: sql<number>`count(*)::int` }).from(schema.quotes).where(and(gte(schema.quotes.sentAt, from), lt(schema.quotes.sentAt, to)));
      return { value: r.n, n: r.n };
    }
    case "hs.paid_orders": { const n = await firstPaidOrders(f, t, false); return { value: n, n }; }
    case "hs.quote_to_prepay": {
      const [num_, [q]] = await Promise.all([
        firstPaidOrders(f, t, true),
        db().select({ n: sql<number>`count(*)::int` }).from(schema.quotes).where(and(gte(schema.quotes.sentAt, from), lt(schema.quotes.sentAt, to))),
      ]);
      return { value: q.n ? num_ / q.n : 0, n: q.n };
    }
    case "hs.quotes_unanswered": {
      const [r] = await db().select({ n: sql<number>`count(*)::int` }).from(schema.quotes).where(and(eq(schema.quotes.status, "sent"), sql`${schema.quotes.revokedAt} is null`));
      return { value: r.n, n: r.n };
    }
    case "money.debt": { const r = await receivables(); return { value: r.cents / 100, n: r.orders }; }
    case "crm.first_reply_min": {
      const [r] = await rows<{ n: number; m: string | null }>(sql`
        select count(*)::int as n, avg(extract(epoch from (o.t - i.t)) / 60) as m
        from (select conversation_id, min(created_at) as t from messages where direction = 'in' group by conversation_id
              having min(created_at) >= ${f}::timestamptz and min(created_at) < ${t}::timestamptz) i
        join lateral (select min(created_at) as t from messages m2 where m2.conversation_id = i.conversation_id and m2.direction = 'out' and m2.created_at > i.t) o on o.t is not null`);
      return { value: Math.round(num(r.m) * 10) / 10, n: r.n };
    }
    case "ig.saves": {
      const [r] = await db().select({ s: sql<number>`coalesce(sum(${schema.mediaInsights.saves}), 0)::int` }).from(schema.mediaInsights)
        .where(and(gte(schema.mediaInsights.postedAt, from), lt(schema.mediaInsights.postedAt, to), eq(schema.mediaInsights.channel, "instagram")));
      return { value: r.s, n: r.s };
    }
    case "ig.profile_taps": {
      // one row per brand and day since the insights per connection: the sum of the brands
      const [r] = await db().select({ s: sql<number>`coalesce(sum(${schema.accountDaily.profileLinksTaps}), 0)::int` }).from(schema.accountDaily).where(eq(schema.accountDaily.day, day));
      return { value: r?.s ?? 0, n: r?.s ?? 0 };
    }
    // ---- wave 5 (package F)
    case "ig.reach": case "ig.save_rate": case "ig.share_rate": case "ig.engagement_rate": {
      const [r] = await db().select({
        reach: sql<number>`coalesce(sum(${schema.mediaInsights.reach}), 0)::int`, saves: sql<number>`coalesce(sum(${schema.mediaInsights.saves}), 0)::int`,
        shares: sql<number>`coalesce(sum(${schema.mediaInsights.shares}), 0)::int`, inter: sql<number>`coalesce(sum(${schema.mediaInsights.interactions}), 0)::int`,
      }).from(schema.mediaInsights).where(and(gte(schema.mediaInsights.postedAt, from), lt(schema.mediaInsights.postedAt, to), eq(schema.mediaInsights.channel, "instagram")));
      if (key === "ig.reach") return { value: r.reach, n: r.reach };
      const k = key === "ig.save_rate" ? r.saves : key === "ig.share_rate" ? r.shares : Math.min(r.reach, r.inter);
      return { value: r.reach ? k / r.reach : 0, n: r.reach };
    }
    case "content.published": {
      const [r] = await db().select({ n: sql<number>`count(*)::int` }).from(schema.posts).where(and(eq(schema.posts.status, "published"), gte(schema.posts.publishedAt, from), lt(schema.posts.publishedAt, to)));
      return { value: r.n, n: r.n };
    }
    case "content.first_pass_rate": case "content.edits_per_post": {
      const [r] = await rows<{ n: number; clean: number; edits: number }>(sql`
        with ap as (select e.post_id, min(e.created_at) as at from post_events e where e.type in ('approved', 'scheduled')
                    group by e.post_id having min(e.created_at) >= ${f}::timestamptz and min(e.created_at) < ${t}::timestamptz),
        ed as (select ap.post_id,
          (select count(*) from post_events x where x.post_id = ap.post_id and x.created_at < ap.at and x.type in ('rejected', 'regenerated'))
          + (select count(*) from post_versions v where v.post_id = ap.post_id and v.created_at < ap.at and v.source in ('edit', 'manual', 'revert')) as n from ap)
        select (select count(*) from ap)::int as n, (select count(*) from ed where n = 0)::int as clean, coalesce((select sum(n) from ed), 0)::int as edits`);
      if (key === "content.first_pass_rate") return { value: r.n ? r.clean / r.n : 0, n: r.n };
      return { value: r.n ? r.edits / r.n : 0, n: r.n };
    }
    case "polar.ads_spend": case "hs.ads_spend": case "polar.ads_leads": case "hs.ads_leads": case "polar.ads_cpl": case "hs.ads_cpl": {
      const { adsDaySummary } = await import("../ads/data");
      const a = await adsDaySummary(key.startsWith("hs.") ? "homestory" : "polar", day);
      if (key.endsWith("_spend")) return { value: a.spendCents / 100, n: 0 };
      if (key.endsWith("_leads")) return { value: a.leads, n: a.leads };
      return { value: a.leads ? a.metaSpendCents / 100 / a.leads : 0, n: a.leads }; // B1/B6: Meta spend ÷ Meta results, same channel
    }
  }
  throw new Error(`Для метрики ${key} нет формулы`);
}

/** Заказы, у которых первая оплата (не отменённая, положительная) пришлась на окно; `withQuote` — только заказы с отправленным КП. */
async function firstPaidOrders(f: string, t: string, withQuote: boolean): Promise<number> {
  const [r] = await rows<{ n: number }>(sql`
    select count(*)::int as n from (
      select p.order_id, min(p.paid_at) as first_at from payments p
      where p.order_id is not null and p.voided_at is null and p.amount > 0 and p.business = 'homestory'
      group by p.order_id) x
    where x.first_at >= ${f}::timestamptz and x.first_at < ${t}::timestamptz
      ${withQuote ? sql`and exists (select 1 from quotes q where q.order_id = x.order_id and q.sent_at is not null)` : sql``}`);
  return r?.n ?? 0;
}
