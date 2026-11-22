import Link from "next/link";
import { notFound } from "next/navigation";
import { isUuid } from "@/lib/http";
import { and, asc, desc, eq, inArray, or } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { CHANNEL_LABEL } from "@/lib/crm/constants";
import { loadPipelines } from "@/lib/crm/pipelines";
import { dealExtras, isBitrixDeal } from "@/lib/import/bitrix/card";
import { BitrixCompany, BitrixFields, BitrixHistory, BitrixRows } from "@/components/crm/bitrix-deal";
import { computeTotals, QUOTE_STATUS_LABEL } from "@/lib/quote";
import { liveQuoteOf, orderNextStep, orderStepHref } from "@/lib/orders/next-step";
import { SYNCED_PIPES } from "@/lib/orders/deal-sync";
import { fmtMoney, toCents } from "@/lib/money";
import { dm } from "@/lib/time";
import { BizChip, Avatar, Icon, Pill } from "@/components/ui";
import { StatusPill } from "@/components/ui/status-pill";
import { DealStepper, DealOutcome, DealAmountCheck } from "@/components/crm/deal-actions";
import { HowFoundChips } from "@/components/crm/how-found-chips";
import { DealProps } from "@/components/crm/deal-card";
import { TaskCheck } from "@/components/crm/forms";
import { ContextActions } from "@/components/inbox/thread";
import { EntityHeader, HeaderChip, EntityChip, EntityTabs, NextStep, type NextStepAction } from "@/components/entity";
import { pickTab } from "@/components/entity/tab-key";
import { EntityActivity, EntityFiles } from "@/components/activity";
import { t as tl } from "@/i18n";

export const dynamic = "force-dynamic";
const TABS = ["overview", "quotes", "files", "activity"] as const;
const DAY = 86_400_000;

