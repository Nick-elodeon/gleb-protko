/**
 * P&L («Деньги → Отчёт»). Numbers are counted by code only (no AI), in integer cents, from the documents:
 *
 *  Cash (default)  revenue = payments of the journal (not cancelled) by the Riga day of payment; the VAT share of a payment that
 *                  settles an invoice is split off proportionally (payment × invoice net / invoice total); a payment without an
 *                  invoice has no VAT split (shown separately). Expenses = confirmed expenses by expense date, without VAT.
 *  Accrual         revenue = issued invoices and credit notes by issue date, without VAT (cancelled originals stay with their credit
 *                  note, so the period of the original keeps its figure) + completed orders (stage «Готово», by completion day) that have
 *                  no invoice at all (gross: no VAT split) + payments that have neither an invoice nor an order (a session paid
 *                  on the spot). Expenses the same as in cash.
 *
 *  PVN is «ориентир для бухгалтера»: output VAT = vat of issued invoices and credit notes by issue date, input VAT = vat of confirmed
 *  expenses by expense date; it is not a declaration. Receivables = issued invoices not yet paid at the end of the period.
 *  Every amount keeps its documents (`docs`); a line's `cents` is exactly the sum of its docs' `cents` (drill-down = total).
 */
import { categoryLabel } from "@/lib/copy/terms";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import { roundDiv, toCents } from "../money";
import { getSetting } from "../settings";
import { ymd } from "../time";
import { lastDay, parsePeriod, type Period } from "./period";
import { AD_PLATFORM_LABEL, adCost, billCost, isPlatformBill, loadAdsInput, platformOf, type AdsInput } from "../numbers/ads-cost";

export type Mode = "cash" | "accrual";
export type BizFilter = Business | "both";
export type DocKind = "payment" | "invoice" | "credit" | "order" | "expense" | "ads";

export type DocRef = {
  kind: DocKind; id: string; label: string; date: string; party: string; href: string;
  /** What this document contributes to the line it sits under (net of VAT where the document has VAT). */
  cents: number;
  /** The document's own total (a payment's amount, an invoice's total, an expense's amount). */
  grossCents: number;
  vatCents: number;
  business: Business | null;
  note?: string;
};
export type Line = { key: string; label: string; cents: number; docs: DocRef[] };
export type VatRate = { rate: number; baseCents: number; vatCents: number; docs: number };

export type Receivables = {
  asOf: string; totalCents: number; overdueCents: number;
  docs: (DocRef & { dueDate: string | null; overdue: boolean; outstandingCents: number })[];
};

/**
 * Ad money inside the expenses (B4/B7). `cents` is what it costs under the VAT policy: `netCents` (cabinet spend, or a platform bill without VAT) plus
 * `vatCents` when VAT is not refundable. `source`: the cabinets, a platform bill of the business, or both for different months/platforms (never the same euro twice).
 */
export type AdsReport = {
  cents: number; netCents: number; vatCents: number;
  source: "none" | "cabinet" | "bill" | "mixed";
  refundable: boolean; vatAssumed: boolean;
  /** Cabinets bound to no business: only in the view of both businesses. */
  unassignedCents: number;
  /** Last day the cabinets are synced for. */
  asOf: string | null;
  /** Bills of the platform that replaced the cabinet for a month, and shared bills that did not (shown as a control). */
  billsUsed: DocRef[]; sharedBills: DocRef[];
};

export type PnlReport = {
  period: string; periodLabel: string; mode: Mode; business: BizFilter;
  revenue: { lines: Line[]; totalCents: number; /** The part counted without an invoice: its VAT is not split. */ withoutVatSplitCents: number; };
  /** `totalCents` includes the ad line (`ads.cents`): profit = revenue − expenses, ads inside. */
  expenses: { lines: Line[]; totalCents: number; adsCents: number };
  ads: AdsReport;
  /** Expenses of no business (shared): left out of a single-business view, shown here so nothing is hidden. */
  sharedExpenses: { cents: number; docs: DocRef[] } | null;
  resultCents: number;
  vat: {
    outputCents: number; inputCents: number; balanceCents: number; outputRates: VatRate[]; inputRates: VatRate[];
    outputDocs: DocRef[]; inputDocs: DocRef[];
  };
  /** Cash only: VAT inside the payments that settle invoices (already left out of the revenue). */
  vatInPaymentsCents: number;
  receivables: Receivables;
};

