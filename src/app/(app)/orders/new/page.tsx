import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { PageHeader } from "@/components/ui";
import { NewOrderForm } from "@/components/orders/order-actions";
import { t } from "@/i18n";

export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function NewOrder({ searchParams }: { searchParams: Promise<{ contact?: string; deal?: string }> }) {
  const sp = await searchParams;
  const [c] = sp.contact && UUID.test(sp.contact) ? await db().select().from(schema.contacts).where(eq(schema.contacts.id, sp.contact)) : [];
  const badContact = !!sp.contact && !c;
  return (
    <div className="page-form">
      <PageHeader back={{ href: "/orders", label: t("common.common.zakazy") }} title={t("orders.new.novyyZakazHomestory")} sub={t("orders.new.himchistkaNachinaetsyaSZabora")} />
      {badContact && <p role="alert" className="mb-4 rounded-lg bg-warn/10 px-3 py-2 text-sm">{t("orders.new.klientIzSsylkiNe")}</p>}
      <NewOrderForm contact={c ? { id: c.id, name: c.name, address: c.address } : null} dealId={sp.deal && UUID.test(sp.deal) ? sp.deal : null} />
    </div>
  );
}
