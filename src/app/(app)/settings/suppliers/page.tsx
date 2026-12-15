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
import { anwisList, anwisProducts } from "@/lib/suppliers/anwis/pricelist";
import { anwisState, outdatedOf } from "@/lib/suppliers/anwis/check";
import { anwisRulesOf } from "@/lib/suppliers/anwis/formula";
import { supplierRulesFor } from "@/lib/suppliers/formula";
import { loadRules } from "@/lib/estimates/service";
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
  const all = await loadRules();
  const accounts = (await accountViews()).map((a) => ({ ...a, lastOkAt: at(a.lastOkAt), lastCheckAt: at(a.lastCheckAt), products: counts[a.supplier] ?? 0, rules: supplierRulesFor(all, a.supplier) }));
  // ANWIS: the price list in the repo + the nightly PDF check
  const l = anwisList();
  const st = await anwisState();
  const rules = anwisRulesOf(all.anwis);
  const [y, mo, d] = l.validFrom.split("-");
  const anwis = {
    edition: l.edition, validFrom: `${d}.${mo}.${y}`, products: anwisProducts(l).length, checkedAt: st.lastCheckAt ? at(st.lastCheckAt.toISOString()) : null,
    status: st.status, error: st.lastError, outdated: outdatedOf(st.fields, l), changedAt: st.fields.changedAt ? at(st.fields.changedAt) : null, nextUrl: st.fields.nextUrl ?? null, rules,
  };
  return (
    <div className="page-form space-y-5">
      {head}
      <p className="text-sm text-muted">{t("suppliers.page.lead")}</p>
      <SuppliersPanel accounts={accounts} anwis={anwis} />
      <p className="text-xs text-muted">{t("suppliers.page.safe")}</p>
    </div>
  );
}
