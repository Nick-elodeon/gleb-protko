import Link from "next/link";
import { notFound } from "next/navigation";
import { and, desc, eq, like } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { ORDER_STAGES, ORDER_KIND_LABEL, ORDER_STAGE_LABEL } from "@/lib/crm/constants";
import { dm } from "@/lib/time";
import { PageHeader, Money, Avatar, Icon, Pill } from "@/components/ui";
import { OrderStepper, OrderFields } from "@/components/orders/order-actions";

export const dynamic = "force-dynamic";

export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [o] = await db().select().from(schema.orders).where(eq(schema.orders.id, id));
  if (!o) notFound();
  const [[contact], acts, convs] = await Promise.all([
    db().select().from(schema.contacts).where(eq(schema.contacts.id, o.contactId)),
    db().select().from(schema.activities).where(and(eq(schema.activities.contactId, o.contactId), like(schema.activities.ref, `order:${id}`))).orderBy(desc(schema.activities.createdAt)),
    db().select().from(schema.conversations).where(and(eq(schema.conversations.contactId, o.contactId), eq(schema.conversations.business, "homestory"))).orderBy(desc(schema.conversations.lastMessageAt)).limit(1),
  ]);
  const stages = ORDER_STAGES.filter((s) => s.kinds.includes(o.kind)).map((s) => ({ key: s.key, label: s.label }));
  const debt = Number(o.total) - Number(o.paid);
  return (
    <div className="mx-auto max-w-[1100px]">
      <PageHeader back={{ href: "/orders", label: "Заказы" }} title={`Заказ №${o.number}`}
        sub={<span className="flex flex-wrap items-center gap-2"><Pill tone="info">{ORDER_KIND_LABEL[o.kind]}</Pill>создан {dm(o.createdAt)}{o.stage === "cancelled" && <Pill tone="bad">Отменён</Pill>}</span>}
        actions={convs[0] && <Link href={`/inbox/${convs[0].id}`} className="btn-ghost"><Icon name="chat" className="h-4 w-4" />Переписка</Link>} />
      <div className="mb-8"><OrderStepper id={o.id} stages={stages} current={o.stage} /></div>
      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <div className="space-y-6">
          <section className="card overflow-hidden">
            <h2 className="h2 border-b border-line px-4 py-3">Позиции</h2>
            {o.items.length === 0 ? <p className="px-4 py-4 text-sm text-muted">Позиции заполняются после замера.</p> : (
              <table className="w-full text-sm">
                <thead><tr className="text-left text-[13px] text-muted"><th className="px-4 py-2 font-medium">Комната</th><th className="px-4 py-2 font-medium">Что</th><th className="px-4 py-2 font-medium">Окон</th><th className="px-4 py-2 font-medium">Размер</th><th className="px-4 py-2 text-right font-medium">Цена</th></tr></thead>
                <tbody className="divide-y divide-line">{o.items.map((it, i) => (
                  <tr key={i}><td className="px-4 py-2">{it.room}</td><td className="px-4 py-2">{it.kind}{it.fabric && <span className="text-muted">, {it.fabric}</span>}</td><td className="num px-4 py-2">{it.windows}</td>
                    <td className="num px-4 py-2 text-muted">{it.widthCm && it.heightCm ? `${it.widthCm}×${it.heightCm} см` : "—"}</td><td className="px-4 py-2 text-right">{it.price ? <Money value={it.price} /> : "—"}</td></tr>
                ))}</tbody>
              </table>
            )}
          </section>
          <section className="card p-4"><h2 className="h2 mb-4">Детали</h2>
            <OrderFields id={o.id} o={{ address: o.address, note: o.note, total: Number(o.total), prepaid: Number(o.prepaid), paid: Number(o.paid), kind: o.kind,
              measureAt: o.measureAt?.toISOString() ?? null, pickupAt: o.pickupAt?.toISOString() ?? null, dueAt: o.dueAt?.toISOString() ?? null, deliveryAt: o.deliveryAt?.toISOString() ?? null }} />
          </section>
        </div>
        <aside className="space-y-6">
          <div className="card p-4">
            <Link href={`/crm/contacts/${contact.id}`} className="flex items-center gap-3 hover:text-primary"><Avatar name={contact.name} size={40} /><span><span className="block font-semibold">{contact.name}</span><span className="num text-xs text-muted">{contact.phone ?? contact.email}</span></span></Link>
            <div className="mt-4 grid grid-cols-3 gap-2 border-t border-line pt-4 text-sm">
              <div><div className="text-xs text-muted">Сумма</div><Money value={o.total} className="font-semibold" /></div>
              <div><div className="text-xs text-muted">Оплачено</div><Money value={o.paid} className="font-semibold" /></div>
              <div><div className="text-xs text-muted">Остаток</div><Money value={debt} className={debt > 0 ? "font-semibold text-warn" : "font-semibold text-ok"} /></div>
            </div>
          </div>
          <div>
            <h3 className="mb-2 text-sm font-semibold">История заказа</h3>
            <ol className="card divide-y divide-line">
              {acts.length === 0 && <li className="px-4 py-3 text-sm text-muted">Пока пусто.</li>}
              {acts.map((a) => <li key={a.id} className="px-4 py-2.5 text-sm">{a.text}<div className="text-xs text-muted">{dm(a.createdAt, true)}{a.actor !== "system" && `, ${a.actor}`}</div></li>)}
            </ol>
          </div>
          <p className="text-xs text-muted">Сейчас: {ORDER_STAGE_LABEL[o.stage]}. При смене этапа можно сразу написать клиенту: текст берётся из автоматизаций.</p>
        </aside>
      </div>
    </div>
  );
}
