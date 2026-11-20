/**
 * Accountant package (6B): ONE ZIP for a month / quarter / year and a business (or both):
 *
 *   README.txt · manifest.json (sha256 of every file)
 *   pnl/pnl-summary.csv · pnl/pnl-summary.pdf (one page) · pnl/pnl-documents.csv (every document under every line)
 *   payments/payments-journal.csv      invoices/invoices-register.csv + invoices/pdf/<number>.pdf
 *   expenses/expenses-register.csv + expenses/receipts/<files>     vat/vat-register.csv
 *
 * CSV is universal (`;`, UTF-8 with BOM, decimal comma, DD.MM.YYYY) and NOT tied to any accounting program: the format for a specific
 * program is chosen by the owner after the accountant names it. Downloading needs `finance.read` (and the business); every download is
 * audited (`export` + event `report.exported`). Every text cell is guarded against CSV formulas (`csv.ts`).
 */
import { createHash } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { Session } from "../auth";
import { assertCan, can } from "../auth/can";
import { UserError } from "../crm/errors";
import { renderInvoicePdf } from "../billing/invoice-pdf";
import { receiptOf } from "../billing/expenses";
import { getSetting } from "../settings";
import { getObject } from "../storage";
import { toCents } from "../money";
import { mutate, userActor, withTx } from "../mutate";
import { createZip, safeFileName, ZipNameError, type ZipFile } from "../data/zip";
import { ymd } from "../time";
import { accountantCsv, fmtDate, money, type Cell } from "./csv";
import { getClose } from "./close";
import { parsePeriod } from "./period";
import { loadPnl, modeLabel, type BizFilter, type DocRef, type Mode, type PnlComparison, type PnlReport } from "./pnl";
import { renderPnlPdf } from "./pnl-pdf";
import { summaryRows } from "./summary";

const RIGA = "Europe/Riga";
const BIZ_LABEL: Record<string, string> = { polar: "Polar", homestory: "HomeStory", both: "Polar и HomeStory", shared: "Общий" };
const METHOD: Record<string, string> = { cash: "Наличные", card: "Карта", transfer: "Перевод", other: "Другое" };
const KIND: Record<string, string> = { prepay: "Предоплата", payment: "Оплата", refund: "Возврат", other: "Другое" };
const INV_STATUS: Record<string, string> = { issued: "Выставлен", partial: "Частично оплачен", paid: "Оплачен", void: "Аннулирован" };
const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const utf8 = (s: string) => new TextEncoder().encode(s);

/** The business filter a person may use: «both» is cut to the businesses they work in; none left → 403. */
export function resolveBusiness(session: Session, requested: BizFilter | null | undefined): BizFilter {
  const allowed = (["polar", "homestory"] as Business[]).filter((b) => session.businesses.includes(b) && can(session, "finance.read", { business: b, type: "invoice" }));
  if (!allowed.length) throw new UserError("Нет доступа к финансам этого бизнеса.", 403);
  if (requested === "polar" || requested === "homestory") {
    if (!allowed.includes(requested)) throw new UserError("Нет доступа к финансам этого бизнеса.", 403);
    return requested;
  }
  return allowed.length === 2 ? "both" : allowed[0];
}

export function parseBusiness(v: string | null | undefined): BizFilter | null {
  return v === "polar" || v === "homestory" || v === "both" ? v : null;
}

// ------------------------------------------------------------------ CSV files

export function pnlDocumentsCsv(r: PnlReport): string {
  const rows: Cell[][] = [];
  const add = (section: string, line: string, d: DocRef) => rows.push([section, line, d.kind === "payment" ? "Платёж" : d.kind === "invoice" ? "Счёт" : d.kind === "credit" ? "Сторно" : d.kind === "order" ? "Заказ" : d.kind === "ads" ? "Реклама (кабинет)" : "Расход",
    d.label, fmtDate(d.date), d.party, BIZ_LABEL[d.business ?? "shared"], money(d.cents), money(d.grossCents), money(d.vatCents), d.note ?? "", d.id]);
  for (const l of r.revenue.lines) for (const d of l.docs) add("Выручка", l.label, d);
  for (const l of r.expenses.lines) for (const d of l.docs) add("Расходы", l.label, d);
  if (r.sharedExpenses) for (const d of r.sharedExpenses.docs) add("Общие расходы (не включены)", "Без бизнеса", d);
  return accountantCsv(["Раздел", "Строка", "Тип документа", "Документ", "Дата", "Контрагент", "Бизнес", "В строку, EUR", "Сумма документа, EUR", "PVN в документе, EUR", "Примечание", "ID"], rows);
}

