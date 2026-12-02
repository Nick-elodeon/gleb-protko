import Link from "next/link";
import { notFound } from "next/navigation";
import { can } from "@/lib/auth/can";
import { marketingScope } from "@/lib/marketing/scope";
import { MarketingHeader } from "@/components/marketing/header";
import { G_PERIODS, G_PERIOD_LABEL, campaignBusiness, loadCampaignDetail } from "@/lib/ads/google-overview";
import { GoogleSubNav, type GQ } from "@/components/ads/google/parts";
import { GPeriodBar } from "@/components/ads/google/overview";
import { CampaignView } from "@/components/ads/google/campaign";
import { googleGuard } from "../../_guard";

export const dynamic = "force-dynamic";
const D = { p: "30d" };

/**
 * «Google → кампания»: итог и графики кампании, группы объявлений → ключи (оценка качества и её части, ставка), поисковые запросы с
 * предложениями минус-слов. READ ONLY: «Предложить минус-слово» готовит решение (согласование, аварийный стоп, тестовый режим).
 * A campaign of a business the person does not see is «not found».
 */
export default async function GoogleCampaignPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<GQ> }) {
  const { s, access, specialist } = await googleGuard();
  const { id } = await params;
  if (!/^\d{1,20}$/u.test(id)) notFound();
  const biz = await campaignBusiness(id);
  if (!biz || !s.businesses.includes(biz)) notFound();
  const sp = await searchParams;
  const ms = await marketingScope(s, sp.biz);
  const d = await loadCampaignDetail(biz, id, { p: sp.p });
  if (!d) notFound();
  const q: GQ = { biz: sp.biz, p: sp.p };
  const back = `/ads/google/overview${sp.biz || sp.p ? `?${new URLSearchParams(Object.entries({ biz: sp.biz, p: sp.p }).filter((e): e is [string, string] => !!e[1])).toString()}` : ""}`;
  return (
    <div className="page-wide" data-biz={biz}>
      <MarketingHeader title={d.campaign.name} sub={<Link href={back} className="text-primary hover:underline">← Обзор Google</Link>} ms={ms} />
      <GoogleSubNav q={q} on="campaigns" specialist={specialist} />
      <GPeriodBar q={{ biz: sp.biz, p: sp.p }} path={`/ads/google/campaign/${id}`} period={d.period.key} periods={G_PERIODS.map((k) => ({ key: k, label: G_PERIOD_LABEL[k] }))} defaults={D} />
      <CampaignView d={d} money={access.money} canPropose={can(s, "ads.propose", { business: biz })} />
    </div>
  );
}