export type PnlComparison = { current: PnlReport; previous: PnlReport; prevLabel: string };

// ------------------------------------------------------------------ raw rows (what the loader reads)

export type RawPayment = {
  id: string; paidDay: string; business: Business; amountCents: number; kind: string; note: string; contactId: string; party: string;
  orderId: string | null; orderNumber: number | null; orderKind: "cleaning" | "sewing" | null; bookingId: string | null; passId: string | null;
  invoice: { id: string; number: string | null; netCents: number; totalCents: number; orderKind: "cleaning" | "sewing" | null; business: Business } | null;
};
export type RawInvoice = {
  id: string; kind: "invoice" | "credit"; number: string | null; issueDay: string; business: Business; party: string; netCents: number; vatCents: number; totalCents: number;
  vat: { mode: string; rate: number }; orderKind: "cleaning" | "sewing" | null; status: string;
};
export type RawOrder = { id: string; number: number; completedDay: string; totalCents: number; kind: "cleaning" | "sewing"; party: string };
export type RawExpense = { id: string; spentOn: string; business: Business | null; amountCents: number; vatCents: number; supplier: string; category: string; note: string; /** The owner marked it as a bill of Meta / Google. */ platformInvoice?: boolean };
export type RawOpenInvoice = {
  id: string; number: string | null; business: Business; party: string; issueDay: string; dueDate: string | null; totalCents: number; creditsCents: number; paidCents: number;
};
export type PnlInput = {
  period: Period; mode: Mode; business: BizFilter; today: string;
  payments: RawPayment[]; invoices: RawInvoice[]; orders: RawOrder[]; expenses: RawExpense[]; open: RawOpenInvoice[];
  categories: { key: string; label: string }[];
  /** Ad money of the cabinets for the months of the period (absent = none). */
  ads?: AdsInput;
};

// ------------------------------------------------------------------ pure assembly

export const REVENUE_CATEGORIES: Record<string, string> = {
  hs_sewing: "HomeStory · Пошив штор", hs_cleaning: "HomeStory · Химчистка", hs_other: "HomeStory · Прочее",
  polar_session: "Polar · Сессии", polar_pass: "Polar · Абонементы", polar_other: "Polar · Прочее",
};
const orderCat = (k: "cleaning" | "sewing" | null | undefined, biz: Business): string =>
  k === "sewing" ? "hs_sewing" : k === "cleaning" ? "hs_cleaning" : biz === "polar" ? "polar_other" : "hs_other";
function paymentCat(p: RawPayment): string {
  if (p.invoice) return orderCat(p.invoice.orderKind, p.invoice.business);
  if (p.orderKind) return orderCat(p.orderKind, "homestory");
  if (p.passId) return "polar_pass";
  if (p.bookingId) return "polar_session";
  return orderCat(null, p.business);
}

