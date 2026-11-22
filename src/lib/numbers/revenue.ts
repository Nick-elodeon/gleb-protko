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
import { t } from "@/i18n";
import { altegioConfigured } from "../altegio/creds";

const bizKey = (biz: Business[]) => [...biz].sort().join("+") || "none";
const BIZ_RU: Record<Business, string> = { polar: "Polar", homestory: "HomeStory" };

export type Received = Num & { parts: Num[]; /** No source of revenue at all (no payments, no paid invoices or orders, no Altegio): `value` is null. */ noSource?: boolean };

/** Where revenue could come from. `any=false` means «оплаты не подключены»: a 0 there is not a real 0, so the screens print «нет данных». */
export type RevenueSources = { payments: boolean; invoices: boolean; orders: boolean; altegio: boolean; any: boolean };

/**
 * Is there ANY source of revenue for these businesses up to the end of the period: a payment in the journal (not voided), a paid invoice, a HomeStory
 * order with money on it, or (Polar) a connected Altegio. Not limited to the start of the period: a journal that is used but empty this month is a real 0.
 */
export async function revenueSources(biz: Business[], until?: Date, opts: { altegio?: boolean } = {}): Promise<RevenueSources> {
  if (!biz.length) return { payments: false, invoices: false, orders: false, altegio: false, any: false };
  const p = schema.payments, inv = schema.invoices, o = schema.orders, bk = schema.bookings;
  const ex = async (q: Promise<unknown[]>) => (await q).length > 0;
  const polar = biz.includes("polar"), hs = biz.includes("homestory");
  const altegioOn = polar && (opts.altegio ?? await altegioConfigured());
  const [payments, invoices, orders, altegioRows] = await Promise.all([
    ex(db().select({ x: sql`1` }).from(p).where(and(inArray(p.business, biz), until ? lt(p.paidAt, until) : undefined, sql`${p.voidedAt} is null`)).limit(1)),
    ex(db().select({ x: sql`1` }).from(inv).where(and(inArray(inv.business, biz), inArray(inv.status, ["paid", "partial"]))).limit(1)),
    hs ? ex(db().select({ x: sql`1` }).from(o).where(and(until ? lt(o.createdAt, until) : undefined, sql`(${o.paid} > 0 or ${o.prepaid} > 0)`)).limit(1)) : Promise.resolve(false),
    polar && !altegioOn ? ex(db().select({ x: sql`1` }).from(bk).where(and(eq(bk.origin, "altegio"), until ? lt(bk.startsAt, until) : undefined)).limit(1)) : Promise.resolve(false),
  ]);
  const altegio = altegioOn || altegioRows;
  return { payments, invoices, orders, altegio, any: payments || invoices || orders || altegio };
}

/** The words under «нет данных»: what to do. Altegio is named only when Polar is in the scope. */
export const noSourceHint = (biz: Business[]): string => (biz.includes("polar") ? t("numbers.revenue.noSourceHint") : t("numbers.revenue.noSourceHintHs"));
/** Where the owner fixes it: Polar → the connections in «Настройки» (Altegio), HomeStory → the invoices. */
export const noSourceHref = (biz: Business[]): string => (biz.includes("polar") ? "/settings" : "/finance/invoices");

/** Money that came in: payments of the journal, per business (parts) and in total. Altegio estimate is NOT inside. No source at all → `value: null`. */
export async function received(biz: Business[], range: NumRange): Promise<Received> {
  const { from, to } = rangeBounds(range);
  const [per, src] = await Promise.all([
    Promise.all(biz.map(async (b) => ({ b, r: await bizRevenue(b, from, to), src: await revenueSources([b], to) }))),
    revenueSources(biz, to),
  ]);
  const parts: Num[] = per.map(({ b, r, src: s }) => ({
    value: s.any ? r.paymentsCents : null, unit: "eur", period: periodOf(range), source: t("numbers.revenue.part", { biz: BIZ_RU[b] }), scope: b,
    ...(s.any ? {} : { reason: t("numbers.revenue.noSource") }),
  }));
  const base = { unit: "eur" as const, period: periodOf(range), source: t("numbers.revenue.total"), scope: bizKey(biz), parts };
  if (!src.any) return { ...base, value: null, noSource: true, reason: t("numbers.revenue.noSource"), caveat: noSourceHint(biz) };
  return { ...base, value: per.reduce((a, x) => a + x.r.paymentsCents, 0) };
}

/** Polar: visits of Altegio that were attended and have no payment, by the price of the booking. An ESTIMATE, shown apart, never in `received`. */
export async function altegioUnpaidEstimate(biz: Business[], range: NumRange): Promise<Num> {
  const { from, to } = rangeBounds(range);
  const scope = bizKey(biz.filter((b) => b === "polar"));
  const cents = biz.includes("polar") ? (await bizRevenue("polar", from, to)).altegioCents : 0;
  return {
    value: cents, unit: "eur", period: periodOf(range), source: t("numbers.revenue.altegio"), scope,
    caveat: t("numbers.revenue.altegioCaveat"),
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
  return { value: cents, unit: "eur", period: periodOf(range), source: t("numbers.revenue.net"), scope: bizKey(biz) };
}
