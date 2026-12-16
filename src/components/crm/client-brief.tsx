/**
 * «Бриф клиента» — правая колонка диалога Переписки (1D.7, T9 без ИИ): кто, что покупал, что должен, что запланировано,
 * профиль (тон, лучшее время, кто решает, заметка), и «Создать сделку / замер / запись / задачу» без повторного ввода имени и телефона.
 * Серверный компонент: всё берётся по диалогу.
 */
import Link from "next/link";
import clsx from "clsx";
import { and, asc, desc, eq, gt, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { ContactProfile } from "@/lib/db/schema";
import { BIZ } from "@/lib/scope";
import { getSession } from "@/lib/auth";
import { seesTotals } from "@/lib/auth/can";
import { ORDER_STAGE_LABEL, stageLabel } from "@/lib/crm/constants";
import { fmtMoney, toCents } from "@/lib/money";
import { dm, hm } from "@/lib/time";
import { Avatar, BizChip, Icon, Money, Pill } from "@/components/ui";
import { ContactLink } from "@/components/ui/contact-link";
import { ContextActions } from "@/components/inbox/thread";
import { contactNextStep } from "./contact-next-step";
import { Understanding } from "./understanding";
import { DuplicateLink } from "./dedupe";
import { t as tl } from "@/i18n";

const PROFILE_LABEL = (): [keyof ContactProfile, string][] => [["tone", tl("clients.clientBrief.ton")], ["best_time", tl("clients.clientBrief.luchsheeVremya")], ["decision_maker", tl("clients.clientBrief.ktoReshaet")], ["occasion", tl("clients.clientBrief.povod")], ["team_note", tl("clients.clientBrief.dlyaKomandy")]];

export async function ClientBrief({ conversationId }: { conversationId: string }) {
  const [conv] = await db().select().from(schema.conversations).where(eq(schema.conversations.id, conversationId));
  if (!conv) return null;
  const [contact] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, conv.contactId));
  if (!contact) return <p className="p-4 text-sm text-muted">{tl("clients.clientBrief.klientDialogaNeNayden")}</p>;
  const now = new Date();
  const totals = seesTotals(await getSession());
  const [deals, orders, upcoming, attended, tasks] = await Promise.all([
    db().select().from(schema.deals).where(and(eq(schema.deals.contactId, contact.id), eq(schema.deals.status, "open"))).orderBy(desc(schema.deals.createdAt)).limit(5),
    db().select().from(schema.orders).where(eq(schema.orders.contactId, contact.id)).orderBy(desc(schema.orders.createdAt)).limit(10),
    db().select().from(schema.bookings).where(and(eq(schema.bookings.contactId, contact.id), eq(schema.bookings.status, "booked"), gt(schema.bookings.startsAt, now))).orderBy(asc(schema.bookings.startsAt)).limit(3),
    db().select({ at: schema.bookings.startsAt, title: schema.bookings.serviceTitle }).from(schema.bookings).where(and(eq(schema.bookings.contactId, contact.id), eq(schema.bookings.status, "attended"))).orderBy(asc(schema.bookings.startsAt)),
    db().select({ id: schema.tasks.id, title: schema.tasks.title, dueAt: schema.tasks.dueAt }).from(schema.tasks).where(and(eq(schema.tasks.contactId, contact.id), eq(schema.tasks.done, false))).orderBy(sql`${schema.tasks.dueAt} asc nulls last`).limit(3),
  ]);
  const live = orders.filter((o) => !["done", "cancelled"].includes(o.stage));
  const debtOrders = orders.filter((o) => o.stage !== "cancelled" && toCents(o.total) - toCents(o.paid) > 0);
  const debt = debtOrders.reduce((s, o) => s + toCents(o.total) - toCents(o.paid), 0);
  const profile = (contact.profile ?? {}) as ContactProfile;
  const prof = PROFILE_LABEL().filter(([k]) => profile[k]);
  const lastVisit = attended[attended.length - 1];
  const polar = contact.businesses.includes("polar") || attended.length > 0;
  const overdue = tasks.find((t) => t.dueAt && t.dueAt < now) ?? null;
  const step = contactNextStep({ debtCents: debt, debtOrderNo: debtOrders[0]?.number ?? null, polar, attended: attended.map((a) => a.at), nextBookingAt: upcoming[0]?.startsAt ?? null, now, overdueTask: overdue ? { title: overdue.title, dueAt: overdue.dueAt! } : null });
  const bought = [
    attended.length ? tl("clients.clientBrief.polarVizitov", { length: attended.length, lastVisit: lastVisit ? tl("clients.clientBrief.posledniy", { at: dm(lastVisit.at) }) : "" }) : null,
    orders.filter((o) => o.stage === "done").length ? tl("clients.clientBrief.homestoryZakazov", { length: orders.filter((o) => o.stage === "done").length }) : null,
  ].filter(Boolean) as string[];

  return (
    <div data-client-brief>
      <div className="border-b border-line p-4">
        <div className="flex items-center gap-3">
          <Avatar name={contact.name} size={44} />
          <div className="min-w-0">
            <Link href={`/crm/contacts/${contact.id}`} className="block font-semibold hover:text-primary max-sm:whitespace-normal sm:truncate">{contact.name || tl("clients.common.bezImeni")}</Link>
            <div className="text-xs text-muted">{tl("clients.clientBrief.klientS", { createdAt: dm(contact.createdAt) })}<span>{contact.language.toUpperCase()}</span></div>
          </div>
        </div>
        <dl className="mt-3 space-y-1 text-sm">
          {contact.phone && <div className="flex gap-2"><dt className="w-20 shrink-0 text-muted">{tl("common.common.telefon")}</dt><dd><ContactLink kind="tel" value={contact.phone} /></dd></div>}
          {contact.email && <div className="flex gap-2"><dt className="w-20 shrink-0 text-muted">{tl("common.common.pochta")}</dt><dd className="truncate">{contact.email}</dd></div>}
          {contact.igUsername && <div className="flex gap-2"><dt className="w-20 shrink-0 text-muted">Instagram</dt><dd>@{contact.igUsername}</dd></div>}
        </dl>
        <DuplicateLink contactId={contact.id} />
        <div className="mt-2 flex flex-wrap gap-1.5">{contact.businesses.map((b) => <BizChip key={b} biz={b} />)}{contact.tags.map((t) => <Pill key={t}>{t}</Pill>)}</div>
      </div>

      <div className="space-y-4 p-4 text-sm">
        <section aria-label={tl("clients.common.svodka")} className="grid grid-cols-2 gap-2">
          {totals && <div className="rounded-lg bg-surface-sunken p-2"><div className="text-xs text-muted">{tl("clients.clientBrief.vsegoOplacheno")}</div><div className="font-semibold"><Money value={contact.ltv} /></div></div>}
          <div className={clsx("rounded-lg p-2", debt > 0 ? "bg-warn/10" : "bg-surface-sunken")}><div className="text-xs text-muted">{tl("common.common.dolg")}</div><div className={clsx("font-semibold", debt > 0 && "text-warn-text")}>{fmtMoney(debt)}</div></div>
        </section>
        <section aria-label={tl("clients.clientBrief.chtoDalshe")} className="rounded-lg border border-primary/25 bg-primary/[0.04] p-2.5">
          <div className="text-label font-semibold text-muted">{tl("clients.clientBrief.chtoDalshe")}</div>
          <p className="mt-0.5 font-medium">{step.situation}</p>
          {step.key === "remind_debt" && debtOrders[0] && <Link href={`/orders/${debtOrders[0].id}?tab=payment`} className="mt-1 inline-block font-semibold text-primary">{tl("clients.clientBrief.zakaz", { number: debtOrders[0].number })}</Link>}
          {step.key === "overdue_task" && overdue && <Link href={`/tasks?task=${overdue.id}`} className="mt-1 inline-block font-semibold text-primary">{step.label}</Link>}
          {step.key === "book_next" || step.key === "winback" ? <Link href={`/bookings/new?contact=${contact.id}`} className="mt-1 inline-block font-semibold text-primary">{tl("clients.clientBrief.zapisat")}</Link> : null}
        </section>
        {bought.length > 0 && <section><h3 className="mb-1 text-xs font-medium text-muted">{tl("clients.clientBrief.chtoPokupal")}</h3><ul className="space-y-0.5">{bought.map((b) => <li key={b}>{b}</li>)}</ul></section>}
        <Understanding contactId={contact.id} chips={profile.suggestions ?? []} canEdit />
        {prof.length > 0 ? (
          <section><h3 className="mb-1 text-xs font-medium text-muted">{tl("clients.common.profil")}</h3>
            <dl className="space-y-0.5">{prof.map(([k, l]) => <div key={k} className="flex gap-2"><dt className="w-24 shrink-0 text-muted">{l}</dt><dd className="min-w-0 whitespace-pre-line break-words">{String(profile[k])}</dd></div>)}</dl>
          </section>
        ) : <p className="text-xs text-muted">{tl("clients.clientBrief.profilNeZapolnen")}<Link href={`/crm/contacts/${contact.id}`} className="font-semibold text-primary">{tl("clients.clientBrief.zapolnitVKartochke")}</Link></p>}

        <section aria-label={tl("common.common.sozdat")}>
          <h3 className="mb-1.5 text-xs font-medium text-muted">{tl("clients.clientBrief.sozdatDlyaEtogoKlienta")}</h3>
          <ContextActions contactId={contact.id} business={conv.business} businesses={contact.businesses} contactName={contact.name} />
          <div className="mt-1.5 grid grid-cols-2 gap-1.5">
            {(conv.business === "polar" || contact.businesses.includes("polar")) && <Link href={`/bookings/new?contact=${contact.id}`} className="btn-ghost min-h-[44px] px-2 py-1.5 text-small"><Icon name="calendar" className="h-4 w-4" />{tl("clients.common.zapis")}</Link>}
            {(conv.business === "homestory" || contact.businesses.includes("homestory")) && conv.business !== "homestory" && <Link href={`/orders/new?contact=${contact.id}`} className="btn-ghost min-h-[44px] px-2 py-1.5 text-small"><Icon name="order" className="h-4 w-4" />{tl("common.common.zamer")}</Link>}
          </div>
        </section>

        {tasks.length > 0 && <section><h3 className="mb-1 text-xs font-medium text-muted">{tl("clients.common.otkrytyeZadachi")}</h3><ul className="space-y-0.5">{tasks.map((t) => <li key={t.id} className="flex gap-2"><span className="min-w-0 flex-1 truncate">{t.title}</span>{t.dueAt && <span className={clsx("text-xs", t.dueAt < now ? "font-semibold text-bad-text" : "text-muted")}>{dm(t.dueAt)}</span>}</li>)}</ul></section>}
        {deals.length > 0 && (
          <section><h3 className="mb-1.5 text-xs font-medium text-muted">{tl("clients.common.otkrytyeSdelki")}</h3>
            <ul className="space-y-1.5">{deals.map((d) => (
              <li key={d.id}><Link href={`/crm/deals/${d.id}`} className={clsx("block rounded-lg border border-line p-2.5 hover:border-ink/20 rail", BIZ[d.business].rail)}>
                <div className="font-medium">{d.title}</div><div className="text-xs text-muted">{stageLabel(d.stage, d.business)}{Number(d.value) > 0 && <> · <Money value={d.value} /></>}</div>
              </Link></li>))}</ul></section>
        )}
        {live.length > 0 && (
          <section><h3 className="mb-1.5 text-xs font-medium text-muted">{tl("common.common.zakazyHomestory")}</h3>
            <ul className="space-y-1.5">{live.map((o) => (
              <li key={o.id}><Link href={`/orders/${o.id}`} className="block rounded-lg border border-line p-2.5 hover:border-ink/20 rail rail-homestory">
                <div className="font-medium">№{o.number}</div><div className="text-xs text-muted">{ORDER_STAGE_LABEL[o.stage]}{toCents(o.total) - toCents(o.paid) > 0 && tl("clients.clientBrief.dolg", { total: fmtMoney(toCents(o.total) - toCents(o.paid)) })}</div>
              </Link></li>))}</ul></section>
        )}
        {upcoming.length > 0 && (
          <section><h3 className="mb-1.5 text-xs font-medium text-muted">{tl("clients.common.zapisiVPolar")}</h3>
            <ul className="space-y-1">{upcoming.map((b) => <li key={b.id} className="rail rail-polar py-1"><Link href={`/bookings?booking=${encodeURIComponent(b.id)}`} className="hover:text-primary"><span className="num font-medium">{dm(b.startsAt)}, {hm(b.startsAt)}</span> <span className="text-muted">{b.serviceTitle}</span></Link></li>)}</ul></section>
        )}
        {contact.note && <section><h3 className="mb-1 text-xs font-medium text-muted">{tl("common.common.zametka")}</h3><p className="whitespace-pre-line">{contact.note}</p></section>}
      </div>
    </div>
  );
}
