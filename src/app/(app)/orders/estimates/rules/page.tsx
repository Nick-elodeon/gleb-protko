import { notFound } from "next/navigation";
import { getSession } from "@/lib/auth";
import { PageHeader } from "@/components/ui";
import { canEditRules, canReadEstimates, loadRules } from "@/lib/estimates/service";
import { smartRulesOf } from "@/lib/estimates/smart/rules";
import { listFormulas, listGolden, listRequests } from "@/lib/estimates/formulas/service";
import { RulesScreen } from "@/components/estimates/rules";
import { t } from "@/i18n";

export const dynamic = "force-dynamic";

/** «Правила расчёта»: how each number of a new estimate is calculated (formulas in words), «Ждёт доработки», «Эталоны». */
export default async function RulesPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const s = await getSession();
  if (!canReadEstimates(s)) notFound();
  const [slots, requests, golden, sp, rules] = await Promise.all([listFormulas(), listRequests(), listGolden(), searchParams, loadRules()]);
  const tab = sp.tab === "queue" || sp.tab === "golden" ? sp.tab : "formulas";
  return (
    <div className="page-wide">
      <PageHeader back={{ href: "/orders/estimates", label: t("estimates.ui.title") }} title={t("formulas.title")} sub={t("formulas.sub")} />
      <RulesScreen initialSlots={slots} initialRequests={requests} golden={golden} canEdit={canEditRules(s)} initialTab={tab} bracketsLine={smartRulesOf(rules.smart).bracketsLine === true} />
    </div>
  );
}
