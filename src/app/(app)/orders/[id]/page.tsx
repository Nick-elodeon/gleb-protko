import Link from "next/link";
import { notFound } from "next/navigation";
import { and, desc, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { getSetting } from "@/lib/settings";
import { ORDER_STAGES, ORDER_KIND_LABEL } from "@/lib/crm/constants";
import { FABRIC_STATUSES, hasAcceptedQuote } from "@/lib/orders";
import { computeTotals, latestQuote, QUOTE_STATUS_LABEL, quotesOfOrder } from "@/lib/quote";
import { percentOf, toCents } from "@/lib/money";
import { dm } from "@/lib/time";
import { fmtDateTime } from "@/components/ui/datetime";
import { ContactLink } from "@/components/ui/contact-link";
import { PageHeader, Money, Avatar, Icon, Pill } from "@/components/ui";
import { OrderStepper, OrderFields } from "@/components/orders/order-actions";
import { ItemsEditor } from "@/components/orders/items-editor";
import { PaymentsBlock } from "@/components/orders/payments-block";
import { CreateQuoteButton } from "@/components/quote/create-quote-button";
import { PhoneCollapse } from "@/components/ui/phone-collapse";

export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function OrderPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ pay?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  if (!UUID.test(id)) notFound();
  const [o] = await db().select().from(schema.orders).where(eq(schema.orders.id, id));
  if (!o) notFound();
  const session = await getSession();
  const pays = await db().select().from(schema.payments).where(eq(schema.payments.orderId, id)).orderBy(desc(schema.payments.paidAt));
  const [[contact], acts, convs, users, quotes, quote, prepayPct, accepted] = await Promise.all([
    db().select().from(schema.contacts).where(eq(schema.contacts.id, o.contactId)),
    db().select().from(schema.activities).where(and(eq(schema.activities.contactId, o.contactId), inArray(schema.activities.ref, [`order:${id}`, ...pays.map((p) => `payment:${p.id}`)]))).orderBy(desc(schema.activities.createdAt)),
    db().select().from(schema.conversations).where(and(eq(schema.conversations.contactId, o.contactId), eq(schema.conversations.business, "homestory"))).orderBy(desc(schema.conversations.lastMessageAt)).limit(1),
    db().select({ id: schema.users.id, name: schema.users.name, email: schema.users.email, active: schema.users.active }).from(schema.users),
    quotesOfOrder(id), latestQuote(id), getSetting("homestory.prepayPercent"), hasAcceptedQuote(id),
  ]);
  const userName = new Map(users.map((u) => [u.id, u.name || u.email]));
  const stages = ORDER_STAGES.filter((s) => s.kinds.includes(o.kind)).map((s) => ({ key: s.key, label: s.label }));
  const totalCents = toCents(o.total), paidCents = toCents(o.paid);
  const debt = totalCents - paidCents;
  const live = quotes.find((q) => q.status === "accepted") ?? quotes.find((q) => q.status === "sent") ?? quote;
  const liveTotals = live ? await computeTotals(live) : null;
  const prepayPercent = live ? Number(live.prepayPercent) : prepayPct;
  const prepayCents = live && liveTotals ? liveTotals.prepay : percentOf(totalCents, prepayPct);
  const canEdit = session?.role === "owner" || session?.role === "manager";
  return (
    <div className="page-wide">
      <PageHeader back={{ href: "/orders", label: "Заказы" }} title={`Заказ №${o.number}`}
        sub={<span className="flex flex-wrap items-center gap-2"><Pill tone="info">{ORDER_KIND_LABEL[o.kind]}</Pill>создан {dm(o.createdAt)}{o.stage === "cancelled" && <Pill tone="bad">Отменён</Pill>}{o.stage === "done" && <Pill tone="ok">Закрыт</Pill>}</span>}
        actions={convs[0] && <Link href={`/inbox/${convs[0].id}`} className="btn-ghost"><Icon name="chat" className="h-4 w-4" />Переписка</Link>} />
      {canEdit && <div className="mb-8"><OrderStepper id={o.id} stages={stages} current={o.stage} needsQuote={o.kind === "sewing" && o.stage === "quote" && !quote} /></div>}
      <div className="flex flex-col gap-6 lg:grid lg:grid-cols-[1fr_320px]">
        <div className="max-lg:contents lg:space-y-6">
          <section className="card p-4 max-lg:order-4" aria-labelledby="items-h">
            <h2 id="items-h" className="h2 mb-1">Позиции замера</h2>
            <p className="mb-3 text-xs text-muted">Что и где измерили. Цены КП вводятся в самом КП: строки заполнятся отсюда.</p>
            {canEdit ? <ItemsEditor orderId={o.id} initial={o.items} totalCents={totalCents} totalLocked={accepted} />
              : o.items.length === 0 ? <p className="text-sm text-muted">Позиции не заполнены.</p>
              : <ul className="divide-y divide-line text-sm">{o.items.map((it, i) => <li key={i} className="py-2">{it.room}: {it.kind}{it.fabric ? `, ${it.fabric}` : ""}{it.widthCm && it.heightCm ? `, ${it.widthCm}×${it.heightCm} см` : ""}{it.price ? <> · <Money value={it.price} /></> : null}</li>)}</ul>}
          </section>
          <div className="max-lg:order-3"><PaymentsBlock orderId={o.id} totalCents={totalCents} paidCents={paidCents} prepaidCents={toCents(o.prepaid)} prepayCents={prepayCents} prepayPercent={prepayCents > 0 ? prepayPercent : null}
            canVoid={canEdit} autoOpen={sp.pay === "1" && canEdit}
            payments={pays.map((p) => ({ id: p.id, paidAt: p.paidAt.toISOString(), amountCents: toCents(p.amount), method: p.method, kind: p.kind, note: p.note, by: p.createdBy ? userName.get(p.createdBy) ?? "" : "", voidedAt: p.voidedAt?.toISOString() ?? null, voidReason: p.voidReason }))} /></div>
          {canEdit && (
            <section className="card p-4 max-lg:order-5"><PhoneCollapse title={<h2 className="h2">Детали</h2>} summaryClassName="lg:mb-2">
              <OrderFields id={o.id} users={users.filter((u) => u.active).map((u) => ({ id: u.id, name: u.name || u.email }))} fabricStatuses={FABRIC_STATUSES.map((f) => ({ key: f.key, label: f.label }))}
                phone={contact?.phone ?? null} completedAt={o.completedAt ? fmtDateTime(o.completedAt, { year: true }) : null} totalLocked={accepted} lockedQuoteNo={accepted ? (quotes.find((q) => q.status === "accepted")?.number ?? null) : null}
                o={{ address: o.address, note: o.note, total: totalCents / 100, kind: o.kind, assigneeId: o.assigneeId, fabricStatus: o.fabricStatus,
                  measureAt: o.measureAt?.toISOString() ?? null, pickupAt: o.pickupAt?.toISOString() ?? null, dueAt: o.dueAt?.toISOString() ?? null, deliveryAt: o.deliveryAt?.toISOString() ?? null }} />
            </PhoneCollapse></section>
          )}
        </div>
        <aside className="max-lg:contents lg:space-y-6">
          <div className="card p-4 max-lg:order-1">
            {contact ? (
              <>
                <Link href={`/crm/contacts/${contact.id}`} className="flex items-center gap-3 hover:text-primary"><Avatar name={contact.name} size={40} /><span><span className="block font-semibold">{contact.name}</span><span className="num text-xs text-muted">{contact.phone ?? contact.email}</span></span></Link>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <ContactLink kind="tel" value={contact.phone} label="Позвонить" className="min-h-[44px] rounded-lg border border-line px-3" />
                  <ContactLink kind="whatsapp" value={contact.phone} className="min-h-[44px] rounded-lg border border-line px-3" />
                  <ContactLink kind="map" value={o.address} label="Карта" className="min-h-[44px] rounded-lg border border-line px-3" />
                </div>
              </>
            ) : <p className="text-sm text-bad">Клиент этого заказа не найден: возможно, его удалили. Заказ доступен, но связаться с клиентом из него нельзя.</p>}
            <div className="mt-4 grid grid-cols-3 gap-2 border-t border-line pt-4 text-sm">
              <div><div className="text-xs text-muted">Сумма</div><Money value={totalCents / 100} className="font-semibold" /></div>
              <div><div className="text-xs text-muted">Оплачено</div><Money value={paidCents / 100} className="font-semibold" /></div>
              <div><div className="text-xs text-muted">Остаток</div><Money value={debt / 100} className={debt > 0 ? "font-semibold text-warn" : "font-semibold text-ok"} /></div>
            </div>
          </div>
          {o.kind === "sewing" && (
            <div className="card p-4 max-lg:order-2">
              <div className="mb-2 flex items-center justify-between"><h3 className="text-sm font-semibold">КП</h3>{quote && <Pill tone={quote.status === "accepted" ? "ok" : quote.status === "declined" ? "bad" : quote.status === "sent" ? "info" : "neutral"}>{QUOTE_STATUS_LABEL[quote.status]}</Pill>}</div>
              {quote ? (
                <>
                  <p className="text-sm">№{quote.number}{liveTotals && <> · <Money value={liveTotals.total / 100} className="font-semibold" /></>}</p>
                  {quotes.length > 1 && <p className="mt-1 text-xs text-muted">Версий: {quotes.length}</p>}
                  <Link href={`/orders/${o.id}/quote`} className="btn-ghost mt-3 w-full">{canEdit && quote.status === "draft" ? "Редактировать КП" : "Открыть КП"}</Link>
                </>
              ) : (
                <>
                  <p className="text-sm text-muted">КП ещё нет. Соберите его из результата замера и отправьте клиенту ссылкой.</p>
                  {canEdit && <div className="mt-3"><CreateQuoteButton orderId={o.id} className="btn-primary w-full" /></div>}
                </>
              )}
            </div>
          )}
          <div className="max-lg:order-6">
            <h3 className="mb-2 text-sm font-semibold">История заказа</h3>
            <ol className="card divide-y divide-line">
              {acts.length === 0 && <li className="px-4 py-3 text-sm text-muted">Здесь появятся оплаты и смена этапов.</li>}
              {acts.map((a) => <li key={a.id} className="px-4 py-2.5 text-sm">{a.text}<div className="text-xs text-muted">{dm(a.createdAt, true)}{a.actor !== "system" && `, ${a.actor}`}</div></li>)}
            </ol>
          </div>
        </aside>
      </div>
    </div>
  );
}
