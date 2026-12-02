import { marketingScope } from "@/lib/marketing/scope";
import { MarketingHeader } from "@/components/marketing/header";
import { G_PERIODS, G_PERIOD_LABEL, loadBreakdowns, resolveGPeriod } from "@/lib/ads/google-overview";
import { GoogleSubNav, type GQ } from "@/components/ads/google/parts";
import { GPeriodBar } from "@/components/ads/google/overview";
import { BreakdownsView } from "@/components/ads/google/breakdowns";
import { googleGuard } from "../_guard";

export const dynamic = "force-dynamic";
const D = { p: "30d" };

/** «Google → Дни, часы, устройства»: day of week from the daily rows; hour and device from the script / API breakdowns. Read only. */
export default async function GoogleBreakdownsPage({ searchParams }: { searchParams: Promise<GQ> }) {
  const { s, access, specialist } = await googleGuard();
  const sp = await searchParams;
  const ms = await marketingScope(s, sp.biz);
  const period = resolveGPeriod(sp.p);
  const data = await Promise.all(ms.biz.map(async (b) => ({ b, d: await loadBreakdowns(b, period.from, period.to) })));
  return (
    <div className="page-wide" data-biz={ms.scope}>
      <MarketingHeader title="Google: дни, часы, устройства" sub="Когда и с чего кликают и где конверсия дешевле. Только чтение." ms={ms} />
      <GoogleSubNav q={{ biz: sp.biz, p: sp.p }} on="breakdowns" specialist={specialist} />
      <GPeriodBar q={{ biz: sp.biz, p: sp.p }} path="/ads/google/breakdowns" period={period.key} periods={G_PERIODS.map((k) => ({ key: k, label: G_PERIOD_LABEL[k] }))} defaults={D} />
      {data.map(({ b, d }) => <BreakdownsView key={b} biz={b} b={d} money={access.money} showTitle={data.length > 1} />)}
    </div>
  );
}
