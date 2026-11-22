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
import { t } from "@/i18n";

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
 * ONE definition of «a new person» (used by «Сегодня», by the «Новые заявки» list of /inbox and by the profit screens): a person is a CONTACT.
 * The contact counts when it belongs to a business of the scope, or has a deal or a conversation in it (a Meta lead form arrives as contact + deal
 * + conversation, a website form or a chat message as a bare contact: a deal is NOT needed). A contact that belongs to no business at all
 * (a form that did not set it) counts only for a scope that holds both businesses, so nobody is counted in two single-business views.
 * `at` = the earlier of the contact and his first deal in the scope; a person counts ONCE, on that day, however many deals and chats he has.
 */
export function firstSeenSql(biz: Business[]): SQL {
  const unowned = biz.length >= 2 ? sql`or jsonb_array_length(c.businesses) = 0` : sql``;
  return sql`select c.id, c.name, least(c.created_at, coalesce((select min(d.created_at) from deals d where d.contact_id = c.id and d.business in ${biz}), c.created_at)) as at
      from contacts c
      where exists (select 1 from jsonb_array_elements_text(c.businesses) b(x) where b.x in ${biz})
         or exists (select 1 from deals d where d.contact_id = c.id and d.business in ${biz})
         or exists (select 1 from conversations v0 where v0.contact_id = c.id and v0.business in ${biz})
         ${unowned}`;
}

/**
 * SQL list of ids of the new people between two instants (for `where conversations.contact_id in (...)`): first seen in the period
 * OR sent an advertising form (a deal with source `meta_lead`) in the period, even if the person was in the CRM before. One id once.
 * «Заявки из форм Meta» on /ads and «Новые заявки» on «Сегодня» read the same people.
 */
export function newPeopleIdsBetween(biz: Business[], from: Date, to: Date): SQL {
  return sql`(select f.id from (${firstSeenSql(biz)}) f where f.at >= ${from.toISOString()}::timestamptz and f.at < ${to.toISOString()}::timestamptz
    union select d.contact_id from deals d where d.source = 'meta_lead' and d.business in ${biz} and d.contact_id is not null
      and d.created_at >= ${from.toISOString()}::timestamptz and d.created_at < ${to.toISOString()}::timestamptz)`;
}

/** SQL list of ids of the new people of the range. */
export function newPeopleIdsSql(biz: Business[], range: NumRange): SQL {
  const { from, to } = rangeBounds(range);
  return newPeopleIdsBetween(biz, from, to);
}

async function newPeople(biz: Business[], range: NumRange): Promise<{ n: number; unanswered: number }> {
  if (!biz.length) return { n: 0, unanswered: 0 };
  const rows = (await db().execute(sql`
    select count(*)::int as n,
      count(*) filter (where exists (select 1 from conversations v where v.contact_id = f.id and v.business in ${biz} and v.status = 'open' and v.unread > 0))::int as unanswered
    from (select id from ${newPeopleIdsSql(biz, range)} ids(id)) f`)) as unknown as { n: number; unanswered: number }[];
  return { n: rows[0]?.n ?? 0, unanswered: rows[0]?.unanswered ?? 0 };
}

/** The new people themselves (for a diagnostic list and for tests): the same set `crmLeads` counts. */
export async function newPeopleList(scope: AdsScope, range: NumRange): Promise<{ id: string; name: string; at: Date; channels: string[] }[]> {
  if (!scope.biz.length) return [];
  const { from, to } = rangeBounds(range);
  const rows = (await db().execute(sql`
    select f.id, f.name, f.at,
      coalesce((select array_agg(distinct v.channel::text) from conversations v where v.contact_id = f.id and v.business in ${scope.biz}), '{}') as channels
    from (${firstSeenSql(scope.biz)}) f
    where f.id in ${newPeopleIdsBetween(scope.biz, from, to)}
    order by f.at desc`)) as unknown as { id: string; name: string; at: Date | string; channels: string[] }[];
  return rows.map((r) => ({ id: r.id, name: r.name, at: new Date(r.at), channels: r.channels }));
}

export type CrmLeads = Num & { unanswered?: number };

export async function crmLeads(scope: AdsScope, range: NumRange, opts: { fromAds?: boolean } = {}): Promise<CrmLeads> {
  const key = scopeKey(scope);
  if (opts.fromAds) {
    return { value: await adLeadDeals(scope.biz, range), unit: "count", period: periodOf(range), source: t("numbers.leads.adDeals"), scope: key };
  }
  const p = await newPeople(scope.biz, range);
  return { value: p.n, unit: "count", period: periodOf(range), source: t("numbers.leads.newClients"), scope: key, unanswered: p.unanswered };
}

export type PlatformResults = { meta: Num; google: Num };

/** Meta and Google results, apart. There is deliberately NO total: `meta.value + google.value` is not a measure. */
export async function platformResults(scope: AdsScope, range: NumRange): Promise<PlatformResults> {
  const key = scopeKey(scope);
  const [meta, google, last] = await Promise.all([adsTotals(scope, range.from, range.to, "meta"), adsTotals(scope, range.from, range.to, "google"), adsLastDay(scope)]);
  return {
    meta: { value: meta.leads, unit: "count", period: periodOf(range), source: t("numbers.leads.meta"), scope: `${key}:meta`, asOf: last.lastDay ?? undefined },
    google: { value: google.leads, unit: "count", period: periodOf(range), source: t("numbers.leads.google"), scope: `${key}:google`, asOf: last.lastDay ?? undefined, caveat: t("numbers.leads.googleCaveat") },
  };
}
