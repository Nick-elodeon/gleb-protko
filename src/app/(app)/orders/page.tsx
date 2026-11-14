import Link from "next/link";
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getScope } from "@/lib/scope";
import { ORDER_STAGES, ORDER_KIND_LABEL } from "@/lib/crm/constants";
import { agenda } from "@/lib/overview";
import { hm } from "@/lib/time";
import { PageHeader, Tabs, Icon } from "@/components/ui";
import { OrdersBoard } from "@/components/orders/orders-board";
import type { BoardCard } from "@/components/crm/board";

export const dynamic = "force-dynamic";

export default async function Orders({ searchParams }: { searchParams: Promise<{ kind?: "cleaning" | "sewing" }> }) {
  const sp = await searchParams;
  const scope = await getScope();
  if (scope === "polar") return (
    <div className="mx-auto max-w-xl py-16 text-center">
      <h1 className="h1">Заказы есть только в HomeStory</h1>
      <p className="sub mt-2">Сейчас выбрано направление Polar. Переключитесь на HomeStory или «Все» в меню слева.</p>
    </div>
  );
  const kind = sp.kind === "cleaning" || sp.kind === "sewing" ? sp.kind : undefined;
  const rows = await db().select({ o: schema.orders, name: schema.contacts.name }).from(schema.orders)
    .innerJoin(schema.contacts, eq(schema.contacts.id, schema.orders.contactId))
    .where(and(sql`${schema.orders.stage} <> 'cancelled'`, kind ? eq(schema.orders.kind, kind) : undefined));
  const now = Date.now();
  const stages = ORDER_STAGES.filter((s) => !kind || s.kinds.includes(kind));
  const cards: BoardCard[] = rows.filter((r) => r.o.stage !== "done" || now - r.o.stageChangedAt.getTime() < 14 * 86_400_000).map(({ o, name }) => {
    const st = ORDER_STAGES.find((s) => s.key === o.stage);
    const days = Math.floor((now - o.stageChangedAt.getTime()) / 86_400_000);
    const debt = Number(o.total) - Number(o.paid);
    return { id: o.id, title: `№${o.number} ${name}`, sub: `${ORDER_KIND_LABEL[o.kind]}, ${o.address || "адрес не указан"}`, value: Number(o.total), days,
      late: !!st?.slaDays && o.stage !== "done" && days > st.slaDays * 1.5, stage: o.stage, href: `/orders/${o.id}`, biz: "homestory",
      flag: o.stage === "done" || debt <= 0 ? undefined : o.stage === "delivery" || o.stage === "ready" ? `долг ${debt} €` : undefined };
  });
  const today = (await agenda(["homestory"])).filter((a) => a.kind !== "task");
  return (
    <div>
      <PageHeader title="Заказы HomeStory" sub={`${cards.filter((c) => c.stage !== "done").length} в работе`}
        actions={<Link href="/orders/new" className="btn-primary"><Icon name="plus" className="h-4 w-4" />Заказ</Link>} />
      {today.length > 0 && (
        <div className="mb-5 flex flex-wrap items-center gap-x-5 gap-y-2 rounded-xl border border-home/20 bg-home-soft px-4 py-3 text-sm">
          <span className="font-semibold text-home">Сегодня</span>
          {today.map((t, i) => <Link key={i} href={t.href} className="hover:underline"><span className="num font-semibold">{hm(t.at)}</span> {t.title}</Link>)}
        </div>
      )}
      <Tabs active={kind ? `?kind=${kind}` : "/orders"} items={[{ href: "/orders", label: "Все заказы" }, { href: "?kind=cleaning", label: "Химчистка" }, { href: "?kind=sewing", label: "Пошив" }]} />
      <OrdersBoard columns={stages.map((s) => ({ key: s.key, label: s.label }))} cards={cards} />
    </div>
  );
}