/** The report as shown on the page (one method) with the previous period: what «Экспорт CSV» downloads. */
export function pnlViewCsv(c: PnlComparison, mode: Mode): string {
  const { current: cur, previous: prev } = c;
  const rows: Cell[][] = [];
  const delta = (a: number, b: number) => money(a - b);
  const sect = (section: string, a: { lines: PnlReport["expenses"]["lines"]; totalCents: number }, b: { lines: PnlReport["expenses"]["lines"]; totalCents: number }, total: string) => {
    for (const l of a.lines) { const pv = b.lines.find((x) => x.key === l.key)?.cents ?? 0; rows.push([section, l.label, money(l.cents), money(pv), delta(l.cents, pv)]); }
    for (const l of b.lines) if (!a.lines.some((x) => x.key === l.key)) rows.push([section, l.label, money(0), money(l.cents), delta(0, l.cents)]);
    rows.push([section, total, money(a.totalCents), money(b.totalCents), delta(a.totalCents, b.totalCents)]);
  };
  sect("Выручка", cur.revenue, prev.revenue, "Итого выручка");
  sect("Расходы", cur.expenses, prev.expenses, "Итого расходы");
  rows.push(["Расходы", `из них реклама Meta и Google${cur.ads.cents > 0 && !cur.ads.refundable ? " (с НДС: он не возвращается, допущение)" : ""}`, money(cur.ads.cents), money(prev.ads.cents), delta(cur.ads.cents, prev.ads.cents)]);
  rows.push(["Результат", "Результат (выручка − расходы)", money(cur.resultCents), money(prev.resultCents), delta(cur.resultCents, prev.resultCents)]);
  rows.push(["PVN", "PVN начисленный", money(cur.vat.outputCents), money(prev.vat.outputCents), delta(cur.vat.outputCents, prev.vat.outputCents)]);
  rows.push(["PVN", "PVN к вычету", money(cur.vat.inputCents), money(prev.vat.inputCents), delta(cur.vat.inputCents, prev.vat.inputCents)]);
  rows.push(["PVN", "Разница (ориентир для бухгалтера)", money(cur.vat.balanceCents), money(prev.vat.balanceCents), delta(cur.vat.balanceCents, prev.vat.balanceCents)]);
  rows.push(["Счета", "Непогашенные счета на конец периода", money(cur.receivables.totalCents), money(prev.receivables.totalCents), delta(cur.receivables.totalCents, prev.receivables.totalCents)]);
  rows.push(["Счета", "из них просрочено", money(cur.receivables.overdueCents), money(prev.receivables.overdueCents), delta(cur.receivables.overdueCents, prev.receivables.overdueCents)]);
  return accountantCsv(["Раздел", `Строка (${modeLabel(mode)}, ${BIZ_LABEL[cur.business]})`, cur.periodLabel, c.prevLabel, "Изменение"], rows);
}

export function pnlSummaryCsv(cash: PnlReport, accrual: PnlReport): string {
  return accountantCsv(["Раздел", "Строка", "Cash, EUR", "Accrual, EUR"], summaryRows(cash, accrual).map((r) => [r.section, r.label, r.cash === null ? "" : money(r.cash), r.accrual === null ? "" : money(r.accrual)]));
}

