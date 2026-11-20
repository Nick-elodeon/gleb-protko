import Link from "next/link";
import { redirect } from "next/navigation";
import clsx from "clsx";
import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { BIZ } from "@/lib/scope";
import { adSources } from "@/lib/ads/sources";
import { loadAdVerdicts } from "@/lib/numbers/ad-verdicts";
import { AdVerdictList } from "@/components/ads/verdicts";
import { EmptyState } from "@/components/ui/empty-state";
import { ymd, ago } from "@/lib/time";
import { marketingScope } from "@/lib/marketing/scope";
import { MarketingHeader } from "@/components/marketing/header";
import { Money, BizDot, Tabs } from "@/components/ui";
import { FilterChips } from "@/components/ui/filter-chips";
import { InfoTip } from "@/components/ui/info-tip";
import { Num } from "@/components/ui/num";
import { adsHeadline, resolveRange, rangeLabel, dayShift, daysBetween, eurC, count, type NumRange } from "@/lib/numbers";
import { headlineCells, adsVerdict } from "@/lib/marketing/verdict";
import { NotConnected } from "@/components/ui/not-connected";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { loadAdReport, adScope, hasAdData, adsCampaigns } from "@/lib/ads/repo";
import { Kpis, Actions, CampaignsTable, Unassigned, TokenDeferred } from "@/components/ads/report";
import { AdsImport } from "@/components/ads/import-form";

export const dynamic = "force-dynamic";

