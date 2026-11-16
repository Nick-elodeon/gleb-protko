import { notFound } from "next/navigation";
import { PageHeader, Tabs } from "@/components/ui";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { loadAdReport } from "@/lib/ads/data";
import { AdsTable, Kpis } from "@/components/ads/report";

export const dynamic = "force-dynamic";

export default async function AdsList({ searchParams }: { searchParams: Promise<{ d?: string }> }) {
  const s = await getSession();
  if (!s || !can(s, "ads.read") || (await loadFeatureFlags())["ads.analysis"] !== true) notFound();
  const sp = await searchParams;
  const r = await loadAdReport(s, { days: Number(sp.d) });
  return (
    <div className="page-wide">
      <PageHeader title="Объявления" sub="Какие объявления работают, а какие рано судить: выводы по порогам расхода и результатов" />
      <Tabs active={`?d=${r.days}`} items={[7, 30, 90].map((d) => ({ href: `?d=${d}`, label: `${d} дней` }))} />
      {r.report.ads.length === 0
        ? <div className="card px-6 py-8 text-sm text-muted">Нет данных по объявлениям за период. Загрузите отчёт из Ads Manager на вкладке «Обзор» (блок «Загрузить данные без токена»).</div>
        : <><Kpis report={r.report} /><AdsTable report={r.report} /></>}
    </div>
  );
}
