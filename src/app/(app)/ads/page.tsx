import Link from "next/link";
import { redirect } from "next/navigation";
import clsx from "clsx";
import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { BIZ } from "@/lib/scope";
import { integrationStatus } from "@/lib/env";
import { ymd, ago } from "@/lib/time";
import { marketingScope } from "@/lib/marketing/scope";
import { MarketingHeader } from "@/components/marketing/header";
import { Money, BizDot, Tabs } from "@/components/ui";
import { NotConnected } from "@/components/ui/not-connected";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { loadAdReport, adScope, hasAdData, adsCampaigns, dayAdd } from "@/lib/ads/repo";
import { Kpis, Actions, CampaignsTable, Unassigned, TokenDeferred } from "@/components/ads/report";
import { AdsImport } from "@/components/ads/import-form";

export const dynamic = "force-dynamic";

export default async function Ads({ searchParams }: { searchParams: Promise<{ d?: string; biz?: string }> }) {
  // Права до запросов: сначала сессия и `ads.read`, потом любое чтение (расходы видят владелец и менеджер, SMM — нет).
  const session = await getSession();
  if (!session) redirect("/login");
  if (!can(session, "ads.read")) redirect("/content");
  const sp = await searchParams;
  const days = [7, 30, 90].includes(Number(sp.d)) ? Number(sp.d) : 30;
  const ms = await marketingScope(session, sp.biz);
  const biz = ms.biz;
  const scope = adScope(session, ms.isAll ? "all" : ms.scope);
  const to = ymd(new Date());
  const from = dayAdd(to, -(days - 1));
  const connected = integrationStatus().metaAds;
  const canWrite = can(session, "ads.analyze");
  // Единый источник: `ads/repo` (представление ads_daily_v). Сводка, «Обзор» и этот экран читают одно и то же.
  const [camps, leads, adData, hasData] = await Promise.all([
    adsCampaigns(scope, from, to),
    biz.length ? db().select({ d: schema.deals, name: schema.contacts.name }).from(schema.deals).innerJoin(schema.contacts, eq(schema.contacts.id, schema.deals.contactId))
      .where(and(eq(schema.deals.source, "meta_lead"), inArray(schema.deals.business, biz), gte(schema.deals.createdAt, new Date(Date.now() - days * 86_400_000))))
      .orderBy(desc(schema.deals.createdAt)).limit(30) : Promise.resolve([]),
    loadAdReport(session, { days, business: ms.isAll ? "all" : ms.scope }),
    hasAdData(scope),
  ]);
  const tot = camps.reduce((s, c) => ({ spend: s.spend + c.spendCents / 100, leads: s.leads + c.leads, clicks: s.clicks + c.clicks, imp: s.imp + c.impressions }), { spend: 0, leads: 0, clicks: 0, imp: 0 });
  const showCampaigns = connected || camps.length > 0;
  const q = (d: number) => `?biz=${ms.scope}&d=${d}`;
  return (
    <div className="page-wide">
      <MarketingHeader ms={ms} title="Реклама" sub={connected ? "Meta Ads: данные обновляются каждое утро" : <>Рекламный кабинет не подключён. <Link className="font-semibold text-primary" href="/settings#integrations">Подключить</Link></>} />
      {!showCampaigns && <div className="mb-6"><NotConnected what="Рекламный кабинет Meta" manualAction="расход и показы не отображаем, чтобы не показывать пустые или демо-цифры. Загруженный отчёт, лиды из форм и вручную заведённые сделки учитываются." /></div>}
      <Tabs active={q(days)} items={[7, 30, 90].map((d) => ({ href: q(d), label: `${d} дней` }))} />
      {showCampaigns && <div className="card mb-6 grid grid-cols-2 divide-line sm:grid-cols-4 sm:divide-x">
        {[["Расход", <Money key="s" value={tot.spend} />], ["Заявки и переписки", tot.leads], ["Цена заявки", tot.leads ? <Money key="c" value={tot.spend / tot.leads} /> : "—"], ["CTR", tot.imp ? `${((tot.clicks / tot.imp) * 100).toFixed(2)}%` : "—"]].map(([l, v]) => (
          <div key={l as string} className="p-4"><div className="text-xs text-muted">{l}</div><div className="num mt-1 text-2xl font-bold">{v}</div></div>
        ))}
      </div>}
      {showCampaigns && <h2 className="mb-3 text-lg font-semibold">Кампании</h2>}
      {!showCampaigns ? null : camps.length === 0 ? <div className="card mb-8 px-6 py-8 text-sm text-muted">Нет данных за период.</div> : (
        <div className="card mb-8 overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead><tr className="border-b border-line text-left text-[13px] text-muted"><th className="px-4 py-2.5 font-medium">Кампания</th><th className="px-4 py-2.5 text-right font-medium">Расход</th><th className="px-4 py-2.5 text-right font-medium">Показы</th><th className="px-4 py-2.5 text-right font-medium">CTR</th><th className="px-4 py-2.5 text-right font-medium">Заявки</th><th className="px-4 py-2.5 text-right font-medium">Цена заявки</th></tr></thead>
            <tbody className="divide-y divide-line">{camps.map((c) => { const spend = c.spendCents / 100; const cpl = c.leads ? spend / c.leads : null; return (
              <tr key={c.campaignId + (c.business ?? "")}>
                <td className={clsx("px-4 py-2.5 rail", c.business ? BIZ[c.business].rail : "")}><span className="flex items-center gap-2">{c.business ? <BizDot biz={c.business} /> : <span className="text-xs text-muted">без бизнеса</span>}<span className="font-medium">{c.name}</span></span></td>
                <td className="px-4 py-2.5 text-right"><Money value={spend} /></td>
                <td className="num px-4 py-2.5 text-right text-muted">{c.impressions.toLocaleString("ru-RU")}</td>
                <td className="num px-4 py-2.5 text-right text-muted">{c.impressions ? ((c.clicks / c.impressions) * 100).toFixed(2) : "0"}%</td>
                <td className="num px-4 py-2.5 text-right font-semibold">{c.leads}</td>
                <td className={clsx("px-4 py-2.5 text-right font-semibold", cpl !== null && tot.leads && cpl > (tot.spend / tot.leads) * 1.5 && "text-bad")}>{cpl !== null ? <Money value={cpl} /> : "—"}</td>
              </tr>); })}</tbody>
          </table>
        </div>
      )}
      {(
        <>
          {!hasData ? <div className="card mb-6 px-6 py-6 text-sm text-muted">Данных по объявлениям пока нет. Загрузите отчёт из Ads Manager ниже: появятся показатели, выводы по кампаниям и подсказки.</div> : (
            <>
              <h2 className="mb-3 text-lg font-semibold">По данным объявлений</h2>
              <p className="mb-3 text-xs text-muted">Последний день в данных: {adData.freshness.lastDay ?? "—"}. Источник: {adData.freshness.source === "manual" ? "загрузка вручную" : "Meta"}. Валюта: {adData.report.currency}. Разбор по объявлениям из файла; в общий расход выше строки файла за дни, где есть данные Meta, не входят.</p>
              <Kpis report={adData.report} />
              <Actions report={adData.report} />
              <CampaignsTable report={adData.report} />
              <Unassigned report={adData.report} businesses={session.businesses} canAssign={canWrite && session.businesses.length >= 2} />
            </>
          )}
          {canWrite && <AdsImport businesses={session.businesses} />}
          <TokenDeferred />
        </>
      )}
      <h2 className="mb-3 text-lg font-semibold">Лиды из форм</h2>
      {leads.length === 0 ? <div className="card px-6 py-8 text-sm text-muted">Лиды из лид-форм Meta появятся здесь и сразу попадут в сделки.</div> : (
        <ul className="card divide-y divide-line">{leads.map(({ d, name }) => (
          <li key={d.id}><Link href={`/crm/deals/${d.id}`} className={clsx("row-link rail", BIZ[d.business].rail)}>
            <span className="flex-1 truncate text-sm font-medium">{name}</span><span className="truncate text-sm text-muted">{d.campaign ?? d.title}</span><span className="num text-xs text-muted">{ago(d.createdAt)}</span>
          </Link></li>))}</ul>
      )}
    </div>
  );
}
