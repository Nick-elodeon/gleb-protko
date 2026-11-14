import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { PageHeader } from "@/components/ui";
import { NewOrderForm } from "@/components/orders/order-actions";

export const dynamic = "force-dynamic";

export default async function NewOrder({ searchParams }: { searchParams: Promise<{ contact?: string; deal?: string }> }) {
  const sp = await searchParams;
  const [c] = sp.contact ? await db().select().from(schema.contacts).where(eq(schema.contacts.id, sp.contact)) : [];
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader back={{ href: "/orders", label: "Заказы" }} title="Новый заказ HomeStory" sub="Химчистка начинается с забора штор, пошив — с замера." />
      <NewOrderForm contact={c ? { id: c.id, name: c.name, address: c.address } : null} dealId={sp.deal ?? null} />
    </div>
  );
}
