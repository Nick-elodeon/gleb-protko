/**
 * «Получено» (деньги) и «Выручка без PVN». `received` is the payment journal ONLY (not voided, refunds minus, with PVN). Polar's attended
 * Altegio visits without a payment are NOT money: they are a separate line `altegioUnpaidEstimate` («оценка по прайсу», B-received).
 */
import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import { bizRevenue } from "../overview";
import { toCents } from "../money";
import { rangeBounds, type NumRange } from "./period";
import { periodOf, type Num } from "./types";

const bizKey = (biz: Business[]) => [...biz].sort().join("+") || "none";
const BIZ_RU: Record<Business, string> = { polar: "Polar", homestory: "HomeStory" };

export type Received = Num & { parts: Num[] };

/** Money that came in: payments of the journal, per business (parts) and in total. Altegio estimate is NOT inside. */
export async function received(biz: Business[], range: NumRange): Promise<Received> {
  const { from, to } = rangeBounds(range);
  const per = await Promise.all(biz.map(async (b) => ({ b, r: await bizRevenue(b, from, to) })));
  const parts: Num[] = per.map(({ b, r }) => ({ value: r.paymentsCents, unit: "eur", period: periodOf(range), source: `платежи в журнале, ${BIZ_RU[b]}`, scope: b }));
  return { value: per.reduce((a, x) => a + x.r.paymentsCents, 0), unit: "eur", period: periodOf(range), source: "платежи в журнале, с PVN", scope: bizKey(biz), parts };
}

/** Polar: visits of Altegio that were attended and have no payment, by the price of the booking. An ESTIMATE, shown apart, never in `received`. */
export async function altegioUnpaidEstimate(biz: Business[], range: NumRange): Promise<Num> {
  const { from, to } = rangeBounds(range);
  const scope = bizKey(biz.filter((b) => b === "polar"));
  const cents = biz.includes("polar") ? (await bizRevenue("polar", from, to)).altegioCents : 0;
  return {
    value: cents, unit: "eur", period: periodOf(range), source: "визиты Altegio без внесённой оплаты, оценка по прайсу записи", scope,
    caveat: "Это не поступления: визит состоялся, но оплаты в журнале нет.",
  };
}

/** The same payments WITHOUT PVN (a payment that settles an invoice counts `amount × net / total`; a payment without an invoice as is). For the P&L and the report. */
export async function revenueNet(biz: Business[], range: NumRange): Promise<Num> {
  const { from, to } = rangeBounds(range);
  const p = schema.payments, inv = schema.invoices;
  let cents = 0;
  if (biz.length) {
    const [r] = await db().select({
      s: sql<string>`coalesce(sum(case when ${inv.totalCents} > 0 then round(${p.amount} * 100 * ${inv.netCents}::numeric / ${inv.totalCents}) else round(${p.amount} * 100) end), 0)::text`,
    }).from(p).leftJoin(inv, eq(inv.id, p.invoiceId)).where(and(inArray(p.business, biz), gte(p.paidAt, from), lt(p.paidAt, to), sql`${p.voidedAt} is null`));
    cents = toCents(Number(r?.s ?? 0) / 100);
  }
  return { value: cents, unit: "eur", period: periodOf(range), source: "платежи в журнале, без PVN", scope: bizKey(biz) };
}
