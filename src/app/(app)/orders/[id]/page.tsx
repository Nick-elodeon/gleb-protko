import Link from "next/link";
import { notFound } from "next/navigation";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { seesMoney, can } from "@/lib/auth/can";
import { invoicesForOrder } from "@/lib/billing/service";
import { CreateInvoiceButton } from "@/components/money/create-invoice-button";
import { canOnEntity } from "@/lib/entities";
import { getSetting } from "@/lib/settings";
import { ORDER_STAGES, ORDER_KIND_LABEL, ORDER_STAGE_LABEL } from "@/lib/crm/constants";
import { FABRIC_STATUSES, hasAcceptedQuote } from "@/lib/orders";
import { orderBlockers, orderNextStep } from "@/lib/orders/next-step";
import { computeTotals, latestQuote, QUOTE_STATUS_LABEL, quotesOfOrder } from "@/lib/quote";
import { fmtMoney, percentOf, toCents } from "@/lib/money";
import { dm } from "@/lib/time";
import { fmtDateTime } from "@/components/ui/datetime";
import { ContactLink } from "@/components/ui/contact-link";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import { Money, Avatar, Icon, Pill } from "@/components/ui";
import { EntityHeader, HeaderChip, EntityChip, EntityTabs } from "@/components/entity";
import { pickTab } from "@/components/entity/tab-key";
import { EntityActivity, EntityFiles } from "@/components/activity";
import { OrderStepper, OrderFields } from "@/components/orders/order-actions";
import { ItemsEditor } from "@/components/orders/items-editor";
import { MeasureTable } from "@/components/orders/measure-table";
import { HowFoundChips } from "@/components/crm/how-found-chips";
import { QuoteDraftButton } from "@/components/orders/ai-tools";
import { isMeasured, rangeIssues } from "@/components/orders/measure-rules";
import { PaymentsBlock } from "@/components/orders/payments-block";
import { OrderNextStep, OrderProps, OrderTaskForm, ProductionTasks, type OrderTaskRow } from "@/components/orders/order-card";
import { CreateQuoteButton } from "@/components/quote/create-quote-button";
import { OrderLinksBlock } from "@/components/client-links/cards";
import { quoteViewStats } from "@/lib/quote-public";

export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TABS = ["overview", "measure", "production", "payment", "files", "activity"] as const;

const STAGE_TONE: Record<string, StatusTone> = { new: "neutral", measure: "progress", quote: "waiting", prepaid: "progress", pickup: "progress", in_work: "progress", ready: "done", delivery: "progress", done: "done", cancelled: "muted" };

