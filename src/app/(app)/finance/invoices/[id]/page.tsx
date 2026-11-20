import Link from "next/link";
import { notFound } from "next/navigation";
import { and, desc, eq } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { db, schema } from "@/lib/db";
import { getInvoice, isUuid } from "@/lib/billing/service";
import { sellerDetails } from "@/lib/billing/seller";
import { NotFound } from "@/lib/crm/errors";
import { fmtMoney, toCents } from "@/lib/money";
import { fmtDateTime } from "@/components/ui/datetime";
import { PageHeader, Pill } from "@/components/ui";
import { InvoiceActions } from "@/components/money/invoice-actions";
import { InvoiceForm } from "@/components/money/invoice-form";
import { INVOICE_STATUS_LABEL, INVOICE_TONE } from "../page";

export const dynamic = "force-dynamic";
const eur = (c: number) => fmtMoney(c, { decimals: "always" });
const ACTION_LABEL: Record<string, string> = { create: "создан", update: "изменён", status: "статус", delete: "удалён" };
const FIELD_LABEL: Record<string, string> = { issueDate: "дата счёта", creditId: "сторно", reverses: "сторно счёта", paymentLink: "платёжная ссылка", reversesId: "сторно счёта",  status: "статус", number: "номер", lines: "позиции", totalCents: "сумма", paidCents: "оплачено", note: "примечание", discountPercent: "скидка", buyer: "плательщик", dueDate: "срок", voidReason: "причина сторно", sentAt: "отправлен клиенту", language: "язык" };