async function paymentsCsv(from: string, to: string, biz: BizFilter) {
  const p = schema.payments;
  const rows = await db().select({ p, party: schema.contacts.name, ordNum: schema.orders.number, invNum: schema.invoices.number })
    .from(p).leftJoin(schema.contacts, eq(schema.contacts.id, p.contactId)).leftJoin(schema.orders, eq(schema.orders.id, p.orderId)).leftJoin(schema.invoices, eq(schema.invoices.id, p.invoiceId))
    .where(and(biz === "both" ? undefined : eq(p.business, biz), sql`((${p.paidAt}) at time zone ${RIGA})::date >= ${from}::date`, sql`((${p.paidAt}) at time zone ${RIGA})::date < ${to}::date`))
    .orderBy(asc(p.paidAt));
  const csv = accountantCsv(["Дата", "Время", "Бизнес", "Клиент", "Сумма, EUR", "Способ", "Вид", "Счёт №", "Заказ №", "Назначение", "Статус", "Причина отмены", "ID"],
    rows.map(({ p: x, party, ordNum, invNum }) => {
      const d = new Intl.DateTimeFormat("sv-SE", { timeZone: RIGA, dateStyle: "short", timeStyle: "short" }).format(x.paidAt);
      return [fmtDate(d.slice(0, 10)), d.slice(11, 16), BIZ_LABEL[x.business], party ?? "", money(toCents(x.amount)), METHOD[x.method] ?? x.method, KIND[x.kind] ?? x.kind, invNum ?? "", ordNum ? String(ordNum) : "", x.note, x.voidedAt ? "Отменён" : "Действует", x.voidReason ?? "", x.id];
    }));
  return { csv, n: rows.length };
}

