import { redirect } from "next/navigation";
import { redirectUnlessSpecialist } from "@/lib/ads/specialist";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { marketingScope } from "@/lib/marketing/scope";
import { MarketingHeader } from "@/components/marketing/header";
import { CompetitorsBody } from "@/components/marketing/competitors/view";
import { loadCompetitorsScreen } from "@/lib/competitors/view";
import { ymd } from "@/lib/time";

export const dynamic = "force-dynamic";

export default async function Page({ searchParams }: { searchParams: Promise<{ biz?: string; v?: string; c?: string; k?: string }> }) {
  const s = await getSession();
  if (!s) redirect("/login");
  if (s.features?.["ads.competitors"] !== true || !can(s, "competitors.read")) redirect("/marketing");
  await redirectUnlessSpecialist(s, "/marketing");
  const sp = await searchParams;
  const ms = await marketingScope(s, sp.biz);
  const sc = await loadCompetitorsScreen(s, ms, sp, ymd(new Date()));
  return (
    <div className="page-wide">
      <MarketingHeader title="Конкуренты" sub="Кто рекламируется по вашим ключевым словам и что они показывают. Только публичные данные, ничего не делаем в кабинетах конкурентов." ms={ms} />
      <CompetitorsBody sc={sc} view={sc.view} c={sp.c ?? null} k={sp.k ?? null} />
    </div>
  );
}
