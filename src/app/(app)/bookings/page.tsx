import Link from "next/link";
import clsx from "clsx";
import { eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getScope } from "@/lib/scope";
import { getSession } from "@/lib/auth";
import { seesTotals } from "@/lib/auth/can";
import { integrationStatus } from "@/lib/env";
import { ymd, ago, dm, addRigaDays } from "@/lib/time";
import { fmt } from "@/lib/format";
import { PageHeader, Money, Icon, Empty } from "@/components/ui";
import { bookingsForDay, dayRange, lapsedGuests, slotLoad, weekStats } from "@/lib/crm/bookings";
import { BookingCard } from "@/components/bookings/booking-card";
import { DayPicker } from "@/components/bookings/day-picker";
import { NewBookingButton } from "@/components/bookings/new-booking-button";
import { BookingSheet } from "@/components/bookings/booking-sheet";
import { listPasses } from "@/lib/crm/passes";
import { WritePassesButton } from "@/components/today/actions";
import type { BookingCardData } from "@/components/bookings/types";
import { attachHealth } from "@/lib/health/booking-badges";

export const dynamic = "force-dynamic";

export default async function Bookings({ searchParams }: { searchParams: Promise<{ d?: string; booking?: string }> }) {
  const sp = await searchParams;
  const scope = await getScope();
  const totals = seesTotals(await getSession());
  if (scope === "homestory") return (
    <div className="mx-auto max-w-xl py-16 text-center"><h1 className="h1">Записи есть только в Polar</h1><p className="sub mt-2">Переключите направление на Polar или «Все».</p></div>
  );
  const today = ymd(new Date());
  // Ссылка на запись (`?booking=<id>`, реестр сущностей) без дня — открываем день этой записи.
  const [linked] = sp.booking && !sp.d ? await db().select({ at: schema.bookings.startsAt }).from(schema.bookings).where(eq(schema.bookings.id, sp.booking)) : [];
  const day = sp.d && /^\d{4}-\d{2}-\d{2}$/.test(sp.d) && !Number.isNaN(Date.parse(sp.d)) ? sp.d : linked ? ymd(linked.at) : today;
  const { from } = dayRange(day);
  const shift = (n: number) => ymd(addRigaDays(from, n));
  const [{ rows, cfg }, week, lapsed, load, [synced], allPasses] = await Promise.all([
    bookingsForDay(day), weekStats(), lapsedGuests(8), slotLoad(dayRange(today).from, 7),
    db().select({ at: sql<Date | null>`max(${schema.bookings.syncedAt})` }).from(schema.bookings).where(sql`${schema.bookings.origin} = 'altegio'`),
    listPasses({ limit: 300 }),
  ]);
  const ending = allPasses.filter((p) => p.status === "ending");
  const altegio = integrationStatus().altegio;
  const cards: (BookingCardData & { resourceKey: string })[] = await attachHealth(rows.map((r) => ({
    id: r.id, startsAt: r.startsAt.toISOString(), endsAt: r.endsAt.toISOString(), status: r.status, origin: r.origin, serviceTitle: r.serviceTitle, resourceKey: r.resourceKey,
    guests: r.guests, isFirstVisit: r.isFirstVisit, contactId: r.contactId, name: r.name, phone: r.phone, payMode: r.payMode, note: r.note, passLeft: r.passLeft,
    hasPass: !!r.passId, paidCents: r.paidCents, expectCents: r.expectCents, priorNoShows: r.priorNoShows, cancelReason: r.cancelReason,
  })));
  const known = new Set(cfg.resources.map((r) => r.key));
  const columns = [...cfg.resources.map((r) => ({ key: r.key, name: r.name, cap: r.capacity })), ...(cards.some((c) => !known.has(c.resourceKey)) ? [{ key: "__other", name: "Прочее", cap: 0 }] : [])];
  const active = cards.filter((c) => c.status !== "cancelled").length;
  const isToday = day === today;
  const formProps = { services: cfg.services, resources: cfg.resources, hoursConfirmed: cfg.hoursConfirmed };

  return (
    <div className="page-wide">
      <PageHeader title="Записи Polar"
        sub={altegio ? <>Altegio работает параллельно: синхронизация {synced?.at ? `${ago(synced.at)} назад` : "ещё не запускалась"}</> : <>Записи вносятся здесь. Altegio не подключён: <Link href="/settings#integrations" className="font-semibold text-primary">подключить позже</Link></>}
        actions={<>
          <Link href={`/bookings/print?d=${day}`} className="btn-ghost hidden sm:inline-flex"><Icon name="note" className="h-4 w-4" />Лист на день</Link>
          <Link href="/bookings/passes" className="btn-ghost hidden sm:inline-flex">Абонементы</Link>
          <NewBookingButton formProps={formProps} day={day} className="btn-primary max-sm:hidden" />
        </>} />

      {!cfg.hoursConfirmed && (
        <div role="status" className="mb-4 flex gap-3 rounded-xl border border-warn/30 bg-warn/[0.06] p-3 text-sm">
          <Icon name="alert" className="mt-0.5 h-5 w-5 shrink-0 text-warn-text" />
          <p className="text-ink-2"><b className="text-ink">Расписание не проверено.</b> Сейчас стоят стандартные часы 08:00–22:00 и по одному месту на ресурс. <Link href="/settings/schedule" className="font-semibold text-primary">Проверьте и подтвердите расписание</Link>.</p>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_300px]">
        <section className="min-w-0">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <Link href={`?d=${shift(-1)}`} className="btn-ghost min-h-[44px] px-3" aria-label="Предыдущий день"><Icon name="back" className="h-4 w-4" /></Link>
            <h2 className="min-w-0 flex-1 text-center text-lg font-semibold first-letter:uppercase sm:flex-none sm:min-w-[220px]"><span className="sm:hidden">{fmt(from, "EEEEEE, d MMMM")}</span><span className="hidden sm:inline">{isToday ? "Сегодня, " : ""}{fmt(from, "EEEE, d MMMM")}</span></h2>
            <Link href={`?d=${shift(1)}`} className="btn-ghost min-h-[44px] px-3" aria-label="Следующий день"><Icon name="chevron" className="h-4 w-4" /></Link>
            <DayPicker day={day} />
            {!isToday && <Link href="/bookings" className="btn-ghost min-h-[44px]">Сегодня</Link>}
            <span className="ml-auto text-sm text-muted">{active} {active === 1 ? "запись" : "записей"}</span>
          </div>
          {cards.length === 0 ? (
            <Empty title="Записей нет" text="На этот день никого не записано." action={<div className="flex flex-wrap justify-center gap-2"><NewBookingButton formProps={formProps} day={day} label="Записать" /><Link href="/campaigns/new?preset=winback" className="btn-ghost">Написать давним гостям</Link></div>} />
          ) : (
            <div className="grid gap-4" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 250px), 1fr))" }}>
              {columns.map((col) => {
                const list = cards.filter((c) => (col.key === "__other" ? !known.has(c.resourceKey) : c.resourceKey === col.key));
                return (
                  <div key={col.key} className="min-w-0">
                    <div className="mb-2 flex items-baseline justify-between px-1"><h3 className="text-sm font-semibold">{col.name}</h3><span className="text-xs text-muted">{list.filter((c) => c.status !== "cancelled").length}{col.cap ? ` · мест: ${col.cap}` : ""}</span></div>
                    <div className="space-y-2.5">
                      {list.length === 0 && <div className="rounded-xl border border-dashed border-line px-3 py-4 text-center text-xs text-muted">Свободно весь день</div>}
                      {list.map((c) => <BookingCard key={c.id} b={c} policyPrepay={cfg.policy.prepayRequired} />)}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <aside className="space-y-6">
          <section>
            <h2 className="mb-3 text-lg font-semibold">Последние 7 дней</h2>
            <div className="card grid grid-cols-2 divide-x divide-y divide-line">
              <div className="p-4"><div className="num text-2xl font-bold">{week.visits}</div><div className="text-xs text-muted">визитов</div></div>
              <div className="p-4"><div className="num text-2xl font-bold">{week.first}</div><div className="text-xs text-muted">новых гостей</div></div>
              <div className="p-4"><div className={clsx("num text-2xl font-bold", week.noShow > 0 && "text-bad-text")}>{week.noShow}</div><div className="text-xs text-muted">не пришли</div></div>
              {totals && <div className="p-4"><div className="text-2xl font-bold"><Money value={week.sumCents / 100} /></div><div className="text-xs text-muted">оплачено</div></div>}
            </div>
          </section>
          <section>
            <h2 className="mb-1 text-lg font-semibold">Загрузка на неделю</h2>
            <p className="mb-3 text-xs text-muted">Записи к вместимости на 7 дней вперёд, часы работы из расписания.</p>
            <div className="card p-4">
              <div className="flex items-baseline justify-between"><span className="num text-2xl font-bold">{load.pct}%</span><span className="num text-xs text-muted">{load.booked} из {load.capacity} ч</span></div>
              <div className="mt-2 grid grid-cols-7 gap-1" aria-label="Загрузка по дням">
                {load.perDay.map((d) => {
                  const p = d.capacity ? Math.min(100, Math.round((d.booked / d.capacity) * 100)) : 0;
                  return (<Link key={d.day} href={`?d=${d.day}`} className="text-center" title={`${d.day.split("-").reverse().join(".")}: ${d.booked} из ${d.capacity} ч`}>
                    <div className="flex h-12 items-end rounded bg-stone-2"><div className="w-full rounded bg-polar" style={{ height: `${Math.max(p, d.booked ? 8 : 0)}%` }} /></div>
                    <div className="mt-1 text-micro text-muted">{fmt(new Date(`${d.day}T12:00:00Z`), "EEEEEE")}</div></Link>);
                })}
              </div>
            </div>
          </section>
          <section aria-labelledby="ending-h">
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2"><h2 id="ending-h" className="text-lg font-semibold">Абонементы на грани</h2>{ending.length > 0 && <WritePassesButton className="btn-primary min-h-[44px]" />}</div>
            {ending.length === 0 ? <div className="card px-4 py-5 text-sm text-muted">Ни один абонемент не заканчивается.</div> : (
              <ul className="card divide-y divide-line">{ending.map((p) => <li key={p.id}><Link href={`/crm/contacts/${p.contactId}`} className="row-link">
                <span className="flex-1 truncate text-sm font-medium">{p.contactName ?? p.title}</span><span className="num text-xs text-muted">{p.remaining != null ? `осталось ${p.remaining}` : p.title}{p.daysLeft != null ? `, ${p.daysLeft} дн.` : ""}</span>
              </Link></li>)}</ul>
            )}
          </section>
          <section>
            <div className="mb-3 flex items-baseline justify-between"><h2 className="text-lg font-semibold">Давно не были</h2><Link href="/campaigns/new?preset=winback" className="text-sm font-semibold text-primary">Рассылка</Link></div>
            {lapsed.length === 0 ? <div className="card px-4 py-5 text-sm text-muted">Все постоянные гости были в последние 30 дней или уже записаны.</div> : (
              <ul className="card divide-y divide-line">{lapsed.map((c) => <li key={c.id}><Link href={`/crm/contacts/${c.id}`} className="row-link">
                <span className="flex-1 truncate text-sm font-medium">{c.name}</span><span className="num text-xs text-muted">{c.visits} виз., последний {dm(c.last)}</span>
              </Link></li>)}</ul>
            )}
          </section>
        </aside>
      </div>
      <NewBookingButton formProps={formProps} day={day} floating />
      <BookingSheet items={cards} resources={Object.fromEntries(cfg.resources.map((r) => [r.key, r.name]))} />
    </div>
  );
}
