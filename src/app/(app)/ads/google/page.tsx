import { redirect } from "next/navigation";
import { showSpecialist } from "@/lib/ads/specialist";
import { getSession } from "@/lib/auth";
import { marketingScope } from "@/lib/marketing/scope";
import { MarketingHeader } from "@/components/marketing/header";
import { NotConnected } from "@/components/ui/not-connected";
import { adScope } from "@/lib/ads/repo";
import { accessOf, GOOGLE_VIEWS, loadGoogleConnection, loadGoogleJournal, loadGoogleScreen, loadNegatives, loadRecommendations, loadSegments, resolvePeriod, type GoogleView } from "@/lib/ads/google-view";
import { GoogleConnectionStrip, GooglePeriodBar, GoogleSubNav, GoogleViewTabs, type GQ } from "@/components/ads/google/parts";
import { GoogleKpi } from "@/components/ads/google/kpi";
import { GoogleTree } from "@/components/ads/google/tree";
import { GoogleSegments } from "@/components/ads/google/segments";
import { GoogleNegatives, GoogleRecs } from "@/components/ads/google/lists";
import { Journal } from "@/components/ads/meta/journal";
import { InsightsPanel } from "@/components/marketing/insights-panel";
import { loadInsights } from "@/lib/marketing/insights/view";

export const dynamic = "force-dynamic";

/**
 * «Реклама → Google» (M2-3, MARKETING-PLAN C.1 items 1–10). READ ONLY: no button here changes a cabinet. Order on the server:
 * session → flag `ads.google` → permission `ads.read` → scope (`marketingScope`, the session's businesses; `?biz=` only chooses a view) → data.
 */
export default async function GooglePage({ searchParams }: { searchParams: Promise<GQ> }) {
  const s = await getSession();
  if (!s) redirect("/login");
  if (s.features?.["ads.google"] !== true) redirect("/marketing");
  const access = accessOf(s);
  if (!access.full) redirect("/marketing");
  const sp = await searchParams;
  const ms = await marketingScope(s, sp.biz);
  const specialist = await showSpecialist(s);
  // Второй ряд и виды кабинета — только специалисту: владелец с `ui.owner_v2` видит кампании.
  const view: GoogleView = specialist && (GOOGLE_VIEWS as readonly string[]).includes(sp.v ?? "") ? (sp.v as GoogleView) : "campaigns";
  const period = resolvePeriod(sp.p);
  const compare = sp.cmp !== "off";
  const isOwner = s.role === "owner";
  const q: GQ = { biz: sp.biz, p: sp.p, cmp: sp.cmp, v: sp.v };

  let body: React.ReactNode;
  let strip: React.ReactNode = null;
  if (view === "campaigns") {
    const data = await loadGoogleScreen(s, ms, { p: sp.p, cmp: sp.cmp });
    strip = <GoogleConnectionStrip c={data.connection} isOwner={isOwner} now={new Date()} />;
    body = (
      <>
        {data.connection.state === "none" && !data.connection.lastDay && <div className="mb-4"><NotConnected what="Google Ads" manualAction="расход Google вводится вручную на вкладке «Обзор», пока кабинет не подключён." href={isOwner ? "/marketing/connections" : "/marketing"} hrefLabel={isOwner ? "Подключить Google Ads" : "К «Обзору»"} /></div>}
        <GoogleKpi data={data} />
        <GoogleTree tree={data.tree} money={access.money} unassigned={data.unassignedCampaigns} isOwner={isOwner} />
      </>
    );
  } else {
    strip = <GoogleConnectionStrip c={await loadGoogleConnection(adScope(s, ms.isAll ? "all" : ms.scope), isOwner)} isOwner={isOwner} now={new Date()} />;
    if (view === "segments") body = <GoogleSegments s={await loadSegments(s, ms, { p: sp.p })} money={access.money} />;
    else if (view === "negatives") body = <GoogleNegatives d={await loadNegatives(s, ms)} />;
    else if (view === "recs") body = <GoogleRecs rows={await loadRecommendations(s, ms)} />;
    else {
      const items = await loadGoogleJournal(s, ms);
      body = items.length ? <Journal items={items} /> : <div className="card px-5 py-8 text-center text-sm text-muted">Изменений в кабинете за 30 дней нет.</div>;
    }
  }
  const insights = view === "campaigns" ? await loadInsights(s, ms.scope, { channel: "google" }).catch(() => null) : null;
  return (
    <div className="page-wide" data-biz={ms.scope}>
      <MarketingHeader title="Google" sub={ms.isAll ? "Все бизнесы: расход складывается, цена заявки — по каждому отдельно." : "Кампании, группы и ключи из рекламного кабинета. Только чтение."} ms={ms} />
      <GoogleSubNav q={q} on="campaigns" specialist={specialist} />
      {specialist && <GoogleViewTabs q={q} view={view} />}
      {strip}
      {(view === "campaigns" || view === "segments") && <GooglePeriodBar q={q} period={period.key} compare={view === "campaigns" ? compare : undefined} />}
      {body}
      {insights && <div className="mt-4"><InsightsPanel data={insights} compact channelTitle="Google" /></div>}
    </div>
  );
}
