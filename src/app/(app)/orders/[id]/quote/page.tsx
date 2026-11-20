import { notFound, redirect } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { seesMoney } from "@/lib/auth/can";
import { getSetting } from "@/lib/settings";
import { appUrlIsLocal, createQuote, quotesOfOrder } from "@/lib/quote";
import { toCents } from "@/lib/money";
import { can } from "@/lib/auth/can";
import { CreateInvoiceButton } from "@/components/money/create-invoice-button";
import { PageHeader, Empty } from "@/components/ui";
import { QuoteEditor, type QuoteView } from "@/components/quote/quote-editor";
import { CreateQuoteButton } from "@/components/quote/create-quote-button";
import { QuoteLinksBlock } from "@/components/client-links/cards";
import { t } from "@/i18n";

export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function QuotePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ v?: string }> }) {
  const { id } = await params;
  const { v } = await searchParams;
  if (!UUID.test(id)) notFound();
  const [o] = await db().select().from(schema.orders).where(eq(schema.orders.id, id));
  if (!o) notFound();
  const [[contact], quotes, session, company, prepayDefault, vat, presets, calc, texts] = await Promise.all([
    db().select().from(schema.contacts).where(eq(schema.contacts.id, o.contactId)),
    quotesOfOrder(id), getSession(), getSetting("homestory.company"), getSetting("homestory.prepayPercent"), getSetting("homestory.vat"),
    getSetting("homestory.discountPresets"), getSetting("homestory.calc"), getSetting("homestory.quoteTexts"),
  ]);
  // A quote is prices and money: not for staff (D-42).
  if (!seesMoney(session)) notFound();
  const canEdit = session?.role === "owner" || session?.role === "manager";
  const q = (v && UUID.test(v) ? quotes.find((x) => x.id === v) : undefined) ?? quotes[0];
  const back = { href: `/orders/${id}`, label: t("common.common.zakaz", { number: o.number }) };
  if (!q && canEdit && o.kind === "sewing") { // одна кнопка вместо двух: черновик создаётся сразу, строки берутся из позиций замера
    let ok = false;
    try { await createQuote(id, { id: session?.userId, name: session?.name }); ok = true; } catch (e) { console.error("[quote:auto-create]", e); }
    if (ok) redirect(`/orders/${id}/quote`);
  }
  if (!q) return (
    <div className="mx-auto max-w-2xl">
      <PageHeader back={back} title={t("orders.quote.kpKZakazu", { number: o.number })} />
      <Empty title={t("orders.quote.kpEscheNet")} text={o.items.length ? t("orders.quote.strokiKpZapolnyatsyaIz") : t("orders.quote.dobavteStrokiVruchnuyuIli")}
        action={canEdit ? <CreateQuoteButton orderId={id} /> : undefined} />
    </div>
  );
  const catalog = (await db().select().from(schema.priceItems).where(and(eq(schema.priceItems.business, "homestory"), eq(schema.priceItems.active, true))))
    .sort((a, b) => a.group.localeCompare(b.group) || a.sort - b.sort || a.name.localeCompare(b.name))
    .map((c) => ({ id: c.id, name: c.name, unit: c.unit, price: toCents(c.price) / 100, group: c.group }));
  const missing = [!company.name && t("orders.quote.nazvanieKompanii"), !company.regNo && t("orders.quote.regNomer"), !company.address && t("orders.quote.adres"), !company.phone && !company.email && t("orders.quote.telefonIliPochta"), company.showBank && !company.iban && "IBAN"].filter(Boolean) as string[];
  const view: QuoteView = {
    id: q.id, number: q.number, version: q.version, status: q.status, token: q.token, revokedAt: q.revokedAt?.toISOString() ?? null, sentAt: q.sentAt?.toISOString() ?? null,
    lines: q.lines, discountPercent: Number(q.discountPercent), discountLabel: q.discountLabel, prepayPercent: Number(q.prepayPercent), terms: q.terms, language: q.language, validUntil: q.validUntil,
  };
  return (
    <div className="page-wide">
      <PageHeader back={back} title={t("orders.common.kp", { number: q.number })} sub={t("orders.quote.zakaz", { name: contact?.name ?? t("orders.common.klientNeNayden"), number: o.number })}
        actions={session && q.status !== "draft" && can(session, "finance.write", { business: "homestory", type: "invoice" }) ? <CreateInvoiceButton from="quote" id={q.id} label={t("orders.quote.vystavitSchetPoKp")} /> : undefined} />
      <QuoteEditor key={q.id} quote={view} order={{ id, number: o.number, stage: o.stage, name: contact?.name ?? "", phone: contact?.phone ?? null }}
        versions={quotes.map((x) => ({ id: x.id, number: x.number, status: x.status }))} catalog={catalog} vat={vat} presets={presets} calc={calc} texts={texts}
        companyMissing={missing} companyBlocking={!company.name.trim() || (!company.phone.trim() && !company.email.trim())} urlIsLocal={appUrlIsLocal()} prepayDefaultPercent={prepayDefault}
        linksSlot={q.status === "draft" ? undefined : <QuoteLinksBlock quote={q} name={contact?.name ?? null} phone={contact?.phone ?? null} canEdit={canEdit} />} />
      {!canEdit && <p className="mt-4 text-sm text-muted">{t("orders.quote.uVasPravaTolko")}</p>}
    </div>
  );
}
