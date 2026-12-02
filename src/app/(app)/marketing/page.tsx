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
import { loadFeatureFlags } from "@/lib/auth/flags";
import { adScope } from "@/lib/ads/repo";
import { adsHeadline, resolveRange, type AdsHeadline } from "@/lib/numbers";
import { ymd } from "@/lib/time";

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
  // `ui.owner_v2`: «Итог» = вердикт + строка «потрачено → заявки с рекламы» (числа слоя `lib/numbers`, с периодом и источником).
  const v2 = (await loadFeatureFlags())["ui.owner_v2"] === true;
  const today = ymd(new Date());
  let headline: AdsHeadline | null = null;
  if (v2 && data.money) headline = await adsHeadline(adScope(s, ms.isAll ? "all" : ms.scope), resolveRange(params.p, today, "yesterday")).catch((e) => { console.error("[marketing] headline", (e as Error).message); return null; });
  const targetCents = v2 && !ms.isAll ? data.blocks[0]?.targetCplCents ?? null : null;
  const sub = !data.money ? "Контент и материалы" : v2 ? undefined : `${data.period.label}: ${data.period.range.from} — ${data.period.range.to}, по вчера включительно`;
  return (
    <>
      <MarketingHeader ms={ms} title={v2 && data.money ? "Итог рекламы" : "Маркетинг"} sub={sub}
        actions={<>{data.money && <Link href={`/marketing/ads?biz=${ms.scope}`} className="btn-ghost">Реклама Meta</Link>}{can(s, "marketing.targets.read") && <Link href={`/marketing/settings/targets?biz=${ms.scope}`} className="btn-ghost">Цели и бюджет</Link>}</>} />
      {data.money && <MarketingScopeBar biz={ms.scope} params={params} part={v2 ? "period" : "all"} />}
      <OverviewView data={data} src={params.src} insights={insights ? <InsightsPanel data={insights} /> : null}
        v2={v2} headline={headline} now={new Date()} targetCents={targetCents} extras={v2 && data.money ? <MarketingScopeBar biz={ms.scope} params={params} part="extras" /> : null} />
    </>
  );
}