export default async function DealPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  if (!isUuid(id)) notFound();
  const [deal] = await db().select().from(schema.deals).where(eq(schema.deals.id, id));
  if (!deal) notFound();
  const [[contact], tasks, convs, orders, session, users] = await Promise.all([
    db().select().from(schema.contacts).where(eq(schema.contacts.id, deal.contactId)),
    db().select().from(schema.tasks).where(and(eq(schema.tasks.dealId, id), eq(schema.tasks.done, false))).orderBy(asc(schema.tasks.dueAt)),
    db().select().from(schema.conversations).where(and(eq(schema.conversations.contactId, deal.contactId), eq(schema.conversations.business, deal.business))).orderBy(desc(schema.conversations.lastMessageAt)).limit(1),
    db().select().from(schema.orders).where(eq(schema.orders.dealId, id)).orderBy(desc(schema.orders.createdAt)),
    getSession(),
    db().select({ id: schema.users.id, name: schema.users.name, active: schema.users.active }).from(schema.users),
  ]);
  const quotes = await db().select().from(schema.quotes).where(orders.length ? or(eq(schema.quotes.dealId, id), inArray(schema.quotes.orderId, orders.map((o) => o.id))) : eq(schema.quotes.dealId, id)).orderBy(desc(schema.quotes.createdAt));
  const [pk, sk] = deal.stage.split(":");
  const pipes = await loadPipelines([deal.business]);
  const pipe = pipes.find((p) => p.key === pk) ?? pipes[0];
  const stageDef = pipe.stages.find((s) => s.key === sk);
  const bx = isBitrixDeal(deal) ? await dealExtras(deal) : null;
  const isOwner = session?.role === "owner";
  const sourceText = deal.sourceDetail ?? (deal.source ? CHANNEL_LABEL[deal.source] : null);
  const now = new Date();
  const tab = pickTab(sp.tab, TABS);
  const canEdit = !!session && session.role !== "viewer";
  const inbox = convs[0] ? `/inbox/${convs[0].id}` : `/inbox/new?contact=${deal.contactId}`;
  const daysInStage = Math.floor((now.getTime() - deal.stageChangedAt.getTime()) / DAY);
  const stale = deal.status === "open" && !!stageDef?.slaDays && daysInStage > stageDef.slaDays;
  // Действующий заказ сделки: последний неотменённый (иначе последний). «Что дальше» сделки берётся из него.
  const order = orders.find((o) => o.stage !== "cancelled") ?? orders[0];
  const hs = deal.business === "homestory";
  const newOrder = `/orders/new?contact=${deal.contactId}&deal=${deal.id}`;
  const owner = deal.ownerId ? users.find((u) => u.id === deal.ownerId)?.name ?? null : null;
  const orderQuotes = order ? quotes.filter((q) => q.orderId === order.id) : [];
  const oq = liveQuoteOf(orderQuotes);
  const oStep = order ? orderNextStep({
    kind: order.kind, stage: order.stage, measured: order.items.some((i) => !!i.widthCm && !!i.heightCm), now,
    totalCents: toCents(order.total), paidCents: toCents(order.paid), prepaidCents: toCents(order.prepaid), fabricStatus: order.fabricStatus, pickupAt: order.pickupAt,
    quote: oq ? { status: oq.status as "draft" | "sent" | "accepted" | "declined", sentAt: oq.sentAt, number: oq.number } : null,
  }) : null;
  const synced = pk in SYNCED_PIPES;

  // Сверка суммы: сделка против КП (принятого, иначе действующего) или суммы заказа.
  const acceptedQ = orderQuotes.find((q) => q.status === "accepted");
  const refQ = acceptedQ ?? (oq && oq.status !== "declined" ? oq : null);
  const refQCents = acceptedQ && order ? toCents(order.total) : refQ ? (await computeTotals(refQ)).total : 0;
  const amountRef = refQ && refQCents > 0 ? { cents: refQCents, quote: refQ.number, draft: refQ.status === "draft" }
    : order && toCents(order.total) > 0 ? { cents: toCents(order.total), order: order.number } : null;
  const dealCents = toCents(deal.value);
  const amountMismatch = hs && deal.status !== "lost" && !!amountRef && amountRef.cents !== dealCents;

  // «Что дальше» сделки — детерминированно по статусу, бизнесу и связанному заказу.
  let situation: string, primary: NextStepAction | undefined, why: string | undefined;
  const others: NextStepAction[] = [{ label: tl("common.common.napisatKlientu"), href: inbox }];
  const orderPrimary = order && oStep ? (["ask_review", "reopen"].includes(oStep.key) ? { label: tl("clients.id.otkrytZakaz", { number: order.number }), href: `/orders/${order.id}` } : { label: oStep.label, href: orderStepHref(order.id, oStep.key) }) : undefined;
  if (deal.status === "lost") { situation = tl("clients.id.sdelkaProigrana", { lostReason: deal.lostReason ? `: ${deal.lostReason}` : "" }); }
  else if (deal.status === "won") {
    situation = hs ? (order && oStep ? tl("clients.dealSync.wonOrderSituation", { number: order.number, situation: oStep.situation }) : tl("clients.id.sdelkaVyigranaZakazaEsche")) : tl("clients.id.sdelkaVyigrana");
    primary = hs ? (orderPrimary ?? { label: tl("common.common.sozdatZakaz"), href: newOrder }) : undefined;
  } else if (hs) {
    if (order && oStep) {
      // Этап сделки может отставать (воронка из Bitrix или заказ старше правила): ситуацию и кнопку даёт заказ, а не этап сделки.
      situation = tl("clients.dealSync.orderSituation", { number: order.number, situation: oStep.situation });
      primary = orderPrimary;
      why = synced ? tl("clients.dealSync.autoNote") : tl("clients.dealSync.bitrixNote");
      if (primary?.href !== `/orders/${order.id}`) others.unshift({ label: tl("clients.id.otkrytZakaz", { number: order.number }), href: `/orders/${order.id}` });
    }
    else { situation = tl("clients.id.zakazaSZameromEsche", { label: stageDef?.label ?? tl("clients.common.etap") }); primary = { label: tl("clients.id.sozdatZakazZamer"), href: newOrder }; }
  } else {
    situation = tl("clients.id.t", { label: stageDef?.label ?? tl("clients.common.etap"), expectedAt: deal.expectedAt ? tl("clients.id.sleduyuschiyShag", { expectedAt: dm(deal.expectedAt) }) : "" });
    primary = sk === "interest" || sk === "first_booked" ? { label: tl("clients.id.zapisatNaVizit"), href: `/bookings/new?contact=${deal.contactId}` } : { label: tl("common.common.napisatKlientu"), href: inbox };
    if (primary.href === inbox) others.shift();
  }
  if (stale && !(hs && order)) situation += tl("clients.id.vEtapeDnNorma", { daysInStage, slaDays: stageDef!.slaDays });
  if (hs && deal.status === "open" && order) others.push({ label: tl("clients.id.escheOdinZakaz"), href: newOrder });

  return (
    <div className="page-wide">
      <EntityHeader back={{ href: `/crm/deals?p=${pk}`, label: pipe.label }} title={deal.title}
        status={<StatusPill tone={deal.status === "won" ? "done" : deal.status === "lost" ? "problem" : stale ? "waiting" : "progress"}>{deal.status === "won" ? tl("clients.common.vyigrana") : deal.status === "lost" ? tl("clients.common.proigrana") : stageDef?.label ?? deal.stage}</StatusPill>}
        meta={<>
          <BizChip biz={deal.business} />
          {bx && <HeaderChip title={tl("orders.bitrix.card.badgeHint")}>{bx.number ? tl("orders.bitrix.card.badgeN", { n: bx.number }) : tl("orders.bitrix.fromBitrix")}</HeaderChip>}
          {Number(deal.value) > 0 && <HeaderChip title={tl("common.common.summa")}>{fmtMoney(toCents(deal.value))}</HeaderChip>}
          {owner && <HeaderChip title={tl("common.common.otvetstvennyy")}>@{owner}</HeaderChip>}
          {deal.status === "open" && <HeaderChip tone={stale ? "warn" : undefined} title={tl("clients.id.dneyVEtape")}>{daysInStage === 0 ? tl("clients.dealSync.stageToday") : tl("clients.dealSync.daysOnStage", { n: daysInStage })}</HeaderChip>}
          <span>{tl("clients.id.sozdana", { createdAt: dm(deal.createdAt) })}{sourceText && tl("clients.id.istochnik", { channellabel: sourceText })}</span>
        </>}
        actions={canEdit ? <DealOutcome id={deal.id} status={deal.status} business={deal.business} contactId={deal.contactId} quiet /> : undefined} />
      <div className="mb-4"><DealStepper id={deal.id} stages={pipe.stages.filter((s) => s.semantics === "process").map((s) => ({ key: `${pk}:${s.key}`, label: s.label }))} current={deal.stage} status={deal.status} measureHref={hs && !order && pk === "hs_sewing" ? newOrder : undefined} /></div>

      <EntityTabs active={tab} tabs={[{ key: "overview", label: tl("common.common.obzor") }, { key: "quotes", label: tl("clients.common.kp"), count: quotes.length }, { key: "files", label: tl("common.common.fayly") }, { key: "activity", label: tl("common.common.aktivnost") }]} />

      {tab === "overview" && (
        <div className="flex flex-col gap-5 lg:grid lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="min-w-0 space-y-4">
            <NextStep situation={situation} primary={primary} others={others} why={why ?? (stale ? tl("clients.id.sdelkaDolsheNormyV") : undefined)} />
            {amountMismatch && amountRef && (
              <DealAmountCheck id={deal.id} refCents={amountRef.cents} canEdit={canEdit}
                text={"quote" in amountRef
                  ? (amountRef.draft ? tl("clients.dealSync.amountQuoteDraft", { deal: fmtMoney(dealCents, { decimals: "auto" }), ref: fmtMoney(amountRef.cents, { decimals: "auto" }), number: amountRef.quote }) : tl("clients.dealSync.amountQuote", { deal: fmtMoney(dealCents, { decimals: "auto" }), ref: fmtMoney(amountRef.cents, { decimals: "auto" }), number: amountRef.quote }))
                  : tl("clients.dealSync.amountOrder", { deal: fmtMoney(dealCents, { decimals: "auto" }), ref: fmtMoney(amountRef.cents, { decimals: "auto" }), number: amountRef.order })}
                label={"quote" in amountRef ? tl("clients.dealSync.takeFromQuote") : tl("clients.dealSync.takeFromOrder")} />
            )}
            {deal.lostReason && deal.status === "lost" && <p className="rounded-lg bg-bad/5 px-4 py-3 text-sm text-bad-text">{tl("clients.id.prichinaProigrysha", { lostReason: deal.lostReason })}</p>}
            {bx && <BitrixFields x={bx} dealId={deal.id} owner={isOwner} />}
            {bx && <BitrixRows x={bx} />}
            {bx && <BitrixHistory x={bx} />}
            <section className="card p-4" aria-labelledby="act-h">
              <div className="mb-2 flex items-center justify-between"><h2 id="act-h" className="h2">{tl("common.common.poslednyayaAktivnost")}</h2><Link href="?tab=activity" className="text-sm font-semibold text-primary">{tl("common.common.vsyaAktivnost")}</Link></div>
              <EntityActivity type="deal" id={deal.id} compact />
            </section>
          </div>
          <aside className="min-w-0 space-y-4">
            <div className="card p-4">
              <Link href={`/crm/contacts/${contact.id}`} className="flex items-center gap-3 hover:text-primary"><Avatar name={contact.name} size={40} /><span className="min-w-0"><span className="block truncate font-semibold">{contact.name}</span><span className="num text-xs text-muted">{contact.phone ?? contact.email}</span></span></Link>
              {convs[0] && <Link href={`/inbox/${convs[0].id}`} className="btn-ghost mt-3 w-full"><Icon name="chat" className="h-4 w-4" />{tl("clients.id.otkrytPerepisku")}</Link>}
            </div>
            <div className="card p-4">
              <DealProps id={deal.id} title={deal.title} valueCents={toCents(deal.value)} expectedAt={deal.expectedAt?.toISOString() ?? null} source={sourceText ? `${sourceText}${deal.campaign ? ` · ${deal.campaign}` : ""}` : null} owner={owner} ownerId={deal.ownerId} people={users.filter((u) => u.active || u.id === deal.ownerId).map((u) => ({ value: u.id, label: u.name }))} canEdit={canEdit && deal.status === "open"} />
              <div className="mt-3 border-t border-line pt-3">
                <h3 className="mb-1.5 text-label font-semibold tracking-wide text-muted">{tl("common.common.otkudaUznali")}</h3>
                <HowFoundChips entityType="deal" entityId={deal.id} readOnly={!canEdit} />
              </div>
              <div className="mt-3 border-t border-line pt-3">
                <h3 className="mb-1.5 text-label font-semibold tracking-wide text-muted">{tl("common.common.svyazano")}</h3>
                <div className="flex flex-wrap gap-1.5">
                  <EntityChip type="contact" id={contact.id} label={contact.name} />
                  {orders.map((o) => <EntityChip key={o.id} type="order" id={o.id} label={tl("common.common.zakaz", { number: o.number })} />)}
                  {convs[0] && <EntityChip type="conversation" id={convs[0].id} label={tl("common.common.dialog")} />}
                </div>
              </div>
            </div>
            {bx && <BitrixCompany x={bx} owner={isOwner} />}
            <div className="card p-4"><div className="mb-3 text-sm font-semibold">{tl("clients.id.zadachaIliDeystvie")}</div><ContextActions contactId={contact.id} business={deal.business} contactName={contact.name} dealId={deal.id} /></div>
            {tasks.length > 0 && <div className="card divide-y divide-line">{tasks.map((t) => <TaskCheck key={t.id} id={t.id} done={t.done} title={t.title} sub={t.dueAt ? tl("common.common.do", { dueAt: dm(t.dueAt, true) }) : undefined} overdue={!!t.dueAt && t.dueAt < now} />)}</div>}
          </aside>
        </div>
      )}

      {tab === "quotes" && (
        <section className="max-w-3xl">
          {quotes.length === 0 ? (
            <div className="card px-4 py-5 text-sm text-muted">{tl("clients.id.kpEscheNet")}{hs ? (order ? <>{tl("clients.id.kpSobiraetsyaVZakaze")}<Link className="font-semibold text-primary" href={`/orders/${order.id}?tab=payment`}>{tl("clients.id.zakaz3", { number: order.number })}</Link>.</> : <>{tl("clients.id.snachala")}<Link className="font-semibold text-primary" href={newOrder}>{tl("clients.id.sozdayteZakazSZamerom")}</Link>.</>) : tl("clients.id.dlyaEtoyVoronkiKp")}</div>
          ) : (
            <ul className="card divide-y divide-line">
              {quotes.map((q) => (
                <li key={q.id}><Link href={q.orderId ? `/orders/${q.orderId}/quote` : `/orders?quote=${q.id}`} className="row-link">
                  <span className="num font-semibold">v{q.version}</span><span className="min-w-0 flex-1 truncate text-sm">№{q.number}{q.sentAt ? tl("common.common.otpravleno", { sentAt: dm(q.sentAt) }) : ""}</span>
                  <Pill tone={q.status === "accepted" ? "ok" : q.status === "declined" ? "bad" : q.status === "sent" ? "info" : "neutral"}>{QUOTE_STATUS_LABEL[q.status]}</Pill>
                </Link></li>
              ))}
            </ul>
          )}
        </section>
      )}

      {tab === "files" && <EntityFiles type="deal" id={deal.id} />}

      {/* Одна лента: комментарии, изменения и история сделки (этапы, заказ, оплаты) — в «Активности». */}
      {tab === "activity" && <EntityActivity type="deal" id={deal.id} />}
    </div>
  );
}