export async function buildAccountantPackage(session: Session, periodKey: string, requested: BizFilter | null, opts: { now?: Date; audit?: boolean } = {}) {
  assertCan(session, "finance.read", { type: "invoice" }, "Пакет для бухгалтера доступен тем, у кого открыты финансы.");
  const period = parsePeriod(periodKey);
  if (!period) throw new UserError("Неверный период: нужен месяц 2026-10, квартал 2026-Q4 или год 2026.", 422);
  const biz = resolveBusiness(session, requested);
  const now = opts.now ?? new Date();
  const [cash, accrual] = await Promise.all([loadPnl(period.key, "cash", biz, now), loadPnl(period.key, "accrual", biz, now)]);
  const closes = await Promise.all(period.months.map((m) => getClose(m)));
  const closed = closes.every((c) => c?.status === "closed");
  const files: ZipFile[] = [];
  const counts: Record<string, number> = {};
  const missingReceipts: string[] = [], skipped: string[] = [];
  const add = (name: string, bytes: Uint8Array) => files.push({ name, bytes });

  add("pnl/pnl-summary.csv", utf8(pnlSummaryCsv(cash, accrual)));
  add("pnl/pnl-summary.pdf", renderPnlPdf(cash, accrual, { businessLabel: BIZ_LABEL[biz], closed, generatedOn: ymd(now).split("-").reverse().join(".") }));
  add("pnl/pnl-documents-cash.csv", utf8(pnlDocumentsCsv(cash)));
  add("pnl/pnl-documents-accrual.csv", utf8(pnlDocumentsCsv(accrual)));

  const pay = await paymentsCsv(period.from, period.to, biz);
  add("payments/payments-journal.csv", utf8(pay.csv));
  counts.payments = pay.n;

  // invoices: issued documents of the period (credit notes and cancelled originals included)
  const i = schema.invoices;
  const invs = await db().select({ i, ordNum: schema.orders.number }).from(i).leftJoin(schema.orders, eq(schema.orders.id, i.orderId))
    .where(and(biz === "both" ? undefined : eq(i.business, biz), sql`${i.status} <> 'draft'`, sql`${i.issueDate} >= ${period.from}::date`, sql`${i.issueDate} < ${period.to}::date`))
    .orderBy(asc(i.issueDate), asc(i.number));
  counts.invoices = invs.length;
  add("invoices/invoices-register.csv", utf8(accountantCsv(["Номер", "Тип", "Дата счёта", "Оплатить до", "Бизнес", "Покупатель", "Рег. №", "PVN №", "Без PVN, EUR", "PVN, EUR", "Ставка PVN, %", "Режим PVN", "Итого, EUR", "Оплачено, EUR", "Статус", "Заказ №", "Сторнирует", "ID"],
    invs.map(({ i: x, ordNum }) => [x.number ?? "", x.kind === "credit" ? "Сторно" : "Счёт", fmtDate(x.issueDate), fmtDate(x.dueDate), BIZ_LABEL[x.business], x.buyer.name, x.buyer.regNo ?? "", x.buyer.vatNo ?? "",
      money(x.netCents), money(x.vatCents), x.vat.mode === "off" ? 0 : x.vat.rate, x.vat.mode, money(x.totalCents), money(x.paidCents), x.kind === "credit" ? "Сторно" : INV_STATUS[x.status] ?? x.status, ordNum ? String(ordNum) : "", x.reversesId ?? "", x.id]))));
  for (const { i: x } of invs) {
    const lines = await db().select().from(schema.invoiceLines).where(eq(schema.invoiceLines.invoiceId, x.id)).orderBy(asc(schema.invoiceLines.position));
    add(`invoices/pdf/${safeFileName(x.number ?? x.id, x.id)}.pdf`, renderInvoicePdf({ invoice: x, lines, sellerMissing: !x.seller.name }));
  }

  // expenses: confirmed, by expense date; shared ones (no business) are included here — they are documents too
  const e = schema.expenses;
  const exps = await db().select().from(e).where(and(eq(e.status, "confirmed"), biz === "both" ? undefined : sql`(${e.business} = ${biz} or ${e.business} is null)`,
    sql`${e.spentOn} >= ${period.from}::date`, sql`${e.spentOn} < ${period.to}::date`)).orderBy(asc(e.spentOn), asc(e.createdAt));
  const cats = new Map((await getSetting("money.expenseCategories")).map((c) => [c.key, c.label]));
  counts.expenses = exps.length;
  const receiptRef = new Map<string, string>();
  let receipts = 0;
  for (const x of exps) {
    const r = await receiptOf(x.id);
    if (!r) { missingReceipts.push(x.id); continue; }
    try {
      const buf = await getObject(r.asset.storageKey);
      const ext = (safeFileName(r.asset.originalName ?? "", "").match(/\.[A-Za-z0-9]{1,5}$/)?.[0] ?? (r.asset.mime === "application/pdf" ? ".pdf" : r.asset.mime === "image/png" ? ".png" : ".jpg")).toLowerCase();
      const name = `expenses/receipts/${x.spentOn}_${x.id.slice(0, 8)}${ext}`;
      add(name, buf); receiptRef.set(x.id, name); receipts++;
    } catch { skipped.push(`чек расхода ${x.id.slice(0, 8)}: файл не прочитан`); missingReceipts.push(x.id); }
  }
  counts.receipts = receipts;
  add("expenses/expenses-register.csv", utf8(accountantCsv(["Дата", "Бизнес", "Поставщик", "Категория", "Сумма с PVN, EUR", "PVN, EUR", "Без PVN, EUR", "Ставка PVN, % (расчётная)", "Способ оплаты", "Примечание", "Файл чека", "ID"],
    exps.map((x) => { const base = x.amountCents - x.vatCents; return [fmtDate(x.spentOn), BIZ_LABEL[x.business ?? "shared"], x.supplier, cats.get(x.category) ?? x.category, money(x.amountCents), money(x.vatCents), money(base),
      x.vatCents > 0 && base > 0 ? Math.round((x.vatCents * 100) / base) : 0, METHOD[x.method] ?? x.method, x.note, receiptRef.get(x.id) ?? "нет файла", x.id]; }))));

  // VAT register: output (issued invoices and credit notes) and input (confirmed expenses). A hint for the accountant, not a return.
  const vatRows: Cell[][] = [];
  for (const { i: x } of invs) vatRows.push(["Начисленный (счёт)", x.kind === "credit" ? "Сторно" : "Счёт", x.number ?? "", fmtDate(x.issueDate), x.buyer.name, BIZ_LABEL[x.business], money(x.netCents), money(x.vatCents), x.vat.mode === "off" ? 0 : x.vat.rate, money(x.totalCents), x.vat.mode === "off" ? "без PVN" : ""]);
  for (const x of exps) { const base = x.amountCents - x.vatCents; vatRows.push(["К вычету (расход)", "Расход", x.id.slice(0, 8), fmtDate(x.spentOn), x.supplier, BIZ_LABEL[x.business ?? "shared"], money(base), money(x.vatCents), x.vatCents > 0 && base > 0 ? Math.round((x.vatCents * 100) / base) : 0, money(x.amountCents), x.vatCents > 0 ? "ставка расчётная" : "без PVN"]); }
  add("vat/vat-register.csv", utf8(accountantCsv(["Вид", "Тип документа", "Номер", "Дата", "Контрагент", "Бизнес", "Без PVN, EUR", "PVN, EUR", "Ставка, %", "Итого, EUR", "Примечание"], vatRows)));
  counts.vatRows = vatRows.length;

  const generatedAt = now.toISOString();
  const readme = [
    `Пакет для бухгалтера: ${cash.periodLabel}, ${BIZ_LABEL[biz]}.`,
    closed ? "Период закрыт: документы месяца заморожены." : "Период НЕ закрыт: данные предварительные, документы ещё можно менять.",
    "", "Что внутри:",
    "  pnl/            сводка прибыли и убытков (CSV и PDF-страница) и список документов под каждой строкой, в двух методах: Cash и Accrual",
    "  payments/       журнал платежей за период (включая отменённые, с причиной)",
    "  invoices/       реестр счетов и сторно и PDF каждого счёта",
    "  expenses/       реестр подтверждённых расходов и файлы чеков (расходы без чека перечислены в manifest.json)",
    "  vat/            реестр PVN: начисленный по счетам, к вычету по расходам (ориентир для бухгалтера, не декларация)",
    "  manifest.json   список файлов с контрольными суммами sha256",
    "", "Формат файлов CSV: разделитель «;», кодировка UTF-8 с BOM, десятичная запятая, даты ДД.ММ.ГГГГ. Он универсальный и не привязан к программе.",
    "Формат под конкретную учётную программу выбирает владелец после того, как бухгалтер назовёт её.",
    "Суммы посчитаны программой по документам, без ИИ. Ячейки, начинающиеся с = + - @, в CSV экранированы апострофом.",
    "", `Сформировано: ${generatedAt}`,
  ].join("\r\n");
  add("README.txt", utf8(readme));

  const manifest = {
    format: "gleb-protko-accountant-package/1", period: period.key, periodLabel: period.label, business: biz, periodClosed: closed, generatedAt,
    csv: { delimiter: ";", encoding: "UTF-8 with BOM", decimalSeparator: ",", dates: "DD.MM.YYYY", note: "not tied to a specific accounting program; the owner chooses the program-specific format later" },
    totals: { cash: { revenueCents: cash.revenue.totalCents, expensesCents: cash.expenses.totalCents, resultCents: cash.resultCents }, accrual: { revenueCents: accrual.revenue.totalCents, expensesCents: accrual.expenses.totalCents, resultCents: accrual.resultCents },
      vat: { outputCents: accrual.vat.outputCents, inputCents: accrual.vat.inputCents }, receivablesCents: accrual.receivables.totalCents },
    counts, expensesWithoutReceipt: missingReceipts, skipped,
    files: files.map((f) => ({ path: f.name, bytes: f.bytes.byteLength, sha256: sha256(f.bytes) })),
  };
  add("manifest.json", utf8(JSON.stringify(manifest, null, 2)));

  let zip: Buffer;
  try { zip = createZip(files); } catch (err) { if (err instanceof ZipNameError) throw new UserError(err.message, 422); throw err; }
  const filename = `buhgalteru-${period.key}-${biz}.zip`;
  if (opts.audit !== false) {
    await withTx((tx) => mutate(tx, {
      entityType: "finance_export", entityId: `${period.key}:${biz}`, action: "export", actor: userActor(session.userId),
      changes: { period: [null, period.key], business: [null, biz], files: [null, files.length], expensesWithoutReceipt: [null, missingReceipts.length], periodClosed: [null, closed] },
      event: { name: "report.exported", data: { period: period.key, kind: "package", business: biz, files: files.length }, business: biz === "both" ? null : biz },
    }));
  }
  return { zip, filename, manifest, files };
}

/** Audit of a single CSV download (the P&L summary). */
export async function auditReportDownload(session: Session, period: string, biz: BizFilter, kind: string) {
  await withTx((tx) => mutate(tx, {
    entityType: "finance_export", entityId: `${period}:${biz}`, action: "export", actor: userActor(session.userId), changes: { period: [null, period], business: [null, biz], kind: [null, kind] },
    event: { name: "report.exported", data: { period, kind, business: biz, files: 1 }, business: biz === "both" ? null : biz },
  }));
}
