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
      <PageHeader title={t("estimates.ui.title")} sub={t("estimates.ui.subPlain")} actions={<><Link href="/orders/estimates/prices" className="inline-flex min-h-[44px] items-center px-2 text-small text-muted underline-offset-2 hover:text-ink hover:underline">{t("estimates.prices.title")}</Link><details className="relative"><summary className="inline-flex min-h-[44px] cursor-pointer list-none items-center px-2 text-small text-muted hover:text-ink">{t("estimates.ui.moreMenu")} <span aria-hidden className="ml-1 text-micro">▾</span></summary><div className="absolute right-0 z-menu mt-1 min-w-[200px] rounded-xl border border-line bg-white p-1 shadow-lg"><Link href="/orders/estimates/rules" className="flex min-h-[44px] items-center rounded-lg px-3 text-small hover:bg-stone">{t("formulas.title")}</Link></div></details></>} />
      <EstimatesList initial={items} canWrite={canWriteEstimates(s)} />
    </div>
  );
}
