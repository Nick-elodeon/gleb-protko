import { notFound } from "next/navigation";
import { getSession } from "@/lib/auth";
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
      <PageHeader title={t("estimates.ui.title")} sub={t("estimates.ui.sub")} />
      <EstimatesList initial={items} canWrite={canWriteEstimates(s)} />
    </div>
  );
}
