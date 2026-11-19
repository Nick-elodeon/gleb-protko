import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { marketingScope } from "@/lib/marketing/scope";
import { loadOverview } from "@/lib/marketing/summary";
import { parseParams } from "@/lib/marketing/period";
import { MarketingHeader } from "@/components/marketing/header";
import { MarketingScopeBar } from "@/components/marketing/scope-bar";
import { OverviewView } from "@/components/marketing/overview-view";
import { InsightsPanel } from "@/components/marketing/insights-panel";
import { loadInsights } from "@/lib/marketing/insights/view";

export const dynamic = "force-dynamic";

/** Обзор «Маркетинга» (M1-4, 12-ux-screens §2.1): путь до денег, что решить, динамика, каналы, материалы. SMM деньги не получает вообще: блоки не загружаются. */
export default async function MarketingOverviewPage({ searchParams }: { searchParams: Promise<{ biz?: string; p?: string; cmp?: string; src?: string }> }) {
  const s = await getSession();
  if (!s) redirect("/login");
  const sp = await searchParams;
  const ms = await marketingScope(s, sp.biz);
  const params = parseParams(sp);
  const data = await loadOverview(s, ms, params);
  const insights = data.money ? await loadInsights(s, ms.scope).catch((e) => { console.error("[marketing] insights", (e as Error).message); return null; }) : null;
  const sub = data.money ? `${data.period.label}: ${data.period.range.from} — ${data.period.range.to}, по вчера включительно` : "Контент и материалы";
  return (
    <>
      <MarketingHeader ms={ms} title="Маркетинг" sub={sub}
        actions={can(s, "marketing.targets.read") ? <Link href={`/marketing/settings/targets?biz=${ms.scope}`} className="btn-ghost">Цели и бюджет</Link> : undefined} />
      {data.money && <MarketingScopeBar biz={ms.scope} params={params} />}
      <OverviewView data={data} src={params.src} insights={insights ? <InsightsPanel data={insights} /> : null} />
    </>
  );
}
