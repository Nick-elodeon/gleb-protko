import Link from "next/link";
import { notFound } from "next/navigation";
import { desc, eq, ilike, or } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { getScope } from "@/lib/scope";
import { getSetting } from "@/lib/settings";
import { db, schema } from "@/lib/db";
import { isUuid } from "@/lib/billing/service";
import { PageHeader, Empty } from "@/components/ui";
import { InvoiceForm } from "@/components/money/invoice-form";
import type { Business } from "@/lib/db/schema";

export const dynamic = "force-dynamic";

/** A manual invoice: pick the client (search), then lines. Invoices from a quote or an order are made by one button there. */
export default async function NewInvoice({ searchParams }: { searchParams: Promise<{ contact?: string; q?: string; business?: string }> }) {
  const [session, scope, sp] = await Promise.all([getSession(), getScope(), searchParams]);
  if (!session || !can(session, "finance.write", { type: "invoice" })) notFound();
  const allowed = session.businesses.filter((b) => scope === "all" || b === scope) as Business[];
  const business: Business = sp.business === "polar" || sp.business === "homestory" ? (allowed.includes(sp.business) ? sp.business : allowed[0]) : allowed[0];
  const back = { href: "/finance/invoices", label: "Счета" };
  if (sp.contact && isUuid(sp.contact)) {
    const [c] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, sp.contact));
    if (!c) notFound();
    const vat = await getSetting("money.vat");
    return (
      <div className="page-wide">
        <PageHeader back={back} title="Новый счёт" sub={<>Клиент: <b>{c.name}</b> · {business === "polar" ? "Polar Recovery Club" : "HomeStory Riga"}</>} />
        <InvoiceForm create={{ business, contactId: c.id }} initial={{ vat, lines: [], discountPercent: "0", language: (c.language as "ru" | "lv" | "en") ?? "ru", note: "", dueDate: "", buyer: { name: c.name ?? "", regNo: "", vatNo: "", address: c.address ?? "" } }} />
      </div>
    );
  }
  const q = (sp.q ?? "").trim().slice(0, 60);
  const like = `%${q.replace(/[%_]/g, "")}%`;
  const rows = await db().select({ id: schema.contacts.id, name: schema.contacts.name, phone: schema.contacts.phone }).from(schema.contacts)
    .where(q ? or(ilike(schema.contacts.name, like), ilike(schema.contacts.phone, like)) : undefined).orderBy(desc(schema.contacts.createdAt)).limit(30);
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader back={back} title="Новый счёт" sub="Выберите клиента. Из заказа или КП счёт выставляется одной кнопкой на их странице." />
      {allowed.length > 1 && <p className="mb-3 text-sm">Бизнес: {allowed.map((b) => <Link key={b} className={"mr-2 font-semibold " + (b === business ? "text-ink" : "text-primary")} href={`/finance/invoices/new?business=${b}${q ? `&q=${encodeURIComponent(q)}` : ""}`}>{b === "polar" ? "Polar" : "HomeStory"}</Link>)}</p>}
      <form className="mb-3 flex gap-2" action="/finance/invoices/new"><input type="hidden" name="business" value={business} /><input className="input flex-1" name="q" defaultValue={q} placeholder="Имя или телефон" aria-label="Поиск клиента" /><button className="btn-ghost">Найти</button></form>
      {rows.length === 0 ? <Empty title="Клиентов не найдено" text="Создайте клиента в разделе «Люди»." /> : (
        <ul className="card divide-y divide-line">{rows.map((c) => <li key={c.id}><Link className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-stone/50" href={`/finance/invoices/new?contact=${c.id}&business=${business}`}><span className="font-semibold">{c.name}</span><span className="num text-sm text-muted">{c.phone}</span></Link></li>)}</ul>
      )}
    </div>
  );
}
