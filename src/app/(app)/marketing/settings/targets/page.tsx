import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { marketingScope } from "@/lib/marketing/scope";
import { loadTargets } from "@/lib/marketing/targets";
import { EmptyState } from "@/components/ui/empty-state";
import { MarketingHeader } from "@/components/marketing/header";
import { TargetsForm } from "@/components/marketing/targets-form";

export const dynamic = "force-dynamic";

export default async function TargetsPage({ searchParams }: { searchParams: Promise<{ biz?: string }> }) {
  const s = await getSession();
  if (!s) redirect("/login");
  if (!can(s, "marketing.targets.read")) redirect("/marketing");
  const sp = await searchParams;
  const ms = await marketingScope(s, sp.biz);
  const one = ms.isAll ? null : ms.biz[0] ?? null;
  const targets = one ? await loadTargets(s, one) : null;
  return (
    <>
      <MarketingHeader ms={ms} title="Цели и бюджет" sub="Что считаем хорошим результатом и какие допущения заложены в расчёты." />
      {!targets || !one
        ? <EmptyState type="first" title="Выберите бизнес" text="Цели задаются отдельно для Polar и HomeStory: переключите бизнес выше." />
        : <TargetsForm key={one} initial={targets} canEdit={can(s, "marketing.targets.write", { business: one })} />}
    </>
  );
}
