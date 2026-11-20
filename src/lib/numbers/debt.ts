/**
 * «Нам должны» (03-spec §5.2): ONE function, `owed(biz, today)`. Everything a client still owes, each euro once:
 *  - an ORDER (HomeStory) not cancelled: `total − paid`, where `paid` is the payment journal of the order (`payments.order_id`). A payment that settles an
 *    invoice of the order carries the order id too, so an invoice LINKED to an order never adds a second time: the order already holds it;
 *  - an INVOICE without an order (any business): issued or partly paid, `total + credit notes − payments of the journal` (`payments.invoice_id`,
 *    not the cached `paid_cents`), shown as owed only while the invoice is alive.
 * `readyCents`: part of it whose order is already ready / delivered; `overdueCents`: invoices past their due date; `lateCents` = both together (an item once).
 * `receivables()` (metric `money.debt`), «Сегодня», /finance, the report and the digest all read this function: one number, one caption.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import { toCents } from "../money";
import { atDay, type Num } from "./types";
import { clientsOwePhrase } from "./phrases";

export type OwedItem = {
  kind: "order" | "invoice"; id: string; /** «№12» or the invoice number. */ number: string; business: Business;
  contactId: string; name: string; phone: string | null; language: string;
  totalCents: number; paidCents: number; debtCents: number;
  /** Order only: the stage and whether the work is done («заказ готов»). */
  stage: string | null; ready: boolean; ageDays: number;
  dueDate: string | null; overdue: boolean;
  href: string;
};

/** What every screen needs: the number, its parts, the late share and the count of lines (orders and invoices). */
export type Owed = Num & { parts: Num[]; lateCents: number; orders: number };
/** What `owed()` returns: the lines themselves and the counts with their words. */
export type OwedFull = Owed & {
  items: OwedItem[];
  /** Different people who owe, orders and invoices among the items (`orders` of `Owed` = orders only). */
  clients: number; invoices: number;
  readyCents: number; overdueCents: number;
  /** «2 клиента должны». */
  phrase: string;
};

const BIZ_RU: Record<Business, string> = { polar: "Polar", homestory: "HomeStory" };
const bizKey = (biz: Business[]) => [...biz].sort().join("+") || "none";

export async function owedItems(biz: Business[], today: string, now = new Date()): Promise<OwedItem[]> {
  if (!biz.length) return [];
  const items: OwedItem[] = [];
  if (biz.includes("homestory")) {
    const o = schema.orders, c = schema.contacts;
    const rows = await db().select({ o, name: c.name, phone: c.phone, lang: c.language }).from(o).innerJoin(c, eq(c.id, o.contactId))
      .where(and(sql`${o.stage} <> 'cancelled'`, sql`${o.total} > ${o.paid}`));
    for (const { o: x, name, phone, lang } of rows) {
      const total = toCents(x.total), paid = toCents(x.paid);
      if (total - paid <= 0) continue;
      items.push({
        kind: "order", id: x.id, number: `№${x.number}`, business: "homestory", contactId: x.contactId, name, phone, language: lang,
        totalCents: total, paidCents: paid, debtCents: total - paid, stage: x.stage, ready: ["ready", "delivery", "done"].includes(x.stage),
        ageDays: Math.floor((now.getTime() - x.createdAt.getTime()) / 86_400_000), dueDate: null, overdue: false, href: `/orders/${x.id}`,
      });
    }
  }
  const i = schema.invoices, c = schema.contacts;
  const inv = await db().select({
    i, name: c.name, phone: c.phone, lang: c.language,
    credits: sql<string>`coalesce((select sum(cr.total_cents) from invoices cr where cr.reverses_id = ${i.id} and cr.kind = 'credit'), 0)`,
    paid: sql<string>`coalesce((select sum(round(pp.amount * 100)) from payments pp where pp.invoice_id = ${i.id} and pp.voided_at is null), 0)`,
  }).from(i).leftJoin(c, eq(c.id, i.contactId))
    .where(and(inArray(i.business, biz), eq(i.kind, "invoice"), inArray(i.status, ["issued", "partial"]), sql`${i.orderId} is null`));
  for (const r of inv) {
    const paid = Number(r.paid), out = r.i.totalCents + Number(r.credits) - paid;
    if (out <= 0) continue;
    items.push({
      kind: "invoice", id: r.i.id, number: r.i.number ?? "счёт", business: r.i.business, contactId: r.i.contactId, name: r.name ?? r.i.buyer.name, phone: r.phone ?? null, language: r.lang ?? "ru",
      totalCents: r.i.totalCents, paidCents: paid, debtCents: out, stage: null, ready: false,
      ageDays: Math.floor((now.getTime() - r.i.createdAt.getTime()) / 86_400_000), dueDate: r.i.dueDate, overdue: !!r.i.dueDate && r.i.dueDate < today, href: `/finance/invoices/${r.i.id}`,
    });
  }
  return items.sort((a, b) => Number(b.ready || b.overdue) - Number(a.ready || a.overdue) || b.debtCents - a.debtCents);
}

export async function owed(biz: Business[], today: string, now = new Date()): Promise<OwedFull> {
  const items = await owedItems(biz, today, now);
  const sumOf = (xs: OwedItem[]) => xs.reduce((a, x) => a + x.debtCents, 0);
  const total = sumOf(items);
  const per = [...biz].sort().map((b) => ({ b, cents: sumOf(items.filter((x) => x.business === b)) }));
  const parts: Num[] = per.map(({ b, cents }) => ({ value: cents, unit: "eur", period: atDay(today), source: `заказы и счета ${BIZ_RU[b]}`, scope: b }));
  const clients = new Set(items.map((x) => x.contactId)).size;
  return {
    value: total, unit: "eur", period: atDay(today),
    source: per.length ? `заказы и счета: ${per.map((p) => `${BIZ_RU[p.b]} ${(p.cents / 100).toLocaleString("ru-RU", { maximumFractionDigits: 2 })} €`).join(", ")}` : "заказы и счета", scope: bizKey(biz), parts, items,
    clients, orders: items.filter((x) => x.kind === "order").length, invoices: items.filter((x) => x.kind === "invoice").length,
    readyCents: sumOf(items.filter((x) => x.ready)), overdueCents: sumOf(items.filter((x) => x.overdue)), lateCents: sumOf(items.filter((x) => x.ready || x.overdue)),
    phrase: clientsOwePhrase(clients),
    caveat: "Остаток по заказам HomeStory (счёт заказа не прибавляется второй раз) и по счетам без заказа. Просрочено: заказ готов, а денег нет, или срок счёта прошёл.",
  };
}

/** Old name, kept for callers that were not moved yet: the same function. */
export const owedV1 = owed;
