import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { PageHeader } from "@/components/ui";
import { NewOrderForm } from "@/components/orders/order-actions";

export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function NewOrder({ searchParams }: { searchParams: Promise<{ contact?: string; deal?: string }> }) {
  const sp = await searchParams;
  const [c] = sp.contact && UUID.test(sp.contact) ? await db().select().from(schema.contacts).where(eq(schema.contacts.id, sp.contact)) : [];
  const badContact = !!sp.contact && !c;
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader back={{ href: "/orders", label: "Заказы" }} title="Новый заказ HomeStory" sub="Химчистка начинается с забора штор, пошив — с замера." />
      {badContact && <p role="alert" className="mb-4 rounded-lg bg-warn/10 px-3 py-2 text-sm">Клиент из ссылки не найден: возможно, его удалили. Укажите имя и телефон ниже, чтобы создать нового.</p>}
      <NewOrderForm contact={c ? { id: c.id, name: c.name, address: c.address } : null} dealId={sp.deal && UUID.test(sp.deal) ? sp.deal : null} />
    </div>
  );
}