export default async function OrderPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ pay?: string; tab?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  if (!UUID.test(id)) notFound();
  const [o] = await db().select().from(schema.orders).where(eq(schema.orders.id, id));
  if (!o) notFound();
  const session = await getSession();
  // Staff open only their own orders (404 otherwise, like the API) and see no amounts (D-42).
  if (!session || !canOnEntity(session, "entity.read", "order", o as unknown as Record<string, unknown>)) notFound();
  const money = seesMoney(session);
  const tab = pickTab(sp.tab === "payment" && !money ? "overview" : sp.tab, TABS);
  const pays = await db().select().from(schema.payments).where(eq(schema.payments.orderId, id)).orderBy(desc(schema.payments.paidAt));
  const [[contact], acts, convs, users, quotes, quote, prepayPct, accepted, taskRows, [deal]] = await Promise.all([
    db().select().from(schema.contacts).where(eq(schema.contacts.id, o.contactId)),
    db().select().from(schema.activities).where(and(eq(schema.activities.contactId, o.contactId), inArray(schema.activities.ref, [`order:${id}`, ...pays.map((p) => `payment:${p.id}`)]))).orderBy(desc(schema.activities.createdAt)),
    db().select().from(schema.conversations).where(and(eq(schema.conversations.contactId, o.contactId), eq(schema.conversations.business, "homestory"))).orderBy(desc(schema.conversations.lastMessageAt)).limit(1),
    db().select({ id: schema.users.id, name: schema.users.name, email: schema.users.email, active: schema.users.active }).from(schema.users),
    quotesOfOrder(id), latestQuote(id), getSetting("homestory.prepayPercent"), hasAcceptedQuote(id),
    db().select().from(schema.tasks).where(and(eq(schema.tasks.orderId, id), inArray(schema.tasks.status, ["todo", "in_progress", "waiting", "done"]))).orderBy(asc(schema.tasks.createdAt)),
    o.dealId ? db().select({ id: schema.deals.id, title: schema.deals.title }).from(schema.deals).where(eq(schema.deals.id, o.dealId)) : Promise.resolve([]),
  ]);
  const viewStats = await quoteViewStats(quotes.map((q) => q.id));
  const canInvoice = !!session && can(session, "finance.write", { business: "homestory", type: "invoice" });
  const orderInvoices = session && can(session, "finance.read", { business: "homestory", type: "invoice" }) ? await invoicesForOrder(id) : [];
  const userName = new Map(users.map((u) => [u.id, u.name || u.email]));
  const activeUsers = users.filter((u) => u.active).map((u) => ({ id: u.id, name: u.name || u.email }));
  const stages = ORDER_STAGES.filter((s) => s.kinds.includes(o.kind)).map((s) => ({ key: s.key, label: s.label }));
  const totalCents = toCents(o.total), paidCents = toCents(o.paid), prepaidCents = toCents(o.prepaid);
  const debt = totalCents - paidCents;
  const live = quotes.find((q) => q.status === "accepted") ?? quotes.find((q) => q.status === "sent") ?? quote;
  const liveTotals = live ? await computeTotals(live) : null;
  const prepayPercent = live ? Number(live.prepayPercent) : prepayPct;
  const prepayCents = live && liveTotals ? liveTotals.prepay : percentOf(totalCents, prepayPct);
  const canEdit = session?.role === "owner" || session?.role === "manager";
  const acceptedQuote = quotes.find((q) => q.status === "accepted");
  const now = new Date();
  const stepIn = {
    kind: o.kind, stage: o.stage, measured: isMeasured(o.items), totalCents, paidCents, prepaidCents, fabricStatus: o.fabricStatus, pickupAt: o.pickupAt, now,
    quote: live ? { status: live.status as "draft" | "sent" | "accepted" | "declined", sentAt: live.sentAt, number: live.number } : null,
  };
  const step = orderNextStep(stepIn);
  const blockers = orderBlockers({ ...stepIn, dueAt: o.dueAt, assigneeId: o.assigneeId });
  const tasks: OrderTaskRow[] = taskRows.map((t) => ({ id: t.id, title: t.title, done: t.done, dueAt: t.dueAt?.toISOString() ?? null, assignee: t.assigneeId ? userName.get(t.assigneeId) ?? null : null, parentId: t.parentId, overdue: !!t.dueAt && t.dueAt < now }));
  const openTasks = tasks.filter((t) => !t.done);
  const inboxHref = convs[0] ? `/inbox/${convs[0].id}` : `/inbox/new?contact=${o.contactId}`;
  const sewing = o.kind === "sewing";
  const rangeWarn = o.items.some((it) => rangeIssues(it).length > 0);
  const fabricLabel = FABRIC_STATUSES.find((f) => f.key === o.fabricStatus)?.label ?? "не указана";
  const title = `${contact?.name ?? "Клиент не найден"} · ${sewing ? "Пошив штор" : "Химчистка штор"}`;

  const payments = <PaymentsBlock orderId={o.id} totalCents={totalCents} paidCents={paidCents} prepaidCents={prepaidCents} prepayCents={prepayCents} prepayPercent={prepayCents > 0 ? prepayPercent : null}
    canVoid={canEdit} autoOpen={sp.pay === "1" && canEdit}
    payments={pays.map((p) => ({ id: p.id, paidAt: p.paidAt.toISOString(), amountCents: toCents(p.amount), method: p.method, kind: p.kind, note: p.note, by: p.createdBy ? userName.get(p.createdBy) ?? "" : "", voidedAt: p.voidedAt?.toISOString() ?? null, voidReason: p.voidReason }))} />;

  return (
    <div className="page-wide">
      <EntityHeader back={{ href: "/orders", label: "Заказы" }} number={`№${o.number}`} title={title}
        status={<StatusPill tone={STAGE_TONE[o.stage] ?? "neutral"}>{ORDER_STAGE_LABEL[o.stage]}</StatusPill>}
        meta={<>
          <HeaderChip title="HomeStory">HS</HeaderChip>
          {money && <HeaderChip title="Сумма заказа">{fmtMoney(totalCents)}</HeaderChip>}
          {money && <HeaderChip title="Оплачено">оплачено {fmtMoney(paidCents)}</HeaderChip>}
          {money && debt > 0 && <HeaderChip tone="warn" title="Остаток к оплате">долг {fmtMoney(debt)}</HeaderChip>}
          {o.assigneeId && <HeaderChip title="Ответственный">@{userName.get(o.assigneeId)}</HeaderChip>}
          {o.dueAt && <HeaderChip tone={o.dueAt < now && o.stage !== "done" ? "bad" : undefined} title="Срок готовности">до {dm(o.dueAt)}</HeaderChip>}
        </>}
        actions={<>
          <Link href={inboxHref} className="btn-ghost min-h-[44px]"><Icon name="chat" className="h-4 w-4" /><span className="max-sm:sr-only">Переписка</span></Link>
          {sewing && live && <Link href={`/orders/${o.id}/quote`} className="btn-ghost min-h-[44px] max-sm:hidden">КП №{live.number}</Link>}
        </>} />
      {canEdit
        ? <div className="mb-4"><OrderStepper id={o.id} stages={stages} current={o.stage} needsQuote={sewing && o.stage === "quote" && !quote} quiet /></div>
        : <p className="mb-4 text-sm text-muted">Этап: {ORDER_STAGE_LABEL[o.stage]}</p>}

      <EntityTabs active={tab} tabs={[
        { key: "overview", label: "Обзор" },
        { key: "measure", label: sewing ? "Замер" : "Позиции", count: o.items.length, alert: rangeWarn },
        { key: "production", label: "Производство", count: openTasks.length },
        ...(money ? [{ key: "payment", label: sewing ? "Оплата и КП" : "Оплата", alert: debt > 0 && o.stage === "done" }] : []),
        { key: "files", label: "Файлы" },
        { key: "activity", label: "Активность" },
      ]} />

      {tab === "overview" && (
        <div className="flex flex-col gap-5 lg:grid lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="min-w-0 space-y-4">
            <OrderNextStep orderId={o.id} step={step} stages={stages} current={o.stage} inboxHref={inboxHref} canEdit={canEdit} />
            {blockers.length > 0 && (
              <section aria-label="Что блокирует" className="rounded-card border border-bad/30 bg-bad/[0.05] px-4 py-2.5 text-sm text-bad-text">
                <span className="font-semibold">Что блокирует: </span>{blockers.map((b, i) => <span key={b}>{i > 0 && " · "}⚠ {b}</span>)}
              </section>
            )}
            <section className="card p-4" aria-labelledby="key-h">
              <div className="mb-2 flex items-center justify-between"><h2 id="key-h" className="h2">Ключевое</h2><Link href="?tab=measure" className="text-sm font-semibold text-primary">{sewing ? "Замер" : "Позиции"}</Link></div>
              <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
                <div><dt className="text-xs text-muted">Позиций</dt><dd className="num font-semibold">{o.items.length}{o.items.length > 0 && <span className="font-normal text-muted"> · окон {o.items.reduce((s, i) => s + (i.windows || 0), 0)}</span>}</dd></div>
                {money && <div><dt className="text-xs text-muted">Сумма</dt><dd className="font-semibold"><Money value={totalCents / 100} />{acceptedQuote && <span className="block text-xs font-normal text-muted">из КП №{acceptedQuote.number}</span>}</dd></div>}
                {money && <div><dt className="text-xs text-muted">Долг</dt><dd className={debt > 0 ? "font-semibold text-warn-text" : "font-semibold text-ok-text"}><Money value={Math.max(0, debt) / 100} /></dd></div>}
                {sewing ? <div><dt className="text-xs text-muted">Ткань</dt><dd className="font-semibold">{fabricLabel}</dd></div>
                  : <div><dt className="text-xs text-muted">Забор</dt><dd className="font-semibold">{o.pickupAt ? fmtDateTime(o.pickupAt) : "—"}</dd></div>}
              </dl>
              {o.note && <p className="mt-3 border-t border-line pt-2 text-sm text-ink-2"><span className="text-muted">Заметка: </span>{o.note}</p>}
            </section>
            <section className="card p-4" aria-labelledby="photo-h">
              <div className="mb-2 flex items-center justify-between"><h2 id="photo-h" className="h2">Последние фото</h2><Link href="?tab=files" className="text-sm font-semibold text-primary">Все файлы</Link></div>
              <div className="max-h-56 overflow-hidden"><EntityFiles type="order" id={o.id} /></div>
            </section>
            <section className="card p-4" aria-labelledby="act-h">
              <div className="mb-2 flex items-center justify-between"><h2 id="act-h" className="h2">Последняя активность</h2><Link href="?tab=activity" className="text-sm font-semibold text-primary">Вся активность</Link></div>
              <EntityActivity type="order" id={o.id} compact />
            </section>
          </div>
          <aside className="min-w-0 space-y-4">
            <div className="card p-4">
              {contact ? (
                <>
                  <Link href={`/crm/contacts/${contact.id}`} className="flex items-center gap-3 hover:text-primary"><Avatar name={contact.name} size={40} /><span className="min-w-0"><span className="block truncate font-semibold">{contact.name}</span><span className="num text-xs text-muted">{contact.phone ?? contact.email}</span></span></Link>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <ContactLink kind="tel" value={contact.phone} label="Позвонить" className="min-h-[44px] rounded-lg border border-line px-3" />
                    <ContactLink kind="whatsapp" value={contact.phone} className="min-h-[44px] rounded-lg border border-line px-3" />
                    <ContactLink kind="map" value={o.address} label="Карта" className="min-h-[44px] rounded-lg border border-line px-3" />
                  </div>
                </>
              ) : <p className="text-sm text-bad-text">Клиент этого заказа не найден: возможно, его удалили. Заказ доступен, но связаться с клиентом из него нельзя.</p>}
              {money && <div className="mt-4 grid grid-cols-3 gap-2 border-t border-line pt-3 text-sm">
                <div><div className="text-xs text-muted">Сумма</div><Money value={totalCents / 100} className="font-semibold" /></div>
                <div><div className="text-xs text-muted">Оплачено</div><Money value={paidCents / 100} className="font-semibold" /></div>
                <div><div className="text-xs text-muted">Остаток</div><Money value={debt / 100} className={debt > 0 ? "font-semibold text-warn-text" : "font-semibold text-ok-text"} /></div>
              </div>}
            </div>
            <div className="card p-4">
              <OrderProps orderId={o.id} kind={o.kind} users={activeUsers} fabric={FABRIC_STATUSES.map((f) => ({ key: f.key, label: f.label }))} canEdit={canEdit}
                o={{ assigneeId: o.assigneeId, dueAt: o.dueAt?.toISOString() ?? null, measureAt: o.measureAt?.toISOString() ?? null, pickupAt: o.pickupAt?.toISOString() ?? null, deliveryAt: o.deliveryAt?.toISOString() ?? null, address: o.address, fabricStatus: o.fabricStatus }} />
              <div className="mt-3 border-t border-line pt-3">
                <h3 className="mb-1.5 text-label font-semibold uppercase tracking-wide text-muted">Связано</h3>
                <div className="flex flex-wrap gap-1.5">
                  {contact && <EntityChip type="contact" id={contact.id} label={contact.name} />}
                  {deal && <EntityChip type="deal" id={deal.id} label={deal.title} />}
                  {live && <EntityChip type="quote" id={live.id} label={`КП №${live.number}`} />}
                  {convs[0] && <EntityChip type="conversation" id={convs[0].id} label="Диалог" />}
                </div>
                <p className="mt-2 text-xs text-muted">Создан {dm(o.createdAt)} · вручную</p>
              </div>
            </div>
            <div className="card p-4">
              <div className="mb-2 flex items-center justify-between"><h3 className="text-sm font-semibold">Задачи по заказу</h3>{openTasks.length > 0 && <Link href="?tab=production" className="text-xs font-semibold text-primary">Все ({openTasks.length})</Link>}</div>
              {openTasks.length > 0 && <ul className="mb-2 space-y-1 text-sm">{openTasks.slice(0, 3).map((t) => <li key={t.id} className="flex gap-2"><span className="min-w-0 flex-1 truncate">{t.title}</span>{t.dueAt && <span className={t.overdue ? "text-xs font-semibold text-bad-text" : "text-xs text-muted"}>{dm(new Date(t.dueAt))}</span>}</li>)}</ul>}
              <OrderTaskForm orderId={o.id} users={activeUsers} me={session?.userId ?? null} />
            </div>
            <div className="card p-4" aria-labelledby="links-h">
              <h3 id="links-h" className="mb-2 text-sm font-semibold">Ссылки клиенту</h3>
              <OrderLinksBlock order={o} name={contact?.name ?? null} phone={contact?.phone ?? null} quote={sewing ? live ?? null : null} canEdit={canEdit} money={money} />
            </div>
          </aside>
          {canEdit && (
            <details id="order-fields" className="card p-4 lg:col-span-2" open={!o.address || (!sewing && !o.pickupAt)}>
              <summary className="cursor-pointer text-sm font-semibold">Все поля заказа (форма с черновиком)</summary>
              <div className="mt-3">
                <OrderFields id={o.id} users={activeUsers} fabricStatuses={FABRIC_STATUSES.map((f) => ({ key: f.key, label: f.label }))}
                  phone={contact?.phone ?? null} completedAt={o.completedAt ? fmtDateTime(o.completedAt, { year: true }) : null} totalLocked={accepted} lockedQuoteNo={acceptedQuote?.number ?? null}
                  o={{ address: o.address, note: o.note, total: totalCents / 100, kind: o.kind, assigneeId: o.assigneeId, fabricStatus: o.fabricStatus,
                    measureAt: o.measureAt?.toISOString() ?? null, pickupAt: o.pickupAt?.toISOString() ?? null, dueAt: o.dueAt?.toISOString() ?? null, deliveryAt: o.deliveryAt?.toISOString() ?? null }} />
              </div>
            </details>
          )}
        </div>
      )}

      {tab === "measure" && (
        <section className="card p-4" aria-labelledby="items-h">
          <h2 id="items-h" className="h2 mb-1">{sewing ? "Замер" : "Позиции заказа"}</h2>
          {sewing && <div className="mb-3"><p className="mb-1.5 text-xs font-semibold text-muted">Откуда узнали?</p><HowFoundChips entityType="order" entityId={o.id} readOnly={!canEdit} /></div>}
          {sewing ? <>
            <p className="mb-3 text-xs text-muted">Что и где измерили{o.measureAt ? ` · замер ${fmtDateTime(o.measureAt)}` : ""}. Цены КП вводятся в самом КП: строки заполнятся отсюда.</p>
            <MeasureTable orderId={o.id} initial={o.items} readOnly={!canEdit} />
            {canEdit && o.items.some((i) => i.widthCm && i.heightCm) && <div className="mt-4 border-t border-line pt-3"><QuoteDraftButton orderId={o.id} /><p className="mt-1 text-xs text-muted">Позиции и количества подбираются из замера и каталога, цены берёт система из каталога. Черновик появится в «Решениях».</p></div>}
          </> : <>
            <p className="mb-3 text-xs text-muted">Что забираем в чистку и по какой цене.</p>
            {canEdit ? <ItemsEditor orderId={o.id} initial={o.items} totalCents={totalCents} totalLocked={accepted} />
              : o.items.length === 0 ? <p className="text-sm text-muted">Позиции не заполнены.</p>
              : <ul className="divide-y divide-line text-sm">{o.items.map((it, i) => <li key={i} className="py-2">{it.room}: {it.kind}{it.fabric ? `, ${it.fabric}` : ""}{it.widthCm && it.heightCm ? `, ${it.widthCm}×${it.heightCm} см` : ""}{it.price && money ? <> · <Money value={it.price} /></> : null}</li>)}</ul>}
          </>}
        </section>
      )}

      {tab === "production" && (
        <div className="space-y-4">
          {blockers.length > 0 && <p className="rounded-card border border-bad/30 bg-bad/[0.05] px-4 py-2.5 text-sm font-semibold text-bad-text">Что блокирует: {blockers.join(" · ")}</p>}
          <section className="card" aria-labelledby="prod-h">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2.5">
              <h2 id="prod-h" className="h2">{sewing ? "Этапы производства" : "Задачи по заказу"}</h2>
              {sewing && <span className="text-sm text-muted">Ткань: <span className="font-semibold text-ink">{fabricLabel}</span></span>}
            </div>
            <ProductionTasks orderId={o.id} tasks={tasks} canEdit={canEdit} sewing={sewing} />
          </section>
          <section className="card p-4"><h3 className="mb-2 text-sm font-semibold">Новая задача по заказу</h3><OrderTaskForm orderId={o.id} users={activeUsers} me={session?.userId ?? null} /></section>
          {sewing && canEdit && <section className="card p-4"><OrderProps orderId={o.id} kind={o.kind} users={activeUsers} fabric={FABRIC_STATUSES.map((f) => ({ key: f.key, label: f.label }))} canEdit={canEdit}
            o={{ assigneeId: o.assigneeId, dueAt: o.dueAt?.toISOString() ?? null, measureAt: o.measureAt?.toISOString() ?? null, pickupAt: o.pickupAt?.toISOString() ?? null, deliveryAt: o.deliveryAt?.toISOString() ?? null, address: o.address, fabricStatus: o.fabricStatus }} /></section>}
        </div>
      )}

      {tab === "payment" && money && (
        <div className="flex flex-col gap-5 lg:grid lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="min-w-0">{payments}</div>
          <aside className="space-y-4">
            <div className="card p-4">
              <div className="text-xs text-muted">Сумма заказа</div>
              <div className="text-xl font-semibold"><Money value={totalCents / 100} /></div>
              <p className="mt-1 text-xs text-muted">{acceptedQuote ? `Только для чтения: из КП №${acceptedQuote.number} (v${acceptedQuote.version}). Изменить цену можно новой версией КП.` : sewing ? "Станет только для чтения, когда клиент примет КП." : "Сумма по позициям химчистки."}</p>
            </div>
            {(canInvoice || orderInvoices.length > 0) && (
              <div className="card p-4" data-order-invoices>
                <h3 className="mb-2 text-sm font-semibold">Счета</h3>
                {orderInvoices.length > 0 && <ul className="mb-3 divide-y divide-line text-sm">{orderInvoices.map((i) => <li key={i.id} className="flex items-center justify-between gap-2 py-2"><Link className="font-semibold text-primary" href={`/finance/invoices/${i.id}`}>{i.number ?? "Черновик"}</Link><span className="num text-muted">{fmtMoney(i.totalCents)}</span></li>)}</ul>}
                {canInvoice && <CreateInvoiceButton from="order" id={o.id} className="btn-ghost w-full" label={orderInvoices.length ? "Открыть счёт" : "Выставить счёт"} />}
              </div>
            )}
            {sewing && (
              <div className="card p-4">
                <h3 className="mb-2 text-sm font-semibold">Версии КП</h3>
                {quotes.length === 0 ? (
                  <><p className="text-sm text-muted">КП ещё нет. Соберите его из результата замера и отправьте клиенту ссылкой.</p>{canEdit && <div className="mt-3"><CreateQuoteButton orderId={o.id} className="btn-ghost w-full" label="Собрать КП" /></div>}</>
                ) : (
                  <ul className="divide-y divide-line text-sm">
                    {quotes.map((q) => (
                      <li key={q.id} className="flex items-center gap-2 py-2">
                        <span className="num font-semibold">v{q.version}</span><span className="min-w-0 flex-1"><span className="block truncate">№{q.number}{q.sentAt ? ` · отправлено ${dm(q.sentAt)}` : ""}</span>{viewStats.get(q.id) && <span className="block truncate text-xs text-muted">открыто {viewStats.get(q.id)!.views} · последний раз {viewStats.get(q.id)!.lastSeenAt ? dm(viewStats.get(q.id)!.lastSeenAt!, true) : "—"}</span>}</span>
                        <Pill tone={q.status === "accepted" ? "ok" : q.status === "declined" ? "bad" : q.status === "sent" ? "info" : "neutral"}>{QUOTE_STATUS_LABEL[q.status]}</Pill>
                      </li>
                    ))}
                  </ul>
                )}
                {quote && <Link href={`/orders/${o.id}/quote`} className="btn-ghost mt-3 w-full">{canEdit && quote.status === "draft" ? "Редактировать КП" : "Открыть КП"}</Link>}
                {liveTotals && <p className="mt-2 text-xs text-muted">Действующее КП: <Money value={liveTotals.total / 100} /> · предоплата <Money value={liveTotals.prepay / 100} /></p>}
              </div>
            )}
          </aside>
        </div>
      )}

      {tab === "files" && <EntityFiles type="order" id={o.id} tags={["замер", "ткань", "производство", "монтаж", "документы"]} preset="order" />}

      {tab === "activity" && (
        <div className="space-y-6">
          <EntityActivity type="order" id={o.id} />
          <section>
            <h3 className="mb-2 text-sm font-semibold">История заказа</h3>
            <ol className="card divide-y divide-line">
              {acts.length === 0 && <li className="px-4 py-3 text-sm text-muted">Здесь появятся оплаты и смена этапов.</li>}
              {acts.map((a) => <li key={a.id} className="px-4 py-2.5 text-sm">{a.text}<div className="text-xs text-muted">{dm(a.createdAt, true)}{a.actor !== "system" && `, ${a.actor}`}</div></li>)}
            </ol>
          </section>
        </div>
      )}
    </div>
  );
}
