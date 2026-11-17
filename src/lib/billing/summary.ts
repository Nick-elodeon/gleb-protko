/**
 * «Сводка месяца» (wave 5C): выставлено, оплачено, расходы — суммы из данных (счета, журнал платежей, расходы), не оценки.
 * No profit and no P&L: that is wave 6 (statement matching, cash/accrual, month close).
 */
import { and, eq, gte, lt, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import { toCents } from "../money";
import { monthBounds } from "../finance";
import { ymd } from "../time";

export type MonthSummary = {
  month: string;
  /** Issued invoices of the month (credit notes subtract), cents, and how many documents. */
  invoicedCents: number; invoicedCount: number;
  /** Payments of the month attached to invoices / all payments of the journal (net of refunds). */
  paidOnInvoicesCents: number; receivedCents: number;
  /** Unpaid part of live invoices (all time) and the overdue part of it. */
  outstandingCents: number; overdueCents: number; overdueCount: number;
  /** Confirmed expenses of the month, of which VAT; drafts and expenses waiting for a decision are counted separately. */
  expensesCents: number; expensesVatCents: number; expensesCount: number; draftCount: number; needsApprovalCount: number;
};

export async function monthSummary(monthKey: string | undefined, business?: Business, now = new Date()): Promise<MonthSummary> {
  const { month, from, to } = monthBounds(monthKey, now);
  const fromD = ymd(from), toD = ymd(to);
  const i = schema.invoices, e = schema.expenses, p = schema.payments;
  const bi = business ? eq(i.business, business) : undefined;
  const be = business ? eq(e.business, business) : undefined;
  const bp = business ? eq(p.business, business) : undefined;
  const today = ymd(now);

  const [inv] = await db().select({ s: sql<string>`coalesce(sum(${i.totalCents}), 0)`, n: sql<number>`count(*)::int` }).from(i)
    .where(and(bi, sql`${i.status} <> 'draft'`, sql`${i.issueDate} >= ${fromD}::date`, sql`${i.issueDate} < ${toD}::date`));
  const [pi] = await db().select({ s: sql<string>`coalesce(sum(${p.amount}), 0)` }).from(p)
    .where(and(bp, sql`${p.invoiceId} is not null`, sql`${p.voidedAt} is null`, gte(p.paidAt, from), lt(p.paidAt, to)));
  const [pr] = await db().select({ s: sql<string>`coalesce(sum(${p.amount}), 0)` }).from(p)
    .where(and(bp, sql`${p.voidedAt} is null`, gte(p.paidAt, from), lt(p.paidAt, to)));
  const [out] = await db().select({
    s: sql<string>`coalesce(sum(${i.totalCents} - ${i.paidCents}), 0)`,
    od: sql<string>`coalesce(sum(case when ${i.dueDate} < ${today}::date then ${i.totalCents} - ${i.paidCents} else 0 end), 0)`,
    odn: sql<number>`count(*) filter (where ${i.dueDate} < ${today}::date)::int`,
  }).from(i).where(and(bi, eq(i.kind, "invoice"), sql`${i.status} in ('issued','partial')`));
  const day = sql`coalesce(${e.spentOn}, (${e.createdAt} at time zone 'Europe/Riga')::date)`;
  const [ex] = await db().select({ s: sql<string>`coalesce(sum(${e.amountCents}), 0)`, v: sql<string>`coalesce(sum(${e.vatCents}), 0)`, n: sql<number>`count(*)::int` }).from(e)
    .where(and(be, eq(e.status, "confirmed"), sql`${day} >= ${fromD}::date`, sql`${day} < ${toD}::date`));
  const [pend] = await db().select({
    d: sql<number>`count(*) filter (where ${e.status} = 'draft')::int`, a: sql<number>`count(*) filter (where ${e.status} = 'needs_approval')::int`,
  }).from(e).where(be);
  return {
    month, invoicedCents: Number(inv.s), invoicedCount: inv.n, paidOnInvoicesCents: toCents(pi.s), receivedCents: toCents(pr.s),
    outstandingCents: Number(out.s), overdueCents: Number(out.od), overdueCount: out.odn,
    expensesCents: Number(ex.s), expensesVatCents: Number(ex.v), expensesCount: ex.n, draftCount: pend.d, needsApprovalCount: pend.a,
  };
}
