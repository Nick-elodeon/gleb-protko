import Link from "next/link";
import { t as tl } from "@/i18n";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { getScope } from "@/lib/scope";
import { listInvoices } from "@/lib/billing/service";
import { monthBounds, shiftMonth } from "@/lib/finance";
import { fmtMoney } from "@/lib/money";
import { PageHeader, Empty, Pill } from "@/components/ui";
import { db, schema } from "@/lib/db";
import { inArray } from "drizzle-orm";
import type { Business } from "@/lib/db/schema";

export const dynamic = "force-dynamic";
const eur = (c: number) => fmtMoney(c, { decimals: "always" });
const MONTHS = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь"];
export const INVOICE_STATUS_LABEL: Record<string, string> = { draft: "Черновик", issued: "Выставлен", partial: "Частично оплачен", paid: "Оплачен", void: "Аннулирован" };
export const INVOICE_TONE: Record<string, "neutral" | "warn" | "ok" | "bad"> = { draft: "neutral", issued: "neutral", partial: "warn", paid: "ok", void: "bad" };
const chip = (on: boolean) => "inline-flex min-h-[36px] items-center rounded-full border px-3 py-1 text-[13px] font-medium " + (on ? "border-primary bg-primary/[0.08] text-primary" : "border-line text-muted hover:bg-stone");

export default async function InvoicesPage({ searchParams }: { searchParams: Promise<{ month?: string; status?: string; q?: string; all?: string }> }) {
  const [session, scope, sp] = await Promise.all([getSession(), getScope(), searchParams]);
  const biz: Business | undefined = scope === "all" ? undefined : scope;
  const canWrite = !!session && can(session, "finance.write", { business: biz, type: "invoice" });
  const { month, from, to } = monthBounds(sp.month);
  const allTime = sp.all === "1";
  const status = sp.status && sp.status in INVOICE_STATUS_LABEL ? sp.status : undefined;
  const q = (sp.q ?? "").trim().slice(0, 60) || undefined;
  const rows = await listInvoices({ business: biz, status, q, month: allTime ? undefined : { from, to } });
  const contacts = rows.length ? await db().select({ id: schema.contacts.id, name: schema.contacts.name }).from(schema.contacts).where(inArray(schema.contacts.id, [...new Set(rows.map((r) => r.contactId))])) : [];
  const cname = new Map(contacts.map((c) => [c.id, c.name]));
  const [y, m] = month.split("-").map(Number);
  const href = (patch: Record<string, string | undefined>) => {
    const p = new URLSearchParams({ month, ...(status ? { status } : {}), ...(q ? { q } : {}), ...(allTime ? { all: "1" } : {}), ...patch } as Record<string, string>);
    for (const [k, v] of [...p.entries()]) if (!v) p.delete(k);
    return `/finance/invoices?${p.toString()}`;
  };
  const live = rows.filter((r) => r.status !== "draft" && r.status !== "void");
  const sum = live.reduce((a, r) => a + r.totalCents, 0);
  return (
    <div className="page-wide space-y-5">
      <PageHeader title="Счета" sub="Номера присваиваются при выставлении, без пропусков. Сумму и PVN считает система."
        actions={canWrite ? <Link href="/finance/invoices/new" className="btn-primary">Новый счёт</Link> : undefined} />
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {!allTime && <><Link className="btn-ghost min-h-[44px] px-3" href={href({ month: shiftMonth(month, -1) })} aria-label="Предыдущий месяц">←</Link>
          <span className="w-36 text-center font-semibold first-letter:uppercase">{MONTHS[m - 1]} {y}</span>
          <Link className="btn-ghost min-h-[44px] px-3" href={href({ month: shiftMonth(month, 1) })} aria-label="Следующий месяц">→</Link></>}
        <Link className={chip(allTime)} href={href({ all: allTime ? "" : "1" })}>За всё время</Link>
        <Link className={chip(!status)} href={href({ status: undefined })}>Все</Link>
        {Object.entries(INVOICE_STATUS_LABEL).map(([k, l]) => <Link key={k} className={chip(status === k)} href={href({ status: k })}>{l}</Link>)}
      </div>
      {rows.length === 0 ? <Empty title="Счетов нет" text={canWrite ? "Выставьте счёт из заказа или КП одной кнопкой, либо создайте вручную." : "За выбранный период счетов нет."} /> : (
        <>
          <ul className="card divide-y divide-line">
            {rows.map((r) => (
              <li key={r.id}>
                <Link href={`/finance/invoices/${r.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 hover:bg-stone/50">
                  <span className="num w-32 font-semibold">{r.number ?? "Черновик"}</span>
                  <span className="min-w-0 flex-1 basis-40"><span className="block truncate text-sm">{cname.get(r.contactId) ?? r.buyer.name}</span><span className="block text-xs text-muted">{r.business === "polar" ? "Polar" : "HomeStory"}{r.kind === "credit" ? " · сторно" : ""}{r.issueDate ? ` · ${r.issueDate.split("-").reverse().join(".")}` : ""}</span></span>
                  <Pill tone={INVOICE_TONE[r.status]}>{INVOICE_STATUS_LABEL[r.status] ?? tl("numbers.invoice.statusUnknown")}</Pill>
                  <span className="num w-28 text-right font-semibold">{eur(r.totalCents)}</span>
                </Link>
              </li>
            ))}
          </ul>
          <p className="text-right text-sm text-muted">Выставлено в списке: <span className="num font-semibold text-ink">{eur(sum)}</span></p>
        </>
      )}
    </div>
  );
}
