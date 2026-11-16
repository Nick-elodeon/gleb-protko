import Link from "next/link";
import { redirect } from "next/navigation";
import clsx from "clsx";
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getScope, scopeBiz, BIZ } from "@/lib/scope";
import { integrationStatus } from "@/lib/env";
import { ymd, ago } from "@/lib/time";
import { PageHeader, Money, BizDot, Tabs } from "@/components/ui";
import { NotConnected } from "@/components/ui/not-connected";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { loadAdReport, adScope, hasAdData } from "@/lib/ads/data";
import { Kpis, Actions, CampaignsTable, Unassigned, TokenDeferred } from "@/components/ads/report";
import { AdsImport } from "@/components/ads/import-form";

export const dynamic = "force-dynamic";

export default async function Ads({ searchParams }: { searchParams: Promise<{ d?: string }> }) {
  const sp = await searchParams;
  const days = [7, 30, 90].includes(Number(sp.d)) ? Number(sp.d) : 30;
  const biz = scopeBiz(await getScope());
  const since = ymd(new Date(Date.now() - days * 86_400_000));
  const a = schema.adInsightsDaily;
  const connected = integrationStatus().metaAds;
  const [camps, leads] = await Promise.all([
    !connected ? Promise.resolve([] as { id: string; name: string; business: "polar" | "homestory"; spend: number; impressions: number; clicks: number; leads: number; messages: number }[]) : db().select({
      id: a.campaignId, name: sql<string>`max(${a.campaignName})`, business: a.business,
      spend: sql<number>`sum(${a.spend})::float`, impressions: sql<number>`sum(${a.impressions})::int`, clicks: sql<number>`sum(${a.clicks})::int`,
      leads: sql<number>`sum(${a.leads})::int`, messages: sql<number>`sum(${a.messages})::int`,
    }).from(a).where(and(gte(a.day, since), inArray(a.business, biz))).groupBy(a.campaignId, a.business).orderBy(desc(sql`sum(${a.spend})`)),
    db().select({ d: schema.deals, name: schema.contacts.name }).from(schema.deals).innerJoin(schema.contacts, eq(schema.contacts.id, schema.deals.contactId))
      .where(and(eq(schema.deals.source, "meta_lead"), inArray(schema.deals.business, biz), gte(schema.deals.createdAt, new Date(Date.now() - days * 86_400_000))))
      .orderBy(desc(schema.deals.createdAt)).limit(30),
  ]);
  const tot = camps.reduce((s, c) => ({ spend: s.spend + c.spend, leads: s.leads + c.leads + c.messages, clicks: s.clicks + c.clicks, imp: s.imp + c.impressions }), { spend: 0, leads: 0, clicks: 0, imp: 0 });
  const session = await getSession();
  if (!session) redirect("/login");
  if (!can(session, "ads.read")) redirect("/content"); // расходы видят владелец и менеджер (ads.read), SMM — нет
  const canRead = can(session, "ads.read"), canWrite = can(session, "ads.analyze");
  const adData = session && canRead ? await loadAdReport(session, { days }) : null;
  const hasData = session && canRead ? await hasAdData(adScope(session)) : false;
  return (
    <div className="page-wide">
      <PageHeader title="Реклама" sub={connected ? "Meta Ads: данные обновляются каждое утро" : <>Рекламный кабинет не подключён. <Link className="font-semibold text-primary" href="/settings#integrations">Подключить</Link></>} />
      {!connected && <div className="mb-6"><NotConnected what="Рекламный кабинет Meta" manualAction="расход и показы не отображаем, чтобы не показывать пустые или демо-цифры. Лиды из форм и вручную заведённые сделки ниже учитываются." /></div>}
      <Tabs active={`?d=${days}`} items={[7, 30, 90].map((d) => ({ href: `?d=${d}`, label: `${d} дней` }))} />
      {connected && <div className="card mb-6 grid grid-cols-2 divide-line sm:grid-cols-4 sm:divide-x">
        {[["Расход", <Money key="s" value={tot.spend} />], ["Заявки и переписки", tot.leads], ["Цена заявки", tot.leads ? <Money key="c" value={tot.spend / tot.leads} /> : "—"], ["CTR", tot.imp ? `${((tot.clicks / tot.imp) * 100).toFixed(2)}%` : "—"]].map(([l, v]) => (
          <div key={l as string} className="p-4"><div className="text-xs text-muted">{l}</div><div className="num mt-1 text-2xl font-bold">{v}</div></div>
        ))}
      </div>}
      {connected && <h2 className="mb-3 text-lg font-semibold">Кампании</h2>}
      {!connected ? null : camps.length === 0 ? <div className="card mb-8 px-6 py-8 text-sm text-muted">Нет данных за период.</div> : (
        <div className="card mb-8 overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead><tr className="border-b border-line text-left text-[13px] text-muted"><th className="px-4 py-2.5 font-medium">Кампания</th><th className="px-4 py-2.5 text-right font-medium">Расход</th><th className="px-4 py-2.5 text-right font-medium">Показы</th><th className="px-4 py-2.5 text-right font-medium">CTR</th><th className="px-4 py-2.5 text-right font-medium">Заявки</th><th className="px-4 py-2.5 text-right font-medium">Цена заявки</th></tr></thead>
            <tbody className="divide-y divide-line">{camps.map((c) => { const l = c.leads + c.messages; const cpl = l ? c.spend / l : null; return (
              <tr key={c.id + c.business}>
                <td className={clsx("px-4 py-2.5 rail", BIZ[c.business].rail)}><span className="flex items-center gap-2"><BizDot biz={c.business} /><span className="font-medium">{c.name}</span></span></td>
                <td className="px-4 py-2.5 text-right"><Money value={c.spend} /></td>
                <td className="num px-4 py-2.5 text-right text-muted">{c.impressions.toLocaleString("ru-RU")}</td>
                <td className="num px-4 py-2.5 text-right text-muted">{c.impressions ? ((c.clicks / c.impressions) * 100).toFixed(2) : "0"}%</td>
                <td className="num px-4 py-2.5 text-right font-semibold">{l}</td>
                <td className={clsx("px-4 py-2.5 text-right font-semibold", cpl !== null && tot.leads && cpl > (tot.spend / tot.leads) * 1.5 && "text-bad")}>{cpl !== null ? <Money value={cpl} /> : "—"}</td>
              </tr>); })}</tbody>
          </table>
        </div>
      )}
      {session && canRead && (
        <>
          {!hasData ? <div className="card mb-6 px-6 py-6 text-sm text-muted">Данных по объявлениям пока нет. Загрузите отчёт из Ads Manager ниже: появятся показатели, выводы по кампаниям и подсказки.</div> : adData && (
            <>
              <h2 className="mb-3 text-lg font-semibold">По данным объявлений</h2>
              <p className="mb-3 text-xs text-muted">Последний день в данных: {adData.freshness.lastDay ?? "—"}. Источник: {adData.freshness.source === "manual" ? "загрузка вручную" : "Meta"}. Валюта: {adData.report.currency}.</p>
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
