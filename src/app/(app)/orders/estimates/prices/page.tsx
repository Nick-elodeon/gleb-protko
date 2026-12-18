import { notFound } from "next/navigation";
import { getSession } from "@/lib/auth";
import { PageHeader } from "@/components/ui";
import { canReadEstimates, canSeeCost, canWriteEstimates, listCatalogAll, loadRules, stripCostRules } from "@/lib/estimates/service";
import { PriceScreen } from "@/components/estimates/prices";
import { loadSupplierRules } from "@/lib/estimates/supplier-price/service";
import { t } from "@/i18n";

export const dynamic = "force-dynamic";

/** «Прайс для смет»: fabrics, tapes, services, Tkalns, roman matrices, rates, montage, delivery zones. */
export default async function PricesPage() {
  const s = await getSession();
  if (!canReadEstimates(s)) notFound();
  const cost = canSeeCost(s);
  const [items, rules, supplierRules] = await Promise.all([listCatalogAll(cost), loadRules(), loadSupplierRules()]);
  return (
    <div className="page-wide">
      <PageHeader back={{ href: "/orders/estimates", label: t("estimates.ui.title") }} title={t("estimates.prices.title")} sub={t("estimates.prices.sub")} />
      <PriceScreen initialItems={items} initialRules={cost ? rules : stripCostRules(rules)} initialSupplierRules={supplierRules} canWrite={canWriteEstimates(s)} canCost={cost} />
    </div>
  );
}