export default async function Ads({ searchParams }: { searchParams: Promise<{ d?: string; biz?: string; pl?: string; w?: string }> }) {
  // Права до запросов: сначала сессия и `ads.read`, потом любое чтение (расходы видят владелец и менеджер, SMM — нет).
  const session = await getSession();
  if (!session) redirect("/login");
  if (!can(session, "ads.read")) redirect("/content");
  const sp = await searchParams;
  const v2 = session.features?.["ui.owner_v2"] === true;
  // `ui.owner_v2`: ONE default period for every screen with ad money: 14 days by yesterday (same as «Сегодня» and /marketing); others only by choice.
  const PERIODS = v2 ? [7, 14, 30, 90] : [7, 30, 90];
  const days = PERIODS.includes(Number(sp.d)) ? Number(sp.d) : v2 ? 14 : 30;
  const ms = await marketingScope(session, sp.biz);
  const biz = ms.biz;
  const scope = adScope(session, ms.isAll ? "all" : ms.scope);
  const today = ymd(new Date());
  // Окно всех чисел экрана: по вчера включительно (сегодняшний день кабинетов неполный); 7 и 30 дней — общий резолвер периодов.
  const range: NumRange = days === 7 || days === 14 || days === 30 ? resolveRange(`${days}d` as "7d" | "14d" | "30d", today, "yesterday")
    : (() => { const to = dayShift(today, -1), from = dayShift(to, -(days - 1)); return { from, to, days: daysBetween(from, to), label: rangeLabel(from, to), preset: "30d" as const, through: "yesterday" as const }; })();
  const { from, to } = range;
  const sources = await adSources(biz);
  // Подключён ли кабинет, определяют сами кабинеты и данные, а не переменные среды: иначе «не подключён» при живых кампаниях.
  const cabinet = sources.some((x) => x.state === "cabinet");
  const canWrite = can(session, "ads.analyze");
  // Единый источник: `ads/repo` (представление ads_daily_v). Сводка, «Обзор» и этот экран читают одно и то же.
  const [camps, leads, adData, hasData, headline] = await Promise.all([
    adsCampaigns(scope, from, to),
    biz.length ? db().select({ d: schema.deals, name: schema.contacts.name }).from(schema.deals).innerJoin(schema.contacts, eq(schema.contacts.id, schema.deals.contactId))
      .where(and(eq(schema.deals.source, "meta_lead"), inArray(schema.deals.business, biz), gte(schema.deals.createdAt, new Date(Date.now() - days * 86_400_000))))
      .orderBy(desc(schema.deals.createdAt)).limit(30) : Promise.resolve([]),
    loadAdReport(session, { days, business: ms.isAll ? "all" : ms.scope }),
    hasAdData(scope),
    adsHeadline(scope, range),
  ]);
  // Расход всех кампаний нужен только как порог «дорого» в таблице; заявки Meta и Google не складываем нигде (B1).
  const tot = camps.reduce((s, c) => ({ spend: s.spend + c.spendCents / 100, leads: s.leads + c.leads }), { spend: 0, leads: 0 });
  const now = new Date();
  const cells = headlineCells(headline, now);
  const verdict = adsVerdict(headline);
  const connected = cabinet || camps.length > 0;
  const showCampaigns = connected;
  const verdicts = v2 && can(session, "ads.read") ? await loadAdVerdicts(session, { business: ms.isAll ? "all" : ms.scope }) : null;
  const pl = sp.pl === "meta" || sp.pl === "google" ? sp.pl : "all";
  const w = ["bad", "good", "few"].includes(sp.w ?? "") ? sp.w! : "all";
  const vq = (o: { pl?: string; w?: string }) => `?${new URLSearchParams({ biz: ms.scope, d: String(days), ...(o.pl && o.pl !== "all" ? { pl: o.pl } : {}), ...(o.w && o.w !== "all" ? { w: o.w } : {}) }).toString()}`;
  const q = (d: number) => `?biz=${ms.scope}&d=${d}`;
  return (
    <div className="page-wide">
      <MarketingHeader ms={ms} title={v2 ? "Объявления" : "Реклама"} sub={cabinet ? "Meta и Google: данные обновляются каждое утро" : connected ? "Данные загружены из файла или скрипта: кабинет напрямую не подключён" : <>Рекламы пока нет. <Link className="link" href="/settings#meta_ads">Подключить кабинет</Link></>} />
      {verdicts && <AdVerdictList rows={verdicts.rows} windowDays={verdicts.windowDays} platform={pl} word={w} hrefFor={vq} sources={sources} lastDay={verdicts.lastDay} />}
      {!showCampaigns && (v2 ? <div className="mb-6"><EmptyState kind="not_connected" title="Рекламного кабинета нет" text="Расход и показы не показываем: цифр без кабинета нет. Заявки из форм считаем." action={<Link href="/settings#meta_ads" className="btn-primary">Подключить кабинет</Link>} /></div> : <div className="mb-6"><NotConnected what="Рекламный кабинет Meta" manualAction="расход и показы не отображаем, чтобы не показывать пустые или демо-цифры. Загруженный отчёт, заявки из форм и ручные сделки учитываются." /></div>)}
      {v2
        ? <FilterChips className="mb-4" label="Период" value={String(days)} options={PERIODS.map((d) => ({ value: String(d), label: `${d} дней` }))} hrefFor={(v) => q(Number(v))} />
        : <Tabs active={q(days)} items={PERIODS.map((d) => ({ href: q(d), label: `${d} дней` }))} />}
      {showCampaigns && <section className="card mb-6 p-4" aria-label="Итог за период" data-testid="ads-headline">
        <p className="text-body font-semibold">{verdict.text}</p>
        <div className="mt-3 grid gap-4 sm:grid-cols-3">
          {cells.map((c) => <div key={c.n.label}><Num n={c.n} size="display" />{c.note && <p className="mt-1 text-small text-muted">{c.note}</p>}</div>)}
        </div>
        <p className="mt-3 text-small text-muted" data-testid="ads-platform-line">
          Кабинеты насчитали сами (не заявки): Meta {count(headline.platform.meta.value)}, Google {count(headline.platform.google.value)}
          <InfoTip className="ml-1" text="Meta и Google считают результаты по-разному: Meta — формы и переписки, Google — «конверсии» по своей модели. Поэтому эти числа не складываем и заявками не называем." label="Почему не складываем" />
        </p>
      </section>}
      {showCampaigns && <h2 className="mb-3 text-lg font-semibold">Кампании <span className="text-small font-normal text-muted">по данным кабинетов, не складываются</span></h2>}
      {!showCampaigns ? null : camps.length === 0 ? <div className="card mb-8 px-6 py-8 text-sm text-muted">Нет данных за период.</div> : (
        <div className="card mb-8 overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead><tr className="border-b border-line text-left text-small text-muted"><th className="px-4 py-2.5 font-medium">Кампания</th><th className="px-4 py-2.5 text-right font-medium">Расход</th><th className="px-4 py-2.5 text-right font-medium">Сколько раз показали</th><th className="px-4 py-2.5 text-right font-medium">Кликабельность</th><th className="px-4 py-2.5 text-right font-medium">Обращения</th><th className="px-4 py-2.5 text-right font-medium">Цена обращения</th></tr></thead>
            <tbody className="divide-y divide-line">{camps.map((c) => { const spend = c.spendCents / 100; const cpl = c.leads ? spend / c.leads : null; return (
              <tr key={c.campaignId + (c.business ?? "")}>
                <td className={clsx("px-4 py-2.5 rail", c.business ? BIZ[c.business].rail : "")}><span className="flex items-center gap-2">{c.business ? <BizDot biz={c.business} /> : <span className="text-xs text-muted">без бизнеса</span>}<span className="font-medium">{c.name}</span></span></td>
                <td className="px-4 py-2.5 text-right"><Money value={spend} /></td>
                <td className="num px-4 py-2.5 text-right text-muted">{c.impressions.toLocaleString("ru-RU")}</td>
                <td className="num px-4 py-2.5 text-right text-muted">{c.impressions ? ((c.clicks / c.impressions) * 100).toFixed(2) : "0"}%</td>
                <td className="num px-4 py-2.5 text-right font-semibold">{c.leads}</td>
                <td className={clsx("px-4 py-2.5 text-right font-semibold", cpl !== null && tot.leads && cpl > (tot.spend / tot.leads) * 1.5 && "text-bad-text")}>{cpl !== null ? <Money value={cpl} /> : "—"}</td>
              </tr>); })}</tbody>
          </table>
        </div>
      )}
      {(
        <>
          {v2 ? (
            // `ui.owner_v2`: блока «По данным объявлений» нет: он считал расход и заявки второй раз (двойной учёт). Остаётся привязка кампаний и загрузка файла.
            <>
              {adData.fileOnly.rows > 0 && <p className="mb-3 text-small text-muted">Из файла, в итог не входит: {eurC(adData.fileOnly.spendCents)} и {adData.fileOnly.leads} обращений (эти дни уже есть в данных кабинета).</p>}
              <Unassigned report={adData.report} businesses={session.businesses} canAssign={canWrite && session.businesses.length >= 2} />
            </>
          ) : !hasData ? <div className="card mb-6 px-6 py-6 text-sm text-muted">Данных по объявлениям пока нет. Загрузите отчёт из Ads Manager ниже.</div> : (
            <>
              <h2 className="mb-3 text-lg font-semibold">По данным объявлений</h2>
              <p className="mb-3 text-xs text-muted">Последний день в данных: {adData.freshness.lastDay ?? "—"}. Источник: {adData.freshness.source === "manual" ? "загрузка вручную" : "Meta"}. Валюта: {adData.report.currency}. Разбор по объявлениям из файла; в итог выше строки файла за дни, где есть данные кабинета, не входят.</p>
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
      <h2 className="mb-3 text-lg font-semibold">Заявки из форм Meta</h2>
      {leads.length === 0 ? <div className="card px-6 py-8 text-sm text-muted">Заявки из форм Meta появятся здесь и сразу попадут в сделки.</div> : (
        <ul className="card divide-y divide-line">{leads.map(({ d, name }) => (
          <li key={d.id}><Link href={`/crm/deals/${d.id}`} className={clsx("row-link rail", BIZ[d.business].rail)}>
            <span className="flex-1 truncate text-sm font-medium">{name}</span><span className="truncate text-sm text-muted">{d.campaign ?? d.title}</span><span className="num text-xs text-muted">{ago(d.createdAt)}</span>
          </Link></li>))}</ul>
      )}
    </div>
  );
}
