import { notFound } from "next/navigation";
import { getSession } from "@/lib/auth";
import Link from "next/link";
import { PageHeader } from "@/components/ui";
import { canReadEstimates, canWriteEstimates, listEstimates } from "@/lib/estimates/service";
import { EstimatesList } from "@/components/estimates/list";
import { t } from "@/i18n";

export const dynamic = "force-dynamic";

/** HomeStory → «Расчёт смет»: list, search, status, new estimate (empty or from a description). */
export default async function EstimatesPage() {
  const s = await getSession();
  if (!canReadEstimates(s)) notFound();
  const items = await listEstimates({ status: "active" });
  return (
    <div className="page-wide">
      <PageHeader title={t("estimates.ui.title")} sub={t("estimates.ui.sub")} actions={<><Link href="/orders/estimates/prices" className="btn-ghost min-h-[44px]">{t("estimates.prices.title")}</Link><Link href="/orders/estimates/rules" className="btn-ghost min-h-[44px]">{t("formulas.title")}</Link></>} />
      <EstimatesList initial={items} canWrite={canWriteEstimates(s)} />
    </div>
  );
}
