import { eq, sql } from "drizzle-orm";
import { db, schema } from "../db";
import { centsToDecimal, toCents } from "../money";

type DB = ReturnType<typeof db>;
export type Exec = DB | Parameters<Parameters<DB["transaction"]>[0]>[0];

/**
 * The one place that computes visits / last visit / lifetime value of a contact.
 *  - visits, lastVisitAt: attended bookings of any origin;
 *  - ltv = recorded payments (not voided, all businesses; refunds are negative)
 *        + Altegio bookings that were attended and have NO payment linked to them (no double count).
 * Manual bookings never contribute their own `amount`: money for them exists only as payments.
 */
export async function recomputeContactStats(contactId: string, ex: Exec = db()): Promise<{ visits: number; lastVisitAt: Date | null; ltvCents: number }> {
  const b = schema.bookings;
  const [v] = await ex.select({
    visits: sql<number>`count(*) filter (where ${b.status} = 'attended')::int`,
    last: sql<Date | null>`max(${b.startsAt}) filter (where ${b.status} = 'attended')`,
    altegio: sql<string>`coalesce(sum(${b.amount}) filter (where ${b.status} = 'attended' and ${b.origin} = 'altegio'
      and not exists (select 1 from payments p where p.booking_id = bookings.id and p.voided_at is null)), 0)::text`,
  }).from(b).where(eq(b.contactId, contactId));
  const [p] = await ex.select({ sum: sql<string>`coalesce(sum(${schema.payments.amount}) filter (where ${schema.payments.voidedAt} is null), 0)::text` })
    .from(schema.payments).where(eq(schema.payments.contactId, contactId));
  const ltvCents = toCents(v.altegio) + toCents(p.sum);
  const lastVisitAt = v.last ? new Date(v.last) : null;
  await ex.update(schema.contacts).set({ visits: v.visits, lastVisitAt, ltv: centsToDecimal(ltvCents) }).where(eq(schema.contacts.id, contactId));
  return { visits: v.visits, lastVisitAt, ltvCents };
}

/** Paid / prepaid of an order, derived from the payments journal. */
export async function recomputeOrderPaid(orderId: string, ex: Exec = db()): Promise<{ paidCents: number; prepaidCents: number }> {
  const p = schema.payments;
  const [r] = await ex.select({
    paid: sql<string>`coalesce(sum(${p.amount}), 0)::text`,
    prepaid: sql<string>`coalesce(sum(${p.amount}) filter (where ${p.kind} = 'prepay'), 0)::text`,
  }).from(p).where(sql`${p.orderId} = ${orderId} and ${p.voidedAt} is null`);
  const paidCents = toCents(r.paid), prepaidCents = toCents(r.prepaid);
  await ex.update(schema.orders).set({ paid: centsToDecimal(paidCents), prepaid: centsToDecimal(prepaidCents) }).where(eq(schema.orders.id, orderId));
  return { paidCents, prepaidCents };
}