const payHref = (p: { orderId: string | null; contactId: string }) => (p.orderId ? `/orders/${p.orderId}` : `/crm/contacts/${p.contactId}`);
const dmy = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const fmtEur = (c: number) => `${(c / 100).toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;

function addTo(map: Map<string, Line>, key: string, label: string, doc: DocRef) {
  const l = map.get(key) ?? { key, label, cents: 0, docs: [] };
  l.cents += doc.cents; l.docs.push(doc); map.set(key, l);
}
const sortLines = (m: Map<string, Line>, order: string[] = []) =>
  [...m.values()].map((l) => ({ ...l, docs: l.docs.sort((a, b) => a.date.localeCompare(b.date) || a.label.localeCompare(b.label)) }))
    .sort((a, b) => (order.indexOf(a.key) + 1 || 99) - (order.indexOf(b.key) + 1 || 99) || b.cents - a.cents);

export function assemblePnl(i: PnlInput): PnlReport {
  const wantBiz = (b: Business | null) => i.business === "both" || b === i.business;
  const rev = new Map<string, Line>();
  let withoutSplit = 0, vatInPayments = 0;

  if (i.mode === "cash") {
    for (const p of i.payments) {
      if (!wantBiz(p.business)) continue;
      let net = p.amountCents;
      if (p.invoice && p.invoice.totalCents !== 0) net = roundDiv(p.amountCents * p.invoice.netCents, p.invoice.totalCents);
      else withoutSplit += net;
      vatInPayments += p.amountCents - net;
      const cat = paymentCat(p);
      addTo(rev, cat, REVENUE_CATEGORIES[cat], {
        kind: "payment", id: p.id, label: `${p.kind === "refund" ? "Возврат" : "Платёж"}${p.invoice?.number ? ` по счёту ${p.invoice.number}` : p.orderNumber ? ` по заказу №${p.orderNumber}` : ""}`,
        date: p.paidDay, party: p.party, href: payHref(p), cents: net, grossCents: p.amountCents, vatCents: p.amountCents - net, business: p.business, note: p.note || undefined,
      });
    }
  } else {
    for (const v of i.invoices) {
      if (!wantBiz(v.business)) continue;
      const cat = orderCat(v.orderKind, v.business);
      addTo(rev, cat, REVENUE_CATEGORIES[cat], {
        kind: v.kind, id: v.id, label: `${v.kind === "credit" ? "Сторно" : "Счёт"} ${v.number ?? ""}`.trim(), date: v.issueDay, party: v.party, href: `/finance/invoices/${v.id}`,
        cents: v.netCents, grossCents: v.totalCents, vatCents: v.vatCents, business: v.business,
      });
    }
    for (const o of i.orders) {
      if (!wantBiz("homestory")) continue;
      withoutSplit += o.totalCents;
      const cat = orderCat(o.kind, "homestory");
      addTo(rev, cat, REVENUE_CATEGORIES[cat], {
        kind: "order", id: o.id, label: `Заказ №${o.number} (без счёта)`, date: o.completedDay, party: o.party, href: `/orders/${o.id}`,
        cents: o.totalCents, grossCents: o.totalCents, vatCents: 0, business: "homestory", note: "PVN не выделен: счёта нет",
      });
    }
    for (const p of i.payments) {
      if (p.invoice || p.orderId || !wantBiz(p.business)) continue; // paid on the spot: no invoice, no order
      withoutSplit += p.amountCents;
      const cat = paymentCat(p);
      addTo(rev, cat, REVENUE_CATEGORIES[cat], {
        kind: "payment", id: p.id, label: `${p.kind === "refund" ? "Возврат" : "Оплата на месте"}`, date: p.paidDay, party: p.party, href: payHref(p),
        cents: p.amountCents, grossCents: p.amountCents, vatCents: 0, business: p.business, note: p.note || undefined,
      });
    }
  }

  // expenses: confirmed, by expense date, without VAT. Bills of the ad platforms are NOT ordinary expenses: they replace the cabinet figure (below).
  const labels = new Map(i.categories.map((c) => [c.key, c.label]));
  const exp = new Map<string, Line>();
  const shared: DocRef[] = [];
  const expDoc = (e: RawExpense): DocRef => ({
    kind: "expense", id: e.id, label: e.supplier || "Расход без поставщика", date: e.spentOn, party: e.supplier, href: `/finance/expenses?open=${e.id}`,
    cents: e.amountCents - e.vatCents, grossCents: e.amountCents, vatCents: e.vatCents, business: e.business, note: e.note || undefined,
  });
  const adsIn: AdsInput = i.ads ?? { rows: [], refundable: false, asOf: null };
  const inScopeExp: RawExpense[] = [];
  const scopeBills: RawExpense[] = [];
  const sharedBills: DocRef[] = [];
  for (const e of i.expenses) {
    if (isPlatformBill({ platformInvoice: e.platformInvoice === true, category: e.category, supplier: e.supplier })) {
      if (e.business === null) sharedBills.push({ ...expDoc(e), cents: billCost(e, adsIn.refundable), note: "общий счёт платформы: не разнесён по бизнесам, в прибыль не входит, реклама взята из кабинетов" });
      else if (wantBiz(e.business)) scopeBills.push(e);
      continue;
    }
    if (e.business === null && i.business !== "both") { shared.push(expDoc(e)); continue; }
    if (!wantBiz(e.business)) continue;
    inScopeExp.push(e);
    addTo(exp, e.category, categoryLabel(e.category, labels.get(e.category)), expDoc(e));
  }

  // ad money: a cabinet row, or the bill of the same business, month and platform when there is one (never both)
  const billed = new Set(scopeBills.map((e) => `${e.spentOn.slice(0, 7)}:${platformOf(e)}:${e.business}`));
  const adDocs: DocRef[] = [];
  let adsNet = 0, adsUnassigned = 0, adsAssumed = false, usedCabinet = false;
  for (const r of adsIn.rows) {
    if (!wantBiz(r.business) || billed.has(`${r.month}:${r.platform}:${r.business}`)) continue;
    const cents = adCost(r, adsIn.refundable);
    adsNet += r.netCents; usedCabinet = true;
    if (r.business === null) adsUnassigned += cents;
    if (!adsIn.refundable && r.vatCents > 0 && r.vatAssumed) adsAssumed = true;
    adDocs.push({
      kind: "ads", id: `ads:${r.month}:${r.platform}:${r.business ?? "none"}`, label: `${AD_PLATFORM_LABEL[r.platform]}: расход кабинета`, date: r.to, party: r.business === null ? "кабинеты без привязки к бизнесу" : "кабинет",
      href: "/marketing", cents, grossCents: r.netCents + r.vatCents, vatCents: adsIn.refundable ? 0 : r.vatCents, business: r.business,
      note: `${dmy(r.from)}–${dmy(r.to)}, без НДС ${fmtEur(r.netCents)}${adsIn.refundable ? ", НДС возвращается" : r.vatCents > 0 ? ` + НДС ${r.vatPct} % ${fmtEur(r.vatCents)}${r.vatAssumed ? " (допущение)" : ""}, не возвращается` : ""}`,
    });
  }
  for (const e of scopeBills) {
    const cents = billCost(e, adsIn.refundable);
    adsNet += e.amountCents - e.vatCents;
    adDocs.push({ ...expDoc(e), label: `Счёт ${AD_PLATFORM_LABEL[platformOf(e)]}: ${e.supplier || "поставщик не указан"}`, cents, note: "счёт платформы вместо данных кабинета за этот месяц" });
  }
  const adsLine: Line | null = adDocs.length ? { key: "ads", label: "Реклама (Meta и Google)", cents: sum(adDocs.map((d) => d.cents)), docs: adDocs.sort((a, b) => a.date.localeCompare(b.date) || a.label.localeCompare(b.label)) } : null;
  if (adsLine) exp.set("ads", adsLine);
  const adsCents = adsLine?.cents ?? 0;
  const adsReport: AdsReport = {
    cents: adsCents, netCents: adsNet, vatCents: adsCents - adsNet, source: !adsLine ? "none" : scopeBills.length && usedCabinet ? "mixed" : scopeBills.length ? "bill" : "cabinet",
    refundable: adsIn.refundable, vatAssumed: adsAssumed, unassignedCents: adsUnassigned, asOf: adsIn.asOf,
    billsUsed: adDocs.filter((d) => d.kind === "expense"), sharedBills,
  };

  // VAT (by document date, from invoices and expenses only)
  const outDocs: DocRef[] = [], inDocs: DocRef[] = [];
  const outRates = new Map<number, VatRate>(), inRates = new Map<number, VatRate>();
  const bump = (m: Map<number, VatRate>, rate: number, base: number, vat: number) => {
    const r = m.get(rate) ?? { rate, baseCents: 0, vatCents: 0, docs: 0 };
    r.baseCents += base; r.vatCents += vat; r.docs++; m.set(rate, r);
  };
  for (const v of i.invoices) {
    if (!wantBiz(v.business)) continue;
    const rate = v.vat.mode === "off" ? 0 : v.vat.rate;
    bump(outRates, rate, v.netCents, v.vatCents);
    outDocs.push({ kind: v.kind, id: v.id, label: `${v.kind === "credit" ? "Сторно" : "Счёт"} ${v.number ?? ""}`.trim(), date: v.issueDay, party: v.party, href: `/finance/invoices/${v.id}`,
      cents: v.vatCents, grossCents: v.totalCents, vatCents: v.vatCents, business: v.business, note: v.vat.mode === "off" ? "без PVN" : `${v.vat.rate} %` });
  }
  for (const e of [...inScopeExp, ...(adsIn.refundable ? scopeBills : [])]) {
    const base = e.amountCents - e.vatCents;
    const rate = e.vatCents > 0 && base > 0 ? Math.round((e.vatCents * 100) / base) : 0;
    bump(inRates, rate, base, e.vatCents);
    inDocs.push({ ...expDoc(e), cents: e.vatCents, note: e.vatCents > 0 ? `ставка расчётная ≈ ${rate} %` : "без PVN" });
  }

  // receivables at the end of the period
  const asOf = i.today < lastDay(i.period) ? i.today : lastDay(i.period);
  const recDocs: Receivables["docs"] = [];
  for (const o of i.open) {
    if (!wantBiz(o.business)) continue;
    const out = o.totalCents + o.creditsCents - o.paidCents;
    if (out <= 0) continue;
    recDocs.push({
      kind: "invoice", id: o.id, label: `Счёт ${o.number ?? ""}`.trim(), date: o.issueDay, party: o.party, href: `/finance/invoices/${o.id}`,
      cents: out, grossCents: o.totalCents, vatCents: 0, business: o.business, dueDate: o.dueDate, overdue: !!o.dueDate && o.dueDate < asOf, outstandingCents: out,
    });
  }
  recDocs.sort((a, b) => Number(b.overdue) - Number(a.overdue) || (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999"));

  const revenueLines = sortLines(rev, Object.keys(REVENUE_CATEGORIES));
  const expenseLines = sortLines(exp, ["ads", ...i.categories.map((c) => c.key)]);
  const revenueTotal = sum(revenueLines.map((l) => l.cents));
  const expenseTotal = sum(expenseLines.map((l) => l.cents));
  const outputCents = sum(outDocs.map((d) => d.cents)), inputCents = sum(inDocs.map((d) => d.cents));
  const byRate = (m: Map<number, VatRate>) => [...m.values()].sort((a, b) => b.rate - a.rate);
  return {
    period: i.period.key, periodLabel: i.period.label, mode: i.mode, business: i.business,
    revenue: { lines: revenueLines, totalCents: revenueTotal, withoutVatSplitCents: withoutSplit },
    expenses: { lines: expenseLines, totalCents: expenseTotal, adsCents },
    ads: adsReport,
    sharedExpenses: i.business !== "both" && shared.length ? { cents: sum(shared.map((d) => d.cents)), docs: shared } : null,
    resultCents: revenueTotal - expenseTotal,
    vat: { outputCents, inputCents, balanceCents: outputCents - inputCents, outputRates: byRate(outRates), inputRates: byRate(inRates), outputDocs: outDocs, inputDocs: inDocs },
    vatInPaymentsCents: i.mode === "cash" ? vatInPayments : 0,
    receivables: { asOf, totalCents: sum(recDocs.map((d) => d.cents)), overdueCents: sum(recDocs.filter((d) => d.overdue).map((d) => d.cents)), docs: recDocs },
  };
}

// ------------------------------------------------------------------ loader

const RIGA = "Europe/Riga";
const day = (col: unknown) => sql`((${col}) at time zone ${RIGA})::date`;

async function load(period: Period, mode: Mode, business: BizFilter, now: Date): Promise<PnlInput> {
  const p = schema.payments, inv = schema.invoices, e = schema.expenses, o = schema.orders, c = schema.contacts;
  const bizP = business === "both" ? undefined : eq(p.business, business);
  const bizI = business === "both" ? undefined : eq(inv.business, business);

  const payRows = await db().select({
    p, party: c.name, ordNum: o.number, ordKind: o.kind,
    iId: inv.id, iNumber: inv.number, iNet: inv.netCents, iTotal: inv.totalCents, iBiz: inv.business, iOrder: inv.orderId,
    paidDay: sql<string>`${day(p.paidAt)}::text`,
  }).from(p).leftJoin(c, eq(c.id, p.contactId)).leftJoin(o, eq(o.id, p.orderId)).leftJoin(inv, eq(inv.id, p.invoiceId))
    .where(and(bizP, sql`${p.voidedAt} is null`, sql`${day(p.paidAt)} >= ${period.from}::date`, sql`${day(p.paidAt)} < ${period.to}::date`));
  const invOrderIds = [...new Set(payRows.map((r) => r.iOrder).filter((x): x is string => !!x))];
  const orderKinds = new Map<string, "cleaning" | "sewing">();
  if (invOrderIds.length) for (const r of await db().select({ id: o.id, kind: o.kind }).from(o).where(inArray(o.id, invOrderIds))) orderKinds.set(r.id, r.kind);
  const payments: RawPayment[] = payRows.map((r) => ({
    id: r.p.id, paidDay: r.paidDay, business: r.p.business, amountCents: toCents(r.p.amount), kind: r.p.kind, note: r.p.note, contactId: r.p.contactId, party: r.party ?? "",
    orderId: r.p.orderId, orderNumber: r.ordNum ?? null, orderKind: r.ordKind ?? null, bookingId: r.p.bookingId, passId: r.p.passId,
    invoice: r.iId ? { id: r.iId, number: r.iNumber, netCents: r.iNet ?? 0, totalCents: r.iTotal ?? 0, orderKind: r.iOrder ? orderKinds.get(r.iOrder) ?? null : null, business: r.iBiz! } : null,
  }));

  const invRows = await db().select({
    i: inv, party: c.name, ordKind: o.kind, issueDay: sql<string>`${inv.issueDate}::text`,
  }).from(inv).leftJoin(c, eq(c.id, inv.contactId)).leftJoin(o, eq(o.id, inv.orderId))
    .where(and(bizI, sql`${inv.status} in ('issued','partial','paid','void')`, sql`${inv.issueDate} >= ${period.from}::date`, sql`${inv.issueDate} < ${period.to}::date`));
  const invoices: RawInvoice[] = invRows.map((r) => ({
    id: r.i.id, kind: r.i.kind, number: r.i.number, issueDay: r.issueDay, business: r.i.business, party: r.party || r.i.buyer.name, netCents: r.i.netCents, vatCents: r.i.vatCents,
    totalCents: r.i.totalCents, vat: r.i.vat, orderKind: r.ordKind ?? null, status: r.i.status,
  }));

  let orders: RawOrder[] = [];
  if (mode === "accrual" && business !== "polar") {
    const rows = await db().select({ o, party: c.name, doneDay: sql<string>`${day(o.completedAt)}::text` }).from(o).leftJoin(c, eq(c.id, o.contactId))
      .where(and(eq(o.stage, "done"), sql`${o.completedAt} is not null`, sql`${day(o.completedAt)} >= ${period.from}::date`, sql`${day(o.completedAt)} < ${period.to}::date`, sql`${o.total} > 0`,
        sql`not exists (select 1 from invoices x where x.order_id = ${o.id} and x.kind = 'invoice' and x.status in ('issued','partial','paid'))`));
    orders = rows.map((r) => ({ id: r.o.id, number: r.o.number, completedDay: r.doneDay, totalCents: toCents(r.o.total), kind: r.o.kind, party: r.party ?? "" }));
  }

  const expRows = await db().select().from(e).where(and(eq(e.status, "confirmed"), sql`${e.spentOn} >= ${period.from}::date`, sql`${e.spentOn} < ${period.to}::date`));
  const expenses: RawExpense[] = expRows.map((x) => ({ id: x.id, spentOn: x.spentOn!, business: x.business, amountCents: x.amountCents, vatCents: x.vatCents, supplier: x.supplier, category: x.category, note: x.note, platformInvoice: x.platformInvoice }));

  const openRows = await db().select({
    i: inv, party: c.name, issueDay: sql<string>`${inv.issueDate}::text`,
    credits: sql<string>`coalesce((select sum(cr.total_cents) from invoices cr where cr.reverses_id = ${inv.id} and cr.kind = 'credit' and cr.issue_date < ${period.to}::date), 0)`,
    paid: sql<string>`coalesce((select sum(round(pp.amount * 100)) from payments pp where pp.invoice_id = ${inv.id} and ${day(sql`pp.paid_at`)} < ${period.to}::date and (pp.voided_at is null or ${day(sql`pp.voided_at`)} >= ${period.to}::date)), 0)`,
  }).from(inv).leftJoin(c, eq(c.id, inv.contactId))
    .where(and(bizI, eq(inv.kind, "invoice"), sql`${inv.status} in ('issued','partial','paid')`, sql`${inv.issueDate} < ${period.to}::date`));
  const open: RawOpenInvoice[] = openRows.map((r) => ({
    id: r.i.id, number: r.i.number, business: r.i.business, party: r.party || r.i.buyer.name, issueDay: r.issueDay, dueDate: r.i.dueDate, totalCents: r.i.totalCents,
    creditsCents: Number(r.credits), paidCents: Number(r.paid),
  }));

  const today = ymd(now);
  const ads = await loadAdsInput(period.months, business === "both" ? ["polar", "homestory"] : [business], business === "both", today);
  return { period, mode, business, today, payments, invoices, orders, expenses, open, categories: await getSetting("money.expenseCategories"), ads };
}

export async function loadPnl(periodKey: string, mode: Mode, business: BizFilter, now = new Date()): Promise<PnlReport> {
  const period = parsePeriod(periodKey);
  if (!period) throw new RangeError(`Неверный период: ${periodKey}`);
  return assemblePnl(await load(period, mode, business, now));
}

export async function loadComparison(periodKey: string, mode: Mode, business: BizFilter, now = new Date()): Promise<PnlComparison> {
  const period = parsePeriod(periodKey);
  if (!period) throw new RangeError(`Неверный период: ${periodKey}`);
  const prev = parsePeriod(period.prev)!;
  const [current, previous] = await Promise.all([loadPnl(period.key, mode, business, now), loadPnl(prev.key, mode, business, now)]);
  return { current, previous, prevLabel: prev.label };
}

export const modeLabel = (m: Mode) => (m === "cash" ? "Cash (по поступлениям)" : "Accrual (по начислению)");
/** Owner words (`ui.owner_v2`): no Cash / Accrual on the first screen. */
export const modeLabelRu = (m: Mode) => (m === "cash" ? "По поступлениям" : "По выставленным счетам");
export const modeNote = (m: Mode) =>
  m === "cash"
    ? "Cash: поступления по журналу платежей, расходы по дате расхода. PVN из платежей по счетам выделен; платежи без счёта показаны как есть."
    : "Accrual: выручка по выставленным счетам (без PVN) и по готовым заказам без счёта (с PVN, он не выделен) плюс оплаты на месте без счёта и заказа; расходы по дате расхода.";
export { dmy };
