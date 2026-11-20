/**
 * Заявки. TWO different things, never mixed (B1):
 *  - `crmLeads`: people / deals confirmed IN THE CRM (the number that is called «Заявки»);
 *  - `platformResults`: what a cabinet counted (Meta: forms and chats; Google: «conversions» of its own model). Platforms are NEVER added up.
 */
import { and, gte, inArray, lt, sql, type SQL } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import { adsLastDay, adsTotals, type AdsScope } from "../ads/repo";
import { rangeBounds, type NumRange } from "./period";
import { scopeKey } from "./spend";
import { periodOf, type Num } from "./types";

/** ONE rule for an advertising deal: a Lead Ads form or a campaign label (`gclid`/UTM labels arrive with attribution, wave 2). */
const adDeal = () => sql`(${schema.deals.source} = 'meta_lead' or ${schema.deals.campaign} is not null)`;

/**
 * Advertising leads: deals created in the period with advertising attribution, one per DEAL of the businesses of the scope
 * (the same figure as `crmFunnel().leads` of the «Реклама» screen).
 */
async function adLeadDeals(biz: Business[], range: NumRange): Promise<number> {
  if (!biz.length) return 0;
  const { from, to } = rangeBounds(range);
  const D = schema.deals;
  const [r] = await db().select({ n: sql<number>`count(*)::int` }).from(D).where(and(inArray(D.business, biz), adDeal(), gte(D.createdAt, from), lt(D.createdAt, to)));
  return r?.n ?? 0;
}

/**
 * New people in the CRM: a person counts ONCE, on the day the contact or his first deal appeared (the earlier of the two), from any channel.
 * `unanswered`: of them, those with an open conversation that has unread messages (nobody answered yet).
 */
/**
 * ONE definition of «a new person» (used by «Сегодня» and by the «Новые заявки» list of /inbox): a contact of the businesses, or with a deal,
 * or with a conversation in them (Meta lead forms arrive as a contact + deal + conversation). `at` = the earlier of the contact and his first deal.
 */
export function firstSeenSql(biz: Business[]): SQL {
  return sql`select c.id, least(c.created_at, coalesce((select min(d.created_at) from deals d where d.contact_id = c.id and d.business in ${biz}), c.created_at)) as at
      from contacts c
      where exists (select 1 from jsonb_array_elements_text(c.businesses) b(x) where b.x in ${biz})
         or exists (select 1 from deals d where d.contact_id = c.id and d.business in ${biz})
         or exists (select 1 from conversations v0 where v0.contact_id = c.id and v0.business in ${biz})`;
}

/** SQL list of ids of the new people of the range (for `where conversations.contact_id in (...)`). */
export function newPeopleIdsSql(biz: Business[], range: NumRange): SQL {
  const { from, to } = rangeBounds(range);
  return sql`(select f.id from (${firstSeenSql(biz)}) f where f.at >= ${from.toISOString()}::timestamptz and f.at < ${to.toISOString()}::timestamptz)`;
}

async function newPeople(biz: Business[], range: NumRange): Promise<{ n: number; unanswered: number }> {
  if (!biz.length) return { n: 0, unanswered: 0 };
  const rows = (await db().execute(sql`
    select count(*)::int as n,
      count(*) filter (where exists (select 1 from conversations v where v.contact_id = f.id and v.business in ${biz} and v.status = 'open' and v.unread > 0))::int as unanswered
    from (select id from ${newPeopleIdsSql(biz, range)} ids(id)) f`)) as unknown as { n: number; unanswered: number }[];
  return { n: rows[0]?.n ?? 0, unanswered: rows[0]?.unanswered ?? 0 };
}

export type CrmLeads = Num & { unanswered?: number };

export async function crmLeads(scope: AdsScope, range: NumRange, opts: { fromAds?: boolean } = {}): Promise<CrmLeads> {
  const key = scopeKey(scope);
  if (opts.fromAds) {
    return { value: await adLeadDeals(scope.biz, range), unit: "count", period: periodOf(range), source: "сделки в CRM с меткой рекламы", scope: key };
  }
  const p = await newPeople(scope.biz, range);
  return { value: p.n, unit: "count", period: periodOf(range), source: "новые клиенты в CRM", scope: key, unanswered: p.unanswered };
}

export type PlatformResults = { meta: Num; google: Num };

/** Meta and Google results, apart. There is deliberately NO total: `meta.value + google.value` is not a measure. */
export async function platformResults(scope: AdsScope, range: NumRange): Promise<PlatformResults> {
  const key = scopeKey(scope);
  const [meta, google, last] = await Promise.all([adsTotals(scope, range.from, range.to, "meta"), adsTotals(scope, range.from, range.to, "google"), adsLastDay(scope)]);
  return {
    meta: { value: meta.leads, unit: "count", period: periodOf(range), source: "по данным Meta: формы и переписки", scope: `${key}:meta`, asOf: last.lastDay ?? undefined },
    google: { value: google.leads, unit: "count", period: periodOf(range), source: "по данным Google: конверсии (модель кабинета)", scope: `${key}:google`, asOf: last.lastDay ?? undefined, caveat: "Конверсии Google не заявки: это оценка кабинета." },
  };
}
