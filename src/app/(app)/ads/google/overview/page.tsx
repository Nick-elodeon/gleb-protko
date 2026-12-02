import { marketingScope } from "@/lib/marketing/scope";
import { MarketingHeader } from "@/components/marketing/header";
import { adScope } from "@/lib/ads/repo";
import { loadGoogleConnection } from "@/lib/ads/google-view";
import { G_PERIODS, G_PERIOD_LABEL, loadGoogleOverview, resolveGPeriod } from "@/lib/ads/google-overview";
import { GoogleConnectionStrip, GoogleSubNav, type GQ } from "@/components/ads/google/parts";
import { GPeriodBar, GoogleOverviewView } from "@/components/ads/google/overview";
import { googleGuard } from "../_guard";

export const dynamic = "force-dynamic";
const D = { p: "30d", cmp: "prev" };

/**
 * «Реклама → Google → Обзор»: итог периода, сравнение с прошлым, графики по дням, путь показ → клик → конверсия, доля показов, кампании.
 * READ ONLY. Each business is drawn on its own (the owner's «все» shows HomeStory and Polar one under the other, never summed).
 */
export default async function GoogleOverviewPage({ searchParams }: { searchParams: Promise<GQ> }) {
  const { s, access, specialist } = await googleGuard();
  const sp = await searchParams;
  const ms = await marketingScope(s, sp.biz);
  const period = resolveGPeriod(sp.p);
  const q: GQ = { biz: sp.biz, p: sp.p, cmp: sp.cmp };
  const isOwner = s.role === "owner";
  const conn = await loadGoogleConnection(adScope(s, ms.isAll ? "all" : ms.scope), isOwner);
  const views = await Promise.all(ms.biz.map((b) => loadGoogleOverview(b, { p: sp.p, cmp: sp.cmp })));
  const keep = new URLSearchParams(Object.entries({ biz: sp.biz, p: sp.p }).filter((e): e is [string, string] => !!e[1])).toString();
  return (
    <div className="page-wide" data-biz={ms.scope}>
      <MarketingHeader title="Google: обзор" sub="Расход, клики, конверсии и кампании за период. Только чтение: кабинет отсюда не меняется." ms={ms} />
      <GoogleSubNav q={q} on="overview" specialist={specialist} />
      <GoogleConnectionStrip c={conn} isOwner={isOwner} now={new Date()} />
      <GPeriodBar q={{ biz: sp.biz, p: sp.p, cmp: sp.cmp }} path="/ads/google/overview" period={period.key} periods={G_PERIODS.map((k) => ({ key: k, label: G_PERIOD_LABEL[k] }))} compare={sp.cmp !== "off"} defaults={D} />
      {views.length === 0 && <div className="card px-5 py-8 text-center text-sm text-muted">Нет бизнеса, рекламу которого вы видите.</div>}
      {views.map((o) => <GoogleOverviewView key={o.business} o={o} money={access.money} q={keep ? `?${keep}` : ""} showTitle={views.length > 1} />)}
    </div>
  );
}
