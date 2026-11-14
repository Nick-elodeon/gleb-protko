import Link from "next/link";
import clsx from "clsx";
import { and, asc, eq, gte, lt, sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { db, schema } from "@/lib/db";
import { getScope } from "@/lib/scope";
import { integrationStatus } from "@/lib/env";
import { atRisk } from "@/lib/overview";
import { TZ, ymd, hm, ago, dm } from "@/lib/time";
import { fmt } from "@/lib/format";
import { PageHeader, Pill, Money, Icon } from "@/components/ui";

export const dynamic = "force-dynamic";

/** Resource column for a booking, derived from the Altegio service title. */
function resource(title: string) {
  const t = title.toLowerCase();
  if (/elpo|breath|дыхан/.test(t)) return "Дыхание";
  if (/купел|vann|ice|plunge/.test(t)) return "Купели";
  if (/saun|саун|pirt/.test(t)) return "Сауна";
  return "Купели";
}
const RESOURCES = ["Купели", "Сауна", "Дыхание"];

export default async function Bookings({ searchParams }: { searchParams: Promise<{ d?: string }> }) {
  const sp = await searchParams;
  const scope = await getScope();
  if (scope === "homestory") return (
    <div className="mx-auto max-w-xl py-16 text-center"><h1 className="h1">Записи есть только в Polar</h1><p className="sub mt-2">Переключите направление на Polar или «Все».</p></div>
  );
  const day = sp.d && /^\d{4}-\d{2}-\d{2}$/.test(sp.d) ? sp.d : ymd(new Date());
  const from = fromZonedTime(`${day}T00:00:00`, TZ);
  const to = fromZonedTime(`${ymd(new Date(from.getTime() + 30 * 3600_000))}T00:00:00`, TZ);
  const shift = (n: number) => ymd(new Date(from.getTime() + n * 86_400_000 + 3600_000));
  const weekAgo = new Date(Date.now() - 7 * 86_400_000);
  const [rows, [week], risk, [synced]] = await Promise.all([
    db().select({ b: schema.bookings, name: schema.contacts.name, cid: schema.contacts.id, visits: schema.contacts.visits }).from(schema.bookings)
      .leftJoin(schema.contacts, eq(schema.contacts.id, schema.bookings.contactId))
      .where(and(gte(schema.bookings.startsAt, from), lt(schema.bookings.startsAt, to))).orderBy(asc(schema.bookings.startsAt)),
    db().select({
      visits: sql<number>`count(*) filter (where ${schema.bookings.status}='attended')::int`,
      first: sql<number>`count(*) filter (where ${schema.bookings.status}='attended' and ${schema.bookings.isFirstVisit})::int`,
      noShow: sql<number>`count(*) filter (where ${schema.bookings.status}='no_show')::int`,
      sum: sql<number>`coalesce(sum(${schema.bookings.amount}) filter (where ${schema.bookings.status}='attended'),0)::float`,
    }).from(schema.bookings).where(and(gte(schema.bookings.startsAt, weekAgo), lt(schema.bookings.startsAt, new Date()))),
    atRisk(8),
    db().select({ at: sql<Date | null>`max(${schema.bookings.syncedAt})` }).from(schema.bookings),
  ]);
  const altegio = integrationStatus().altegio;
  const hours = Array.from(new Set(rows.map((r) => Number(fmt(r.b.startsAt, "H"))))).sort((a, b) => a - b);
  const isToday = day === ymd(new Date());
  return (
    <div className="mx-auto max-w-[1200px]">
      <PageHeader title="Записи Polar" sub={<>{altegio ? <>Синхронизация с Altegio {synced.at ? `${ago(synced.at)} назад` : "ещё не запускалась"}</> : <>Altegio не подключён: <Link href="/settings#integrations" className="font-semibold text-primary">подключить</Link></>}</>}
        actions={<a href="https://prc.altegio.me/company/1359921/personal/select-services" target="_blank" rel="noreferrer" className="btn-ghost">Открыть онлайн-запись</a>} />
      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <section>
          <div className="mb-3 flex items-center gap-2">
            <Link href={`?d=${shift(-1)}`} className="btn-ghost px-2.5" aria-label="Предыдущий день"><Icon name="back" className="h-4 w-4" /></Link>
            <h2 className="min-w-[180px] text-center text-lg font-semibold first-letter:uppercase">{isToday ? "Сегодня, " : ""}{fmt(from, "EEEE, d MMMM")}</h2>
            <Link href={`?d=${shift(1)}`} className="btn-ghost px-2.5" aria-label="Следующий день"><Icon name="chevron" className="h-4 w-4" /></Link>
            {!isToday && <Link href="/bookings" className="btn-quiet">Сегодня</Link>}
            <span className="ml-auto text-sm text-muted">{rows.filter((r) => r.b.status !== "cancelled").length} записей</span>
          </div>
          {rows.length === 0 ? (
            <div className="card px-6 py-10 text-center text-sm text-muted">На этот день записей нет. <Link href="/campaigns/new?preset=winback" className="font-semibold text-primary">Написать тем, кто давно не был</Link></div>
          ) : (
            <div className="card overflow-x-auto">
              <table className="w-full min-w-[640px] table-fixed text-sm">
                <thead><tr className="border-b border-line text-left text-[13px] text-muted"><th className="w-16 px-3 py-2.5 font-medium">Время</th>{RESOURCES.map((r) => <th key={r} className="px-3 py-2.5 font-medium">{r}</th>)}</tr></thead>
                <tbody className="divide-y divide-line">
                  {hours.map((h) => (
                    <tr key={h} className="align-top">
                      <td className="num px-3 py-2.5 font-semibold text-muted">{String(h).padStart(2, "0")}:00</td>
                      {RESOURCES.map((res) => (
                        <td key={res} className="space-y-1.5 px-2 py-2">
                          {rows.filter((r) => Number(fmt(r.b.startsAt, "H")) === h && resource(r.b.serviceTitle) === res).map((r) => (
                            <Link key={r.b.id} href={r.cid ? `/crm/contacts/${r.cid}` : "#"} className={clsx("block rounded-lg border px-2.5 py-2 rail rail-polar",
                              r.b.status === "cancelled" ? "border-dashed border-line text-muted line-through" : "border-polar/20 bg-polar-soft/60 hover:border-polar/50")}>
                              <div className="flex items-center gap-1.5"><span className="num text-xs font-semibold">{hm(r.b.startsAt)}</span><span className="truncate font-medium">{r.name ?? "Клиент"}</span></div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-1 text-xs text-muted">
                                <span className="truncate">{r.b.serviceTitle}</span>
                                {r.b.isFirstVisit && <Pill tone="info">первый раз</Pill>}
                                {r.b.status === "no_show" && <Pill tone="bad">не пришёл</Pill>}
                                {r.b.status === "attended" && <Pill tone="ok">был</Pill>}
                              </div>
                            </Link>
                          ))}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        <aside className="space-y-6">
          <section>
            <h2 className="mb-3 text-lg font-semibold">Последние 7 дней</h2>
            <div className="card grid grid-cols-2 divide-x divide-y divide-line">
              <div className="p-4"><div className="num text-2xl font-bold">{week.visits}</div><div className="text-xs text-muted">визитов</div></div>
              <div className="p-4"><div className="num text-2xl font-bold">{week.first}</div><div className="text-xs text-muted">новых гостей</div></div>
              <div className="p-4"><div className={clsx("num text-2xl font-bold", week.noShow > 0 && "text-bad")}>{week.noShow}</div><div className="text-xs text-muted">не пришли</div></div>
              <div className="p-4"><div className="text-2xl font-bold"><Money value={week.sum} /></div><div className="text-xs text-muted">оплачено</div></div>
            </div>
          </section>
          <section>
            <div className="mb-3 flex items-baseline justify-between"><h2 className="text-lg font-semibold">Давно не были</h2><Link href="/campaigns/new?preset=winback" className="text-sm font-semibold text-primary">Рассылка</Link></div>
            {risk.length === 0 ? <div className="card px-4 py-5 text-sm text-muted">Все постоянные гости были в последние 30 дней.</div> : (
              <ul className="card divide-y divide-line">{risk.map((c) => <li key={c.id}><Link href={`/crm/contacts/${c.id}`} className="row-link">
                <span className="flex-1 truncate text-sm font-medium">{c.name}</span><span className="num text-xs text-muted">{c.visits} виз., последний {c.lastVisitAt ? dm(c.lastVisitAt) : "—"}</span>
              </Link></li>)}</ul>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