export default async function InvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const session = await getSession();
  let full;
  try { full = await getInvoice(id); } catch (e) { if (e instanceof NotFound) notFound(); throw e; }
  const { invoice: inv, lines } = full;
  if (!session || !can(session, "finance.read", { business: inv.business, type: "invoice" })) notFound();
  const canWrite = can(session, "finance.write", { business: inv.business, type: "invoice" });
  const [[contact], pays, links, audit, related, seller] = await Promise.all([
    db().select({ id: schema.contacts.id, name: schema.contacts.name }).from(schema.contacts).where(eq(schema.contacts.id, inv.contactId)),
    db().select().from(schema.payments).where(eq(schema.payments.invoiceId, id)).orderBy(desc(schema.payments.paidAt)),
    db().select().from(schema.paymentLinks).where(eq(schema.paymentLinks.invoiceId, id)).orderBy(desc(schema.paymentLinks.createdAt)),
    db().select().from(schema.auditLog).where(and(eq(schema.auditLog.entityType, "invoice"), eq(schema.auditLog.entityId, id))).orderBy(desc(schema.auditLog.createdAt)).limit(30),
    inv.reversesId ? db().select({ id: schema.invoices.id, number: schema.invoices.number }).from(schema.invoices).where(eq(schema.invoices.id, inv.reversesId)) : db().select({ id: schema.invoices.id, number: schema.invoices.number }).from(schema.invoices).where(eq(schema.invoices.reversesId, id)),
    sellerDetails(),
  ]);
  const remaining = Math.max(0, inv.totalCents - inv.paidCents);
  const vatLabel = inv.vat.mode === "off" ? "без PVN" : inv.vat.mode === "included" ? `цены с PVN ${inv.vat.rate} %` : `PVN ${inv.vat.rate} % сверху`;
  const isDraft = inv.status === "draft";
  return (
    <div className="page-wide space-y-5">
      <PageHeader back={{ href: "/finance/invoices", label: "Счета" }} title={inv.number ? `${inv.kind === "credit" ? "Сторно" : "Счёт"} ${inv.number}` : "Черновик счёта"}
        sub={<span className="flex flex-wrap items-center gap-2"><Pill tone={INVOICE_TONE[inv.status]}>{inv.kind === "credit" ? "Сторно" : INVOICE_STATUS_LABEL[inv.status]}</Pill>
          <span>{inv.business === "polar" ? "Polar Recovery Club" : "HomeStory Riga"}</span>{contact && <Link className="font-semibold text-primary" href={`/crm/contacts/${contact.id}`}>{contact.name}</Link>}
          {inv.orderId && <Link className="text-primary" href={`/orders/${inv.orderId}`}>Заказ</Link>}
          {related[0] && <Link className="text-primary" href={`/finance/invoices/${related[0].id}`}>{inv.reversesId ? "Исходный" : "Сторно"} {related[0].number}</Link>}</span>} />
      {isDraft && seller.warning && <p role="status" className="rounded-xl border border-warn/40 bg-warn/10 px-4 py-3 text-sm">{seller.warning} <Link className="font-semibold text-primary" href="/finance/settings">Открыть настройки</Link></p>}
      {canWrite && <InvoiceActions id={inv.id} status={inv.status} kind={inv.kind} remainingCents={remaining} canSend={inv.kind === "invoice"} />}

      {isDraft && canWrite ? (
        <InvoiceForm initial={{ id: inv.id, vat: inv.vat, discountPercent: String(Number(inv.discountPercent)), language: inv.language, note: inv.note, dueDate: inv.dueDate ?? "",
          buyer: { name: inv.buyer.name ?? "", regNo: inv.buyer.regNo ?? "", vatNo: inv.buyer.vatNo ?? "", address: inv.buyer.address ?? "" },
          lines: lines.map((l) => ({ title: l.title, qty: String(Number(l.qty)), unit: l.unit, price: String(l.priceCents / 100).replace(".", ",") })) }} />
      ) : (
        <section className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="card overflow-x-auto">
            <table className="w-full min-w-[460px] text-sm">
              <thead><tr className="border-b border-line text-left text-xs text-muted"><th className="p-3">Позиция</th><th className="p-3 text-right">Кол-во</th><th className="p-3 text-right">Цена</th><th className="p-3 text-right">Сумма</th></tr></thead>
              <tbody>{lines.map((l) => <tr key={l.id} className="border-b border-line last:border-0"><td className="p-3">{l.title}</td><td className="num p-3 text-right">{Number(l.qty)} {l.unit}</td><td className="num p-3 text-right">{eur(l.priceCents)}</td><td className="num p-3 text-right font-semibold">{eur(l.totalCents)}</td></tr>)}</tbody>
            </table>
          </div>
          <aside className="card space-y-1 p-4 text-sm">
            {inv.discountCents !== 0 && <div className="flex justify-between text-muted"><span>Скидка {Number(inv.discountPercent)} %</span><span className="num">{eur(-inv.discountCents)}</span></div>}
            {inv.vat.mode !== "off" && <><div className="flex justify-between text-muted"><span>Без PVN</span><span className="num">{eur(inv.netCents)}</span></div><div className="flex justify-between text-muted"><span>PVN {inv.vat.rate} %</span><span className="num">{eur(inv.vatCents)}</span></div></>}
            <div className="flex items-baseline justify-between border-t border-line pt-2 text-lg font-bold"><span>Итого</span><span className="num">{eur(inv.totalCents)}</span></div>
            <div className="flex justify-between text-muted"><span>Оплачено</span><span className="num">{eur(inv.paidCents)}</span></div>
            {inv.kind === "invoice" && inv.status !== "void" && <div className="flex justify-between font-semibold"><span>Остаток</span><span className="num">{eur(remaining)}</span></div>}
            <p className="pt-1 text-xs text-muted">{vatLabel}{inv.dueDate ? ` · оплатить до ${inv.dueDate.split("-").reverse().join(".")}` : ""}</p>
            {inv.voidReason && <p className="text-xs text-bad-text">Причина: {inv.voidReason}</p>}
          </aside>
        </section>
      )}

      {(pays.length > 0 || links.length > 0) && (
        <section className="card p-4"><h2 className="mb-2 font-semibold">Оплаты</h2>
          <ul className="divide-y divide-line text-sm">
            {pays.map((p) => <li key={p.id} className="flex flex-wrap justify-between gap-2 py-2"><span>{fmtDateTime(p.paidAt, { year: false })} · {p.method}{p.voidedAt ? " · отменён" : ""}</span><span className={"num font-semibold " + (p.voidedAt ? "line-through text-muted" : "")}>{eur(toCents(p.amount))}</span></li>)}
            {links.map((l) => <li key={l.id} className="flex flex-wrap justify-between gap-2 py-2 text-muted"><span>Платёжная ссылка ({l.provider})</span><span>{l.status === "active" ? "активна" : l.status === "paid" ? "оплачена" : "закрыта"}</span></li>)}
          </ul>
        </section>
      )}
      <section className="card p-4"><h2 className="mb-2 font-semibold">История</h2>
        {audit.length === 0 ? <p className="text-sm text-muted">Записей нет.</p> : (
          <ul className="space-y-1 text-sm">{audit.map((a) => <li key={a.id} className="flex flex-wrap gap-x-3"><span className="num text-xs text-muted">{fmtDateTime(a.createdAt)}</span><span>{ACTION_LABEL[a.action] ?? a.action}{Object.keys(a.changes).length ? `: ${Object.keys(a.changes).map((k) => FIELD_LABEL[k] ?? k).join(", ")}` : ""}</span></li>)}</ul>
        )}
      </section>
    </div>
  );
}
