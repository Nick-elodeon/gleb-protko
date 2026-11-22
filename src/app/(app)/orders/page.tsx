import Link from "next/link";
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getScope } from "@/lib/scope";
import { getSession } from "@/lib/auth";
import { scopeQuery, seesMoney } from "@/lib/auth/can";
import { ORDER_STAGES, ORDER_KIND_LABEL, ORDER_STAGE_LABEL } from "@/lib/crm/constants";
import { agenda, dayBounds } from "@/lib/overview";
import { fmtMoney, toCents } from "@/lib/money";
import { hm } from "@/lib/time";
import { fmtDateTime } from "@/components/ui/datetime";
import { PageHeader, Tabs, Icon, Pill, Empty } from "@/components/ui";
import { OrdersBoard } from "@/components/orders/orders-board";
import type { BoardCard } from "@/components/crm/board";
import { t as tl } from "@/i18n";

export const dynamic = "force-dynamic";

type SP = { kind?: string; week?: string; archive?: string };

export default async function Orders({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const [scope, session] = await Promise.all([getScope(), getSession()]);
  if (!session) return null;
  // Staff (master) see only their own orders and no amounts (D-42).
  const money = seesMoney(session);
  if (scope === "polar") return (
    <div className="mx-auto max-w-xl py-16 text-center">
      <h1 className="h1">{tl("orders.orders.zakazyEstTolkoV")}</h1>
      <p className="sub mt-2">{tl("orders.orders.seychasVybranoNapravleniePolar")}</p>
    </div>
  );
  const kind = sp.kind === "cleaning" || sp.kind === "sewing" ? sp.kind : undefined;
  const archive = sp.archive === "1";
  const week = sp.week === "1";
  const o = schema.orders;
  const rows = await db().select({ o, name: schema.contacts.name }).from(o)
    .leftJoin(schema.contacts, eq(schema.contacts.id, o.contactId))
    .where(and(archive ? sql`${o.stage} in ('done','cancelled')` : sql`${o.stage} <> 'cancelled'`, kind ? eq(o.kind, kind) : undefined, scopeQuery(session, "order")));
  const now = Date.now();
  const active = archive ? "?archive=1" : week ? "?week=1" : kind ? `?kind=${kind}` : "/orders";
  const tabs = (
    <Tabs active={active} items={[{ href: "/orders", label: tl("orders.orders.vseZakazy") }, { href: "?kind=cleaning", label: tl("orders.orders.himchistka") }, { href: "?kind=sewing", label: tl("orders.orders.poshiv") }, { href: "?week=1", label: tl("orders.orders.naEtoyNedele") }, { href: "?archive=1", label: tl("orders.orders.arhiv") }]} />
  );
  const header = (sub: string) => (
    <PageHeader title={tl("common.common.zakazyHomestory")} sub={sub}
      actions={<><Link href="/orders/day" className="btn-ghost"><Icon name="calendar" className="h-4 w-4" />{tl("orders.dealSync.dayTitle")}</Link><Link href="/orders/new" className="btn-primary"><Icon name="plus" className="h-4 w-4" />{tl("orders.orders.zakaz")}</Link></>} />
  );

  if (archive) {
    const list = rows.sort((a, b) => (b.o.completedAt ?? b.o.stageChangedAt).getTime() - (a.o.completedAt ?? a.o.stageChangedAt).getTime());
    return (
      <div>
        {header(tl("orders.orders.arhiv2", { length: list.length }))}
        {tabs}
        {list.length === 0 ? <Empty title={tl("orders.orders.arhivPust")} text={tl("orders.orders.syudaPopadayutZakrytyeI")} /> : (
          <ul className="card divide-y divide-line">
            {list.map(({ o: x, name }) => (
              <li key={x.id}><Link href={`/orders/${x.id}`} className="row-link">
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">№{x.number} {name ?? tl("orders.common.klientUdalen")}</span><span className="block truncate text-xs text-muted">{ORDER_KIND_LABEL[x.kind]} · {fmtDateTime(x.completedAt ?? x.stageChangedAt, { year: true })}</span></span>
                <Pill tone={x.stage === "done" ? "ok" : "bad"}>{ORDER_STAGE_LABEL[x.stage]}</Pill>
                {money && <span className="num w-24 text-right text-sm font-semibold">{fmtMoney(toCents(x.total))}</span>}
              </Link></li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  const weekEnd = dayBounds().from.getTime() + 7 * 86_400_000;
  const weekStart = dayBounds().from.getTime();
  const inWeek = (x: typeof rows[number]["o"]) => [x.measureAt, x.pickupAt, x.dueAt, x.deliveryAt].some((d) => d && d.getTime() >= weekStart && d.getTime() < weekEnd);
  const stages = ORDER_STAGES.filter((s) => !kind || s.kinds.includes(kind));
  const cards: BoardCard[] = rows
    .filter((r) => (r.o.stage !== "done" || now - r.o.stageChangedAt.getTime() < 14 * 86_400_000) && (!week || inWeek(r.o)))
    .map(({ o: x, name }) => {
      const st = ORDER_STAGES.find((s) => s.key === x.stage);
      const days = Math.floor((now - x.stageChangedAt.getTime()) / 86_400_000);
      const debt = toCents(x.total) - toCents(x.paid);
      return { id: x.id, title: tl("orders.orders.t", { number: x.number, name: name ?? tl("orders.common.klientUdalen") }), sub: tl("orders.orders.t2", { orderkindlabel: ORDER_KIND_LABEL[x.kind], address: x.address || tl("orders.orders.adresNeUkazan") }), value: money ? toCents(x.total) / 100 : 0, days,
        late: !!st?.slaDays && x.stage !== "done" && days > st.slaDays * 1.5, stage: x.stage, href: `/orders/${x.id}`, biz: "homestory" as const,
        // Только этапы вида заказа: у химчистки нет «Замера», «КП», «Предоплаты», у пошива — «Забора».
        allowed: ORDER_STAGES.filter((s) => s.kinds.includes(x.kind)).map((s) => s.key as string),
        flag: !money || x.stage === "done" || debt <= 0 ? undefined : x.stage === "delivery" || x.stage === "ready" ? tl("orders.common.dolg", { debt: fmtMoney(debt) }) : undefined };
    });
  const mine = new Set(rows.map((r) => `/orders/${r.o.id}`));
  const today = (await agenda(["homestory"])).filter((a) => a.kind !== "task" && (session.role !== "staff" || mine.has(a.href)));
  return (
    <div>
      {header(tl("orders.orders.vRabote", { length: cards.filter((c) => c.stage !== "done").length, week: week ? tl("orders.orders.naEtoyNedele2") : "" }))}
      {today.length > 0 && (
        <div className="mb-5 flex flex-wrap items-center gap-x-5 gap-y-2 rounded-xl border border-home/20 bg-home-soft px-4 py-3 text-sm">
          <span className="font-semibold text-home">{tl("common.common.segodnya")}</span>
          {today.map((t, i) => <Link key={i} href={t.href} className="hover:underline"><span className="num font-semibold">{hm(t.at)}</span> {t.title}</Link>)}
        </div>
      )}
      {tabs}
      {week && cards.length === 0 ? <Empty title={tl("orders.orders.naEtoyNedeleNichego")} text={tl("orders.orders.zdesZakazyUKotoryh")} /> : <OrdersBoard columns={stages.map((s) => ({ key: s.key, label: s.label }))} cards={cards} />}
    </div>
  );
}
