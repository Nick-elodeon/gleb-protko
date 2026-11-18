/**
 * «Путь до денег» from the CRM (M1-4, M1-8; 1.4а: CRM is the truth for money). Until touchpoints exist (M0-6 / M6) an advertising lead is a deal with
 * `source = meta_lead` or a filled `campaign`. Revenue is NET of PVN with the P&L rule (a payment that settles an invoice counts
 * `amount × invoice net / invoice total`; refunds are negative), from `payments` only: `bookings.amount` is never added to it (no double count).
 * No session here: callers check the rights (`ads.read`) and the business scope before.
 */
import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import { roundDiv, toCents } from "../money";
import { TZ } from "../time";
import { dayShift } from "./period";

const dayStart = (d: string) => fromZonedTime(`${d}T00:00:00`, TZ);
/** Contacts whose advertising lead is younger than this stay «рекламные» for the cash view. */
export const AD_LOOKBACK_DAYS = 90;

const adDeal = () => sql`(${schema.deals.source} = 'meta_lead' or ${schema.deals.campaign} is not null)`;

export type CrmFunnel = {
  /** New advertising leads (deals) created in the period. */
  leads: number;
  /** Polar: clients with a booking in the period; HomeStory: clients with a measure in the period (from the advertising contacts). */
  results: number;
  /** Clients of the advertising contacts who paid in the period (net sum > 0). */
  paid: number;
  /** Net of PVN, cents. */
  revenueCents: number;
};
export const emptyFunnel = (): CrmFunnel => ({ leads: 0, results: 0, paid: 0, revenueCents: 0 });

/** Advertising leads per Riga day (for the trend chart). */
export async function adLeadsByDay(business: Business, from: string, to: string): Promise<Map<string, number>> {
  const D = schema.deals;
  const day = sql<string>`((${D.createdAt}) at time zone 'Europe/Riga')::date::text`;
  const rows = await db().select({ day, n: sql<number>`count(*)::int` }).from(D)
    .where(and(eq(D.business, business), adDeal(), gte(D.createdAt, dayStart(from)), lt(D.createdAt, dayStart(dayShift(to, 1))))).groupBy(day);
  return new Map(rows.map((r) => [r.day, r.n]));
}

export async function adContactIds(business: Business, from: string, to: string, lookback = AD_LOOKBACK_DAYS): Promise<string[]> {
  const D = schema.deals;
  const rows = await db().selectDistinct({ id: D.contactId }).from(D)
    .where(and(eq(D.business, business), adDeal(), gte(D.createdAt, dayStart(dayShift(from, -lookback))), lt(D.createdAt, dayStart(dayShift(to, 1)))));
  return rows.map((r) => r.id);
}

export type NetPayment = { contactId: string; netCents: number; paidDay: string };
/** Net-of-PVN payments (not voided) of the contacts in a period. */
export async function netPayments(business: Business, from: string, to: string, contactIds: string[]): Promise<NetPayment[]> {
  if (!contactIds.length) return [];
  const p = schema.payments, inv = schema.invoices;
  const paidDay = sql<string>`((${p.paidAt}) at time zone 'Europe/Riga')::date::text`;
  const rows = await db().select({ contactId: p.contactId, amount: p.amount, iNet: inv.netCents, iTotal: inv.totalCents, paidDay })
    .from(p).leftJoin(inv, eq(inv.id, p.invoiceId))
    .where(and(eq(p.business, business), inArray(p.contactId, contactIds), sql`${p.voidedAt} is null`, gte(p.paidAt, dayStart(from)), lt(p.paidAt, dayStart(dayShift(to, 1)))));
  return rows.map((r) => {
    const gross = toCents(r.amount);
    const net = r.iTotal ? roundDiv(gross * (r.iNet ?? 0), r.iTotal) : gross;
    return { contactId: r.contactId, netCents: net, paidDay: r.paidDay };
  });
}

export function paidAndRevenue(rows: NetPayment[]): { paid: number; revenueCents: number } {
  const byContact = new Map<string, number>();
  for (const r of rows) byContact.set(r.contactId, (byContact.get(r.contactId) ?? 0) + r.netCents);
  return { paid: [...byContact.values()].filter((v) => v > 0).length, revenueCents: [...byContact.values()].reduce((a, b) => a + b, 0) };
}

async function resultsCount(business: Business, from: string, to: string, ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  if (business === "polar") {
    const b = schema.bookings;
    const [r] = await db().select({ n: sql<number>`count(distinct ${b.contactId})::int` }).from(b)
      .where(and(inArray(b.contactId, ids), inArray(b.status, ["booked", "attended"]), gte(b.startsAt, dayStart(from)), lt(b.startsAt, dayStart(dayShift(to, 1)))));
    return r?.n ?? 0;
  }
  const o = schema.orders;
  const [r] = await db().select({ n: sql<number>`count(distinct ${o.contactId})::int` }).from(o)
    .where(and(inArray(o.contactId, ids), sql`${o.measureAt} is not null`, gte(o.measureAt, dayStart(from)), lt(o.measureAt, dayStart(dayShift(to, 1)))));
  return r?.n ?? 0;
}

export async function crmFunnel(business: Business, from: string, to: string): Promise<CrmFunnel> {
  const D = schema.deals;
  const [[l], ids] = await Promise.all([
    db().select({ n: sql<number>`count(*)::int` }).from(D).where(and(eq(D.business, business), adDeal(), gte(D.createdAt, dayStart(from)), lt(D.createdAt, dayStart(dayShift(to, 1))))),
    adContactIds(business, from, to),
  ]);
  const [results, pays] = await Promise.all([resultsCount(business, from, to, ids), netPayments(business, from, to, ids)]);
  return { leads: l?.n ?? 0, results, ...paidAndRevenue(pays) };
}

/** Net revenue of NEW clients (contacts created in the period) of a business: the numerator of MER (`10` §1.1, §4.1 block 2). */
export async function newClientRevenue(business: Business, from: string, to: string): Promise<{ clients: number; paid: number; revenueCents: number }> {
  const c = schema.contacts;
  const rows = await db().select({ id: c.id }).from(c)
    .where(and(sql`${c.businesses} ? ${business}`, gte(c.createdAt, dayStart(from)), lt(c.createdAt, dayStart(dayShift(to, 1)))));
  const ids = rows.map((r) => r.id);
  return { clients: ids.length, ...paidAndRevenue(await netPayments(business, from, to, ids)) };
}
