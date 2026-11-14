import { asc, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { getSetting } from "@/lib/settings";
import { toCents } from "@/lib/money";
import { PageHeader } from "@/components/ui";
import { CatalogManager } from "@/components/finance/catalog-manager";

export const dynamic = "force-dynamic";

export default async function Page() {
  const [session, rows, presets, calc] = await Promise.all([
    getSession(),
    db().select().from(schema.priceItems).where(eq(schema.priceItems.business, "homestory")).orderBy(asc(schema.priceItems.group), asc(schema.priceItems.sort), asc(schema.priceItems.name)),
    getSetting("homestory.discountPresets"), getSetting("homestory.calc"),
  ]);
  const canEdit = session?.role === "owner" || session?.role === "editor";
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Каталог и цены" back={{ href: "/settings", label: "Настройки" }} sub="HomeStory: позиции для подсказок в КП, скидки и расчёт ткани." />
      {!canEdit && <p className="mb-4 rounded-lg bg-stone px-3 py-2 text-sm text-muted">У вашей учётной записи права на просмотр: менять каталог может редактор или владелец.</p>}
      <CatalogManager canEdit={canEdit} presets={presets} calc={calc}
        items={rows.map((r) => ({ id: r.id, group: r.group, name: r.name, unit: r.unit, priceCents: toCents(r.price), active: r.active }))} />
    </div>
  );
}
