import { ContactPasses } from "@/components/passes";
import Link from "next/link";
import { notFound } from "next/navigation";
import clsx from "clsx";
import { and, asc, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { BIZ } from "@/lib/scope";
import { CHANNEL_LABEL, ORDER_STAGE_LABEL, ORDER_KIND_LABEL, stageLabel } from "@/lib/crm/constants";
import { QUOTE_STATUS_LABEL } from "@/lib/quote";
import { listPasses } from "@/lib/crm/passes";
import { fmtMoney, toCents } from "@/lib/money";
import { ago, dm, hm } from "@/lib/time";
import { getSession } from "@/lib/auth";
import { Avatar, BizChip, ChannelIcon, Money, Pill, Icon } from "@/components/ui";
import { StatusPill } from "@/components/ui/status-pill";
import { ContactLink, telHref } from "@/components/ui/contact-link";
import { isUuid } from "@/lib/http";
import { getScope } from "@/lib/scope";
import { ContactEditor, TaskCheck } from "@/components/crm/forms";
import { ContextActions } from "@/components/inbox/thread";
import { EntityHeader, EntityChip, EntityTabs, NextStep } from "@/components/entity";
import { pickTab } from "@/components/entity/tab-key";
import { EntityActivity, EntityFiles } from "@/components/activity";
import { ContactProfile } from "@/components/crm/contact-profile";
import { contactNextStep } from "@/components/crm/contact-next-step";
import { contactBookings } from "@/components/bookings/data";
import { BookingSheet } from "@/components/bookings/booking-sheet";
import type { ContactProfile as Profile } from "@/lib/db/schema";
import { can as canDo, seesTotals } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { ConsentsBlock } from "@/components/consent/consents-block";
import { HealthBlock } from "@/components/consent/health-block";
import { HealthBadgePill } from "@/components/consent/health-badge";
import { healthBadge } from "@/lib/health/service";
import { canSeeBadge } from "@/lib/health/access";
import { DuplicateBanner, UndoMerges } from "@/components/crm/dedupe";
import { ReachBlock } from "@/components/crm/reach";
import { ClientHistory, pickHistoryFilter } from "@/components/crm/history";
import { t as tl } from "@/i18n";

export const dynamic = "force-dynamic";

const TABS = ["overview", "polar", "homestory", "history", "files", "activity"] as const;
const INACTIVE_DAYS = 90;

const isPolarOf = (c: { businesses: string[] }, bookings: number) => c.businesses.includes("polar") || bookings > 0;

export default async function ContactPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string; f?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  if (!isUuid(id)) notFound();
  const [contact] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, id));
  if (!contact) notFound();
  const now = new Date();
  const [convs, deals, orders, bookings, tasks, passes, attendedRows, [next], session, scope] = await Promise.all([
    db().select().from(schema.conversations).where(eq(schema.conversations.contactId, id)).orderBy(desc(schema.conversations.lastMessageAt)),
    db().select().from(schema.deals).where(eq(schema.deals.contactId, id)).orderBy(desc(schema.deals.createdAt)),
    db().select().from(schema.orders).where(eq(schema.orders.contactId, id)).orderBy(desc(schema.orders.createdAt)),
    contactBookings(id, 20),
    db().select().from(schema.tasks).where(and(eq(schema.tasks.contactId, id), eq(schema.tasks.done, false))).orderBy(asc(schema.tasks.dueAt)),
    listPasses({ contactId: id }),
    db().select({ at: schema.bookings.startsAt }).from(schema.bookings).where(and(eq(schema.bookings.contactId, id), eq(schema.bookings.status, "attended"))).orderBy(asc(schema.bookings.startsAt)),
    db().select({ id: schema.bookings.id, at: schema.bookings.startsAt, title: schema.bookings.serviceTitle }).from(schema.bookings).where(and(eq(schema.bookings.contactId, id), eq(schema.bookings.status, "booked"), gt(schema.bookings.startsAt, now))).orderBy(asc(schema.bookings.startsAt)).limit(1),
    getSession(), getScope(),
  ]);
  const estimates = await db().select({ id: schema.estimates.id, number: schema.estimates.number, title: schema.estimates.title, status: schema.estimates.status, totalCents: schema.estimates.totalCents })
    .from(schema.estimates).where(eq(schema.estimates.contactId, id)).orderBy(desc(schema.estimates.updatedAt)).limit(20);
  const quotes = orders.length ? await db().select().from(schema.quotes).where(inArray(schema.quotes.orderId, orders.map((o) => o.id))).orderBy(desc(schema.quotes.createdAt)) : [];
  const [polarPaid] = await db().select({ s: sql<string>`coalesce(sum(amount),0)::text` }).from(schema.payments).where(and(eq(schema.payments.contactId, id), eq(schema.payments.business, "polar"), sql`voided_at is null`));
  const [hsPaid] = await db().select({ s: sql<string>`coalesce(sum(amount),0)::text` }).from(schema.payments).where(and(eq(schema.payments.contactId, id), eq(schema.payments.business, "homestory"), sql`voided_at is null`));

  const flags = await loadFeatureFlags();
  const totals = seesTotals(session);
  // Polar: из чего складывается «Оплачено всего» (аудит w6) и сертификаты клиента.
  const [polarPays, certs] = isPolarOf(contact, bookings.length) ? await Promise.all([
    totals ? db().select().from(schema.payments).where(and(eq(schema.payments.contactId, id), eq(schema.payments.business, "polar"))).orderBy(desc(schema.payments.paidAt)).limit(50) : Promise.resolve([]),
    db().select().from(schema.certificates).where(eq(schema.certificates.contactId, id)).orderBy(desc(schema.certificates.createdAt)).limit(20),
  ]) : [[], []];
  const METHOD: Record<string, string> = { cash: tl("orders.paySheet.nalichnye"), card: tl("orders.paySheet.karta"), transfer: tl("orders.paySheet.perevod"), other: tl("common.common.drugoe") };
  const payFor = (p: (typeof polarPays)[number]) => [
    p.passId ? passes.find((x) => x.id === p.passId)?.title : null,
    p.bookingId ? bookings.find((b) => b.id === p.bookingId)?.serviceTitle : null,
    ...p.lines.map((l) => l.title),
    p.note || null,
  ].filter(Boolean).join(" · ");
  const showData = !!session && canDo(session, "data.manage") && flags["data.wizard"] !== false;
  // `ui.owner_v2`: сверху сводка, форма правки свёрнута до нажатия «Изменить данные».
  const v2 = flags["ui.owner_v2"] === true;
  const tab = pickTab(sp.tab, TABS);
  const isPolar = isPolarOf(contact, bookings.length);
  const isHs = contact.businesses.includes("homestory") || orders.length > 0;
  const primaryBiz = scope !== "all" && (contact.businesses.length === 0 || contact.businesses.includes(scope)) ? scope : contact.businesses[0] ?? "polar";
  const debtOrders = orders.filter((o) => o.stage !== "cancelled" && toCents(o.total) - toCents(o.paid) > 0);
  const debtCents = debtOrders.reduce((s, o) => s + toCents(o.total) - toCents(o.paid), 0);
  const activePass = passes.find((p) => p.status === "active");
  const inbox = convs[0] ? `/inbox/${convs[0].id}` : `/inbox/new?contact=${contact.id}`;
  const overdue = tasks.find((t) => t.dueAt && t.dueAt < now) ?? null;
  const step = contactNextStep({ debtCents, debtOrderNo: debtOrders[0]?.number ?? null, polar: isPolar, attended: attendedRows.map((r) => r.at), nextBookingAt: next?.at ?? null, unreadConversation: convs.some((c) => c.unread > 0), now, overdueTask: overdue ? { title: overdue.title, dueAt: overdue.dueAt! } : null });
  const stepAction = step.key === "remind_debt" ? { label: step.label!, href: debtOrders[0] ? `/orders/${debtOrders[0].id}?tab=payment` : inbox }
    : step.key === "overdue_task" && overdue ? { label: step.label!, href: `/tasks?task=${overdue.id}` }
    : step.key === "winback" || step.key === "reply" ? { label: step.label!, href: inbox }
    : step.key === "book_next" ? { label: step.label!, href: `/bookings/new?contact=${contact.id}` } : undefined;
  const lastVisit = attendedRows.length ? attendedRows[attendedRows.length - 1].at : contact.lastVisitAt;
  const inactive = now.getTime() - contact.lastActivityAt.getTime() > INACTIVE_DAYS * 86_400_000;
  const lastConv = convs[0];
  const canEditProfile = !!session && session.role !== "viewer";
  const profile = contact.profile as Profile;
  // 4C: health badge in the header (colour + words, never details); only for roles with `health.badge.read`
  const badge = isPolar && canSeeBadge(session) ? await healthBadge(id) : null;

  // «Ближайшее» — выезд с датой (замер, забор, монтаж), а не заказ без даты.
  const nextVisit = orders.filter((o) => !["done", "cancelled"].includes(o.stage))
    .flatMap((o) => [o.measureAt, o.pickupAt, o.deliveryAt].filter((d): d is Date => !!d && d > now).map((at) => ({ o, at })))
    .sort((a, b) => a.at.getTime() - b.at.getTime())[0] ?? null;

  const tabs = [
    { key: "overview", label: tl("common.common.obzor") },
    ...(isPolar ? [{ key: "polar", label: tl("clients.id.polarZapisiIAbonementy"), count: bookings.filter((b) => b.status === "booked").length }] : []),
    ...(isHs ? [{ key: "homestory", label: tl("clients.id.homestoryZakazyIKp"), count: orders.filter((o) => !["done", "cancelled"].includes(o.stage)).length, alert: debtCents > 0 }] : []),
    { key: "history", label: tl("dedupe.history.tab") },
    { key: "files", label: tl("common.common.fayly") },
    { key: "activity", label: tl("common.common.aktivnost") },
  ];
  const active = tabs.some((t) => t.key === tab) ? tab : "overview";

  return (
    <div className="page-wide">
      <EntityHeader back={{ href: "/crm/contacts", label: tl("clients.common.klienty") }}
        title={<span className="inline-flex items-center gap-3"><Avatar name={contact.name} size={40} /><span>{contact.name || tl("clients.common.bezImeni")}</span></span>}
        status={<span className="flex flex-wrap items-center gap-1.5"><StatusPill tone={inactive ? "muted" : "done"}>{inactive ? tl("clients.id.neaktivnyy") : tl("clients.id.aktivnyy")}</StatusPill>{contact.businesses.map((b) => <BizChip key={b} biz={b} />)}{badge && <HealthBadgePill badge={badge.badge} expired={badge.expired} />}</span>}
        meta={<>
          <span>{contact.language.toUpperCase()}</span>
          {lastConv && <><span aria-hidden>·</span><span className="inline-flex items-center gap-1"><ChannelIcon channel={lastConv.channel} className="h-3.5 w-3.5" />{CHANNEL_LABEL[lastConv.channel]}</span></>}
          {contact.email && <><span aria-hidden>·</span><span>✉ {contact.email}</span></>}
          {contact.source && <><span aria-hidden>·</span><span>{tl("clients.id.prishelIz", { channellabel: CHANNEL_LABEL[contact.source] })}</span></>}
          {contact.birthday && <><span aria-hidden>·</span><span>🎂 {dm(new Date(`${contact.birthday}T12:00:00Z`))}</span></>}
        </>}
        actions={<>
          {telHref(contact.phone) && <a href={telHref(contact.phone)!} className="btn-ghost min-h-[44px] min-w-[44px] justify-center" aria-label={tl("common.common.pozvonit", { phone: contact.phone })}><Icon name="phone" className="h-4 w-4" /></a>}
          <Link href={inbox} className="btn-ghost min-h-[44px]"><Icon name="chat" className="h-4 w-4" />{convs[0] ? tl("clients.id.napisat") : tl("clients.id.zapisatObraschenie")}</Link>
          {isPolar && <Link href={`/bookings/new?contact=${contact.id}`} className="btn-ghost min-h-[44px] max-sm:hidden">{tl("clients.id.zapis")}</Link>}
          {isHs && <Link href={`/orders/new?contact=${contact.id}`} className="btn-ghost min-h-[44px] max-sm:hidden">{tl("clients.id.zakaz")}</Link>}
        </>} />

      <p className="-mt-2 mb-4 flex flex-wrap gap-x-3 gap-y-1 text-sm text-ink-2" aria-label={tl("clients.common.svodka")}>
        {([
          totals && <span key="ltv">{tl("clients.id.oplachenoVsego")}{isPolar ? <Link href="?tab=polar#payments" className="font-bold hover:text-primary hover:underline"><Money value={contact.ltv} /></Link> : <b><Money value={contact.ltv} /></b>}{(isPolar && isHs) && <span className="text-muted"> (Polar {fmtMoney(toCents(polarPaid?.s ?? "0"))} · HomeStory {fmtMoney(toCents(hsPaid?.s ?? "0"))})</span>}</span>,
          isPolar && <span key="visits">{tl("clients.id.vizitov")}<b className="num">{contact.visits || attendedRows.length}</b></span>,
          lastVisit && <span key="last">{tl("clients.id.posledniy", { lastVisit: dm(lastVisit) })}</span>,
          <span key="debt" className={debtCents > 0 ? "font-semibold text-warn-text" : ""}>{tl("clients.id.dolg", { debtCents: fmtMoney(debtCents) })}</span>,
          activePass && <span key="pass">{tl("clients.id.abonement")}{activePass.total === null ? tl("common.common.bezlimit") : `${activePass.attended}/${activePass.total}`}</span>,
          <span key="act" className="text-muted">{lastActivityText(contact.lastActivityAt, now)}</span>,
        ].filter(Boolean) as React.ReactElement[]).flatMap((el, i) => (i === 0 ? [el] : [<span key={`dot${i}`} aria-hidden className="text-muted">·</span>, el]))}
      </p>

      <div className="mb-4"><NextStep situation={step.situation} why={step.why} primary={stepAction}
        others={[{ label: tl("clients.common.zapisatZvonokIliSoobschenie"), href: `/inbox/new?contact=${contact.id}` }, ...(isPolar ? [{ label: tl("clients.id.zapisVPolar"), href: `/bookings/new?contact=${contact.id}` }] : []), ...(isHs ? [{ label: tl("clients.id.zakazHomestory"), href: `/orders/new?contact=${contact.id}` }] : [])].filter((o) => o.href !== stepAction?.href)} /></div>

      <div id="duplicate"><DuplicateBanner contactId={contact.id} /></div>

      <EntityTabs tabs={tabs} active={active} />

      {active === "overview" && (
        <div className="flex flex-col gap-5 lg:grid lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="min-w-0 space-y-4">
            <section className="card p-4"><ContactProfile contactId={contact.id} profile={profile as Record<string, string>} birthday={contact.birthday} locked={!canEditProfile} /></section>
            <section className="card p-4" aria-labelledby="now-h">
              <h2 id="now-h" className="h2 mb-2">{tl("clients.id.seychas")}</h2>
              <div className="grid gap-3 text-sm sm:grid-cols-2">
                <div><div className="text-xs text-muted">{tl("clients.common.otkrytyeZadachi")}</div>{tasks.length === 0 ? <div className="text-muted">{tl("clients.common.net")}</div> : <ul className="mt-1 space-y-0.5">{tasks.slice(0, 3).map((t) => <li key={t.id} className="flex gap-2"><span className="min-w-0 flex-1 truncate">{t.title}</span>{t.dueAt && <span className={clsx("text-xs", t.dueAt < now ? "font-semibold text-bad-text" : "text-muted")}>{dm(t.dueAt)}</span>}</li>)}</ul>}</div>
                <div><div className="text-xs text-muted">{tl("clients.id.blizhayshee")}</div>
                  {next ? <Link href={`?booking=${encodeURIComponent(next.id)}`} scroll={false} className="font-semibold text-primary hover:underline">{dm(next.at)}, {hm(next.at)} · {next.title}</Link>
                    : nextVisit ? <Link href={`/orders/${nextVisit.o.id}`} className="font-semibold text-primary hover:underline">{tl("clients.dealSync.nextVisit", { number: nextVisit.o.number, when: `${dm(nextVisit.at)}, ${hm(nextVisit.at)}`, stage: ORDER_STAGE_LABEL[nextVisit.o.stage] })}</Link>
                    : <div className="text-muted">{tl("clients.id.nichegoNeZaplanirovano")}</div>}</div>
                <div className="sm:col-span-2"><div className="text-xs text-muted">{tl("clients.id.posledneeObschenie")}</div>{lastConv ? <Link href={`/inbox/${lastConv.id}`} className="flex items-center gap-1.5 hover:text-primary"><ChannelIcon channel={lastConv.channel} className="h-4 w-4 text-muted" /><span className="min-w-0 flex-1 truncate">{lastConv.lastPreview || CHANNEL_LABEL[lastConv.channel]}</span><span className="num text-xs text-muted">{ago(lastConv.lastMessageAt, now)}</span></Link> : <div className="text-muted">{tl("clients.id.perepiskiNet")}</div>}</div>
              </div>
            </section>
            <section className="card p-4" aria-labelledby="act-h">
              <div className="mb-2 flex items-center justify-between"><h2 id="act-h" className="h2">{tl("common.common.poslednyayaAktivnost")}</h2><Link href="?tab=activity" className="text-sm font-semibold text-primary">{tl("common.common.vsyaAktivnost")}</Link></div>
              <EntityActivity type="contact" id={contact.id} compact />
            </section>
          </div>
          <aside className="min-w-0 space-y-4">
            <div className="card p-4">
              <dl className="mb-3 space-y-1.5 text-sm">
                {contact.phone && <div className="flex gap-2"><dt className="w-24 shrink-0 text-muted">{tl("common.common.telefon")}</dt><dd className="flex flex-wrap gap-x-3"><ContactLink kind="tel" value={contact.phone} /><ContactLink kind="whatsapp" value={contact.phone} label="WhatsApp" /></dd></div>}
                {contact.igUsername && <div className="flex gap-2"><dt className="w-24 shrink-0 text-muted">Instagram</dt><dd>@{contact.igUsername}</dd></div>}
                {contact.address && <div className="flex gap-2"><dt className="w-24 shrink-0 text-muted">{tl("common.common.adres")}</dt><dd className="min-w-0 break-words"><ContactLink kind="map" value={contact.address} /></dd></div>}
              </dl>
              {(() => {
                const editor = (
                  <ContactEditor id={contact.id} note={contact.note} tags={contact.tags} consent={contact.consent as Record<string, string>}
                    fields={{ name: contact.name, phone: contact.phone ?? "", email: contact.email ?? "", igUsername: contact.igUsername ?? "", address: contact.address ?? "", language: contact.language, businesses: contact.businesses }} />
                );
                return v2
                  ? <details className="mt-4 rounded-lg border border-line px-3" data-testid="contact-edit"><summary className="flex min-h-[44px] cursor-pointer items-center text-sm font-semibold">{tl("clients.id.izmenitDannyeKlienta")}</summary><div className="pb-3 pt-2">{editor}</div></details>
                  : editor;
              })()}
            </div>
            <ReachBlock contactId={contact.id} />
            <ConsentsBlock contactId={contact.id} canEdit={canEditProfile} />
            {isPolar && <HealthBlock contactId={contact.id} />}
            {(deals.length > 0 || convs.length > 0) && (
              <div className="card p-4"><h3 className="mb-1.5 text-label font-semibold text-muted">{tl("common.common.svyazano")}</h3>
                <div className="flex flex-wrap gap-1.5">
                  {deals.map((d) => <EntityChip key={d.id} type="deal" id={d.id} label={d.title} />)}
                  {convs.slice(0, 3).map((c) => <EntityChip key={c.id} type="conversation" id={c.id} label={`${CHANNEL_LABEL[c.channel]} · ${BIZ[c.business].short}`} />)}
                </div></div>
            )}
            {(deals.length > 0 || estimates.length > 0 || orders.length > 0) && (
              <div className="card p-4" data-testid="deals-estimates">
                {deals.length > 0 && <><h3 className="mb-1.5 text-label font-semibold text-muted">{tl("dedupe.deals.title")}</h3>
                  <ul className="mb-3 divide-y divide-line">{deals.slice(0, 6).map((d) => <li key={d.id}><Link href={`/crm/deals/${d.id}`} className="flex items-baseline gap-2 py-1.5 text-sm hover:text-primary"><span className="min-w-0 flex-1 truncate">{d.title}</span><span className="shrink-0 text-xs text-muted">{d.status === "open" ? stageLabel(d.stage, d.business) : d.status === "won" ? tl("clients.common.vyigrana") : tl("clients.common.proigrana")}</span>{Number(d.value) > 0 && totals && <Money value={d.value} className="num shrink-0 text-xs font-semibold" />}</Link></li>)}</ul></>}
                {(estimates.length > 0 || orders.length > 0) && <><h3 className="mb-1.5 text-label font-semibold text-muted">{tl("dedupe.deals.estimates")}</h3>
                  <ul className="divide-y divide-line">
                    {estimates.map((e) => <li key={e.id}><Link href={`/orders/estimates/${e.id}`} className="flex items-baseline gap-2 py-1.5 text-sm hover:text-primary"><span className="min-w-0 flex-1 truncate">{e.status === "draft" ? tl("dedupe.deals.draft") : tl("dedupe.deals.estimate", { n: e.number })}{e.title ? ` · ${e.title}` : ""}</span>{totals && e.totalCents > 0 && <span className="num shrink-0 text-xs font-semibold">{fmtMoney(e.totalCents)}</span>}</Link></li>)}
                    {orders.slice(0, 6).map((o) => <li key={o.id}><Link href={`/orders/${o.id}`} className="flex items-baseline gap-2 py-1.5 text-sm hover:text-primary"><span className="min-w-0 flex-1 truncate">{tl("dedupe.deals.order", { n: o.number })}, {ORDER_KIND_LABEL[o.kind].toLowerCase()}</span><span className="shrink-0 text-xs text-muted">{ORDER_STAGE_LABEL[o.stage]}</span></Link></li>)}
                  </ul></>}
              </div>
            )}
            {showData && <Link href={`/crm/contacts/${contact.id}/data`} className="btn-ghost min-h-[44px] w-full justify-center">{tl("clients.common.dannyeKlienta")}</Link>}
            <div className="card p-4"><div className="mb-3 text-sm font-semibold">{tl("clients.id.deystviya")}</div><ContextActions contactId={contact.id} business={primaryBiz} businesses={contact.businesses.length ? contact.businesses : undefined} contactName={contact.name} /></div>
            {tasks.length > 0 && <div><h3 className="mb-2 text-sm font-semibold">{tl("common.common.zadachi")}</h3><div className="card divide-y divide-line">
              {tasks.map((t) => <TaskCheck key={t.id} id={t.id} done={t.done} title={t.title} sub={t.dueAt ? tl("common.common.do", { dueAt: dm(t.dueAt, true) }) : undefined} overdue={!!t.dueAt && t.dueAt < now} />)}
            </div></div>}
          </aside>
        </div>
      )}

      {active === "polar" && (
        <div className="flex flex-col gap-5 lg:grid lg:grid-cols-[minmax(0,1fr)_340px]">
          <section className="min-w-0">
            <div className="mb-3 flex items-center justify-between"><h2 className="h2">{tl("common.common.zapisi")}</h2><Link href={`/bookings/new?contact=${contact.id}`} className="btn-ghost min-h-[44px]">{tl("clients.id.zapisatVPolar")}</Link></div>
            {bookings.length === 0 ? <div className="card px-4 py-5 text-sm text-muted">{tl("clients.id.zapiseyPokaNet")}</div> : (
              <ul className="card divide-y divide-line">{bookings.map((b) => (
                <li key={b.id}><Link href={`?tab=polar&booking=${encodeURIComponent(b.id)}`} scroll={false} className="row-link rail rail-polar">
                  <span className="num w-32 shrink-0 whitespace-nowrap text-sm text-muted">{dm(new Date(b.startsAt))}, {hm(new Date(b.startsAt))}</span><span className="min-w-0 flex-1 truncate text-sm">{b.serviceTitle}</span>
                  <Pill tone={b.status === "attended" ? "ok" : b.status === "no_show" ? "bad" : b.status === "cancelled" ? "neutral" : "info"}>{b.status === "attended" ? tl("common.common.byl") : b.status === "no_show" ? tl("clients.id.nePrishel") : b.status === "cancelled" ? tl("common.common.otmena") : tl("clients.id.zapisan")}</Pill>
                </Link></li>))}</ul>
            )}
          </section>
          <aside className="space-y-4">
            <ContactPasses contactId={contact.id} contactName={contact.name} />
            {totals && (
              <section id="payments" className="card" aria-labelledby="pp-h">
                <h3 id="pp-h" className="border-b border-line px-4 py-3 text-sm font-semibold">{tl("clients.dealSync.polarPayments")}</h3>
                {polarPays.length === 0 ? <p className="px-4 py-3 text-sm text-muted">{tl("clients.dealSync.noPolarPayments")}</p> : (
                  <ul className="divide-y divide-line">{polarPays.map((p) => (
                    <li key={p.id} className={clsx("flex items-start gap-3 px-4 py-2.5 text-sm", p.voidedAt && "text-muted")}>
                      <span className="min-w-0 flex-1">
                        <span className={clsx("block", p.voidedAt && "line-through")}>{payFor(p) || (p.kind === "refund" ? tl("orders.paySheet.vozvrat") : tl("orders.common.oplata"))}</span>
                        <span className="block text-xs text-muted">{dm(p.paidAt)} · {METHOD[p.method] ?? METHOD.other}{p.voidedAt ? ` · ${tl("clients.dealSync.voided")}` : ""}</span>
                      </span>
                      <Money value={p.amount} className={clsx("num shrink-0 font-semibold", p.voidedAt && "line-through")} />
                    </li>))}</ul>
                )}
              </section>
            )}
            {certs.length > 0 && (
              <section className="card" aria-labelledby="cert-h">
                <h3 id="cert-h" className="border-b border-line px-4 py-3 text-sm font-semibold">{tl("clients.dealSync.certificates")}</h3>
                <ul className="divide-y divide-line">{certs.map((c) => (
                  <li key={c.id} className="flex items-start gap-3 px-4 py-2.5 text-sm">
                    <span className="min-w-0 flex-1"><span className="block truncate">{c.title || tl("clients.dealSync.certificate")}{c.number ? ` №${c.number}` : ""}</span>
                      <span className="block text-xs text-muted">{totals ? tl("clients.dealSync.certBalance", { balance: fmtMoney(toCents(c.balance)), nominal: fmtMoney(toCents(c.nominal)) }) : ""}{c.validUntil ? `${totals ? " · " : ""}${tl("clients.dealSync.certUntil", { date: dm(new Date(`${c.validUntil}T12:00:00Z`)) })}` : ""}</span></span>
                    <Pill tone={c.status === "active" ? "ok" : "neutral"}>{c.status === "active" ? tl("clients.dealSync.certActive") : c.status === "used" ? tl("clients.dealSync.certUsed") : c.status === "expired" ? tl("clients.dealSync.certExpired") : tl("clients.dealSync.certCancelled")}</Pill>
                  </li>))}</ul>
              </section>
            )}
          </aside>
        </div>
      )}

      {active === "homestory" && (
        <div className="grid gap-5 lg:grid-cols-2">
          <section>
            <div className="mb-3 flex items-center justify-between"><h2 className="h2">{tl("common.common.zakazy")}</h2><Link href={`/orders/new?contact=${contact.id}`} className="btn-ghost min-h-[44px]">{tl("clients.id.zakaz")}</Link></div>
            {orders.length === 0 ? <div className="card px-4 py-5 text-sm text-muted">{tl("clients.id.zakazovNet")}</div> : (
              <ul className="card divide-y divide-line">{orders.map((o) => { const d = toCents(o.total) - toCents(o.paid); return (
                <li key={o.id}><Link href={`/orders/${o.id}`} className="row-link rail rail-homestory">
                  <span className="min-w-0 flex-1"><span className="block text-sm font-medium">№{o.number}, {ORDER_KIND_LABEL[o.kind].toLowerCase()}</span><span className="text-xs text-muted">{ORDER_STAGE_LABEL[o.stage]}{d > 0 && o.stage !== "cancelled" ? <span className="text-warn-text">{tl("clients.id.dolg2", { d: fmtMoney(d) })}</span> : null}</span></span>
                  <Money value={o.total} className="text-sm font-semibold" />
                </Link></li>); })}</ul>
            )}
          </section>
          <section className="space-y-5">
            <div><h2 className="h2 mb-3">{tl("clients.common.kp")}</h2>
              {quotes.length === 0 ? <div className="card px-4 py-5 text-sm text-muted">{tl("clients.id.kpNeSostavlyalis")}</div> : (
                <ul className="card divide-y divide-line">{quotes.map((q) => <li key={q.id}><Link href={`/orders/${q.orderId}/quote`} className="row-link">
                  <span className="min-w-0 flex-1 truncate text-sm">№{q.number} <span className="text-muted">v{q.version}</span></span><Pill tone={q.status === "accepted" ? "ok" : q.status === "declined" ? "bad" : q.status === "sent" ? "info" : "neutral"}>{QUOTE_STATUS_LABEL[q.status]}</Pill>
                </Link></li>)}</ul>
              )}</div>
            {deals.filter((d) => d.business === "homestory").length > 0 && <div><h2 className="h2 mb-3">{tl("clients.common.sdelki")}</h2><ul className="card divide-y divide-line">
              {deals.filter((d) => d.business === "homestory").map((d) => <li key={d.id}><Link href={`/crm/deals/${d.id}`} className="row-link rail rail-homestory">
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{d.title}</span><span className="text-xs text-muted">{d.status === "open" ? stageLabel(d.stage, d.business) : d.status === "won" ? tl("clients.common.vyigrana") : tl("clients.common.proigrana")}</span></span>
                {Number(d.value) > 0 && <Money value={d.value} className="text-sm font-semibold" />}
              </Link></li>)}
            </ul></div>}
          </section>
        </div>
      )}

      {active === "history" && (<>
        <UndoMerges contactId={contact.id} />
        <ClientHistory contactId={contact.id} filter={pickHistoryFilter(sp.f)} baseHref={`/crm/contacts/${contact.id}?tab=history`} />
      </>)}

      {active === "files" && <EntityFiles type="contact" id={contact.id} />}

      {active === "activity" && (
        <div className="flex flex-col gap-6 lg:grid lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="min-w-0 space-y-6">
            {/* Одна лента: история клиента (сделки, заказы, оплаты) идёт в «Активность», а не второй лентой ниже. */}
            <EntityActivity type="contact" id={contact.id} defaultFilter="all" />
          </div>
          {convs.length > 0 && <aside><h3 className="mb-2 text-sm font-semibold">{tl("clients.id.dialogi")}</h3><ul className="card divide-y divide-line">
            {convs.map((c) => <li key={c.id}><Link href={`/inbox/${c.id}`} className={clsx("row-link rail", BIZ[c.business].rail)}>
              <ChannelIcon channel={c.channel} className="h-4 w-4 text-muted" /><span className="min-w-0 flex-1 truncate text-sm">{c.lastPreview || CHANNEL_LABEL[c.channel]}</span><span className="num text-xs text-muted">{ago(c.lastMessageAt, now)}</span>
            </Link></li>)}
          </ul></aside>}
        </div>
      )}

      <BookingSheet items={bookings} />
    </div>
  );
}

/** «Активность 5 мин назад», «только что», «последняя активность 14 нояб.» — без «сейчас назад» и «14 нояб. назад». */
function lastActivityText(at: Date, now: Date): string {
  const s = (now.getTime() - at.getTime()) / 1000;
  if (s < 60) return tl("clients.dealSync.activityJustNow");
  if (s < 7 * 86_400) return tl("clients.id.aktivnostNazad", { lastActivityAt: ago(at, now) });
  return tl("clients.dealSync.activityOn", { date: dm(at) });
}
