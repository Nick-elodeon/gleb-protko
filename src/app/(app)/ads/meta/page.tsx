import { redirect } from "next/navigation";
import { showSpecialist } from "@/lib/ads/specialist";
import { getSession } from "@/lib/auth";
import { marketingScope } from "@/lib/marketing/scope";
import { MarketingHeader } from "@/components/marketing/header";
import { accessOf, loadBreakdown, loadCreatives, loadDow, loadJournal, loadMetaScreen, META_VIEWS, type MetaView } from "@/lib/ads/meta-view";
import { resolvePeriod } from "@/lib/ads/meta-view";
import { ConnectionStrip, PeriodBar, ViewTabs, type Q } from "@/components/ads/meta/parts";
import { KpiTiles } from "@/components/ads/meta/kpi";
import { CampaignTree } from "@/components/ads/meta/tree";
import { CreativeGallery } from "@/components/ads/meta/creatives";
import { Breakdowns, DIMS, type Dim } from "@/components/ads/meta/breakdowns";
import { Journal } from "@/components/ads/meta/journal";
import { InsightsPanel } from "@/components/marketing/insights-panel";
import { loadInsights } from "@/lib/marketing/insights/view";

export const dynamic = "force-dynamic";

type SP = { biz?: string; p?: string; cmp?: string; v?: string; st?: string; q?: string; prob?: string; lang?: string; dim?: string };

/**
 * «Реклама → Meta» (M1-3, MARKETING-PLAN B.1). Order on the server: session → flag `ads.meta` → permission → scope → data.
 *   owner / manager (`ads.read`): everything, with money;
 *   SMM (`ads.creative.read` + flag `ads.smm_creative`): only the «Креативы» tab, no spend, price or results (dropped on the server);
 *   everybody else: back to «Обзор». A manager of Polar sees only Polar: the scope is the session's, `?biz=` is a view choice only.
 */
export default async function MetaPage({ searchParams }: { searchParams: Promise<SP> }) {
  const s = await getSession();
  if (!s) redirect("/login");
  if (s.features?.["ads.meta"] !== true) redirect("/marketing");
  const access = accessOf(s);
  if (!access.any) redirect("/marketing");
  const sp = await searchParams;
  const ms = await marketingScope(s, sp.biz);
  // Второй ряд («Кампании · Креативы · Разрезы · Журнал») — только специалисту: владелец с `ui.owner_v2` видит кампании без ряда.
  const specialist = await showSpecialist(s);
  const allowed: readonly MetaView[] = access.full ? (specialist ? META_VIEWS : ["campaigns"]) : ["creatives"];
  const view: MetaView = (allowed as readonly string[]).includes(sp.v ?? "") ? (sp.v as MetaView) : access.full ? "campaigns" : "creatives";
  const period = resolvePeriod(sp.p);
  const compare = sp.cmp !== "off";
  const q: Q = { biz: sp.biz, p: sp.p, cmp: sp.cmp, v: sp.v, st: sp.st, q: sp.q, prob: sp.prob, lang: sp.lang, dim: sp.dim };
  const isOwner = s.role === "owner";
  const sub = ms.isAll ? "Все бизнесы: расход складывается, цена заявки — по каждому отдельно." : "Кампании, группы и объявления из рекламного кабинета.";

  let body: React.ReactNode;
  if (view === "creatives") {
    const c = await loadCreatives(s, ms, { p: sp.p });
    body = <CreativeGallery cards={c.cards} hasVideoFields={c.hasVideoFields} medianCtr={c.medianCtr} medianHook={c.medianHook} money={c.access.money} />;
  } else if (view === "breakdowns") {
    const dim: Dim = DIMS.some(([k]) => k === sp.dim) ? (sp.dim as Dim) : "age_gender";
    const [rows, dow] = await Promise.all([dim === "dow" ? Promise.resolve([]) : loadBreakdown(s, ms, dim, { p: sp.p }), dim === "dow" ? loadDow(s, ms, { p: sp.p }) : Promise.resolve([])]);
    body = <Breakdowns q={q} dim={dim} rows={rows} dow={dow} />;
  } else if (view === "journal") {
    body = <Journal items={await loadJournal(s, ms)} />;
  } else {
    const data = await loadMetaScreen(s, ms, { p: sp.p, cmp: sp.cmp, filter: { status: sp.st === "active" || sp.st === "paused" ? sp.st : "all", problemsOnly: sp.prob === "1", q: sp.q, lang: sp.lang } });
    body = (
      <>
        <ConnectionStrip c={data.connection} isOwner={isOwner} now={new Date()} />
        <KpiTiles data={data} />
        {data.summary.problems > 0 && <p role="status" className="mb-3 rounded-xl border border-bad/30 bg-bad/[0.05] px-3 py-2.5 text-sm">Кампаний с проблемой: {data.summary.problems}. <a className="font-semibold text-primary" href={`?${new URLSearchParams({ ...(sp.biz ? { biz: sp.biz } : {}), ...(sp.p ? { p: sp.p } : {}), prob: "1" })}`}>Показать только их</a></p>}
        <CampaignTree tree={data.filtered} q={q} total={data.tree.length} isOwner={isOwner} unassigned={data.unassignedCampaigns} />
        {data.summary.nonStandardNames > 0 && <p className="mb-6 text-xs text-muted">Кампаний с нестандартным названием: {data.summary.nonStandardNames}. Учёт опирается на ID, название влияет только на язык и фильтры. Формат: <code>prc_meta_book_pinki_ru_firstsession_2611</code>.</p>}
      </>
    );
  }
  const insights = view === "campaigns" && access.full ? await loadInsights(s, ms.scope, { channel: "meta" }).catch(() => null) : null;
  return (
    <div className="page-wide" data-biz={ms.scope}>
      <MarketingHeader title="Meta" sub={sub} ms={ms} />
      {specialist && allowed.length > 1 && <ViewTabs q={q} view={view} allowed={allowed} />}
      {view !== "journal" && <PeriodBar q={q} period={period.key} compare={compare && view === "campaigns"} />}
      {body}
      {insights && <div className="mt-4"><InsightsPanel data={insights} compact channelTitle="Meta" /></div>}
    </div>
  );
}
