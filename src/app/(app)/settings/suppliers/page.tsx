import { redirect } from "next/navigation";
import { and, count, eq, isNull } from "drizzle-orm";
import { formatInTimeZone } from "date-fns-tz";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { env } from "@/lib/env";
import { db, schema } from "@/lib/db";
import { PageHeader } from "@/components/ui";
import { SuppliersPanel } from "@/components/settings/suppliers-panel";
import { accountViews } from "@/lib/suppliers/accounts";
import { SUPPLIERS } from "@/lib/db/schema/suppliers";
import { t } from "@/i18n";

export const dynamic = "force-dynamic";

/** «Настройки → Поставщики»: the owner types the supplier logins (password write-only), checks them, sees the catalog size. */
export default async function SuppliersSettings() {
  const s = await getSession();
  if (!s) redirect("/login");
  const head = <PageHeader title={t("suppliers.page.title")} back={{ href: "/settings", label: t("suppliers.page.back") }} />;
  if (!can(s, "integration.manage", {})) return <div className="page-form">{head}<div className="card px-5 py-8 text-center text-sm text-muted">{t("suppliers.page.ownerOnly")}</div></div>;
  const tz = env().TZ_BUSINESS;
  const at = (iso: string | null) => (iso ? formatInTimeZone(new Date(iso), tz, "dd.MM.yyyy HH:mm") : null);
  const P = schema.supplierProducts;
  const counts = Object.fromEntries(await Promise.all(SUPPLIERS.map(async (sp) => {
    const [r] = await db().select({ n: count() }).from(P).where(and(eq(P.supplier, sp), isNull(P.removedAt)));
    return [sp, Number(r?.n ?? 0)] as const;
  })));
  const accounts = (await accountViews()).map((a) => ({ ...a, lastOkAt: at(a.lastOkAt), lastCheckAt: at(a.lastCheckAt), products: counts[a.supplier] ?? 0 }));
  return (
    <div className="page-form space-y-5">
      {head}
      <p className="text-sm text-muted">{t("suppliers.page.lead")} {t("suppliers.page.formula")}</p>
      <SuppliersPanel accounts={accounts} />
      <p className="text-xs text-muted">{t("suppliers.page.safe")}</p>
    </div>
  );
}
