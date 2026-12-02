import Link from "next/link";
import clsx from "clsx";
import type { ReactNode } from "react";
import type { CampaignSummary, DayPoint, FunnelStep, GDerived, GoogleOverview, GTotals } from "@/lib/ads/google-overview";
import { change, funnel } from "@/lib/ads/google-overview";
import { TrendChart } from "@/components/marketing/trend-chart";
import { BIZ_LABEL } from "./labels";
import { dec, eur, eur1, num, pct, statusRu } from "../meta/fmt";

export const TYPE_RU: Record<string, string> = { SEARCH: "Поиск", PERFORMANCE_MAX: "Performance Max", DISPLAY: "Медийная", SHOPPING: "Покупки", VIDEO: "Видео", DEMAND_GEN: "Demand Gen", LOCAL: "Локальная", SMART: "Smart" };
export const BID_RU: Record<string, string> = { TARGET_CPA: "целевая цена конверсии", TARGET_ROAS: "целевая отдача", MAXIMIZE_CONVERSIONS: "максимум конверсий", MAXIMIZE_CONVERSION_VALUE: "максимум ценности", MANUAL_CPC: "ручная цена клика", TARGET_SPEND: "максимум кликов", TARGET_IMPRESSION_SHARE: "доля показов" };
const ruDay = (d: string) => d.slice(5).split("-").reverse().join(".");

/** «+12 %» coloured by meaning: for a cost more is worse, for clicks more is better. */
export function Delta({ cur, prev, good = "up" }: { cur: number | null; prev: number | null | undefined; good?: "up" | "down" | "none" }) {
  const c = change(cur, prev);
  if (c == null) return null;
  const up = c >= 0;
  const tone = good === "none" || Math.abs(c) < 0.005 ? "text-muted" : (up === (good === "up")) ? "text-ok-text" : "text-bad-text";
  return <span className={clsx("num ml-1.5 align-middle text-xs font-semibold", tone)} title="к прошлому периоду">{up ? "+" : "−"}{Math.abs(c * 100).toLocaleString("ru-RU", { maximumFractionDigits: 0 })} %</span>;
}

export function Tile({ label, value, sub, delta }: { label: string; value: string; sub?: ReactNode; delta?: ReactNode }) {
  return (
    <div className="card p-3">
      <p className="text-xs text-muted">{label}</p>
      <p className="num mt-0.5 text-xl font-bold leading-tight">{value}{delta}</p>
      {sub && <p className="mt-0.5 text-xs text-muted">{sub}</p>}
    </div>
  );
}

/** Tiles of a period: spend, clicks, impressions, click rate, click price, Google conversions, their price and value. */
export function TotalsTiles({ t, d, prev, pd, money, crmLeads }: { t: GTotals; d: GDerived; prev: GTotals | null; pd: GDerived | null; money: boolean; crmLeads?: number }) {
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
      {money && <Tile label="Расход" value={eur(t.spendCents)} delta={<Delta cur={t.spendCents} prev={prev?.spendCents} good="none" />} />}
      <Tile label="Клики" value={num(t.clicks)} delta={<Delta cur={t.clicks} prev={prev?.clicks} />} />
      <Tile label="Показы" value={num(t.impressions)} delta={<Delta cur={t.impressions} prev={prev?.impressions} />} />
      <Tile label="Кликабельность" value={pct(d.ctr, 2)} sub="клики / показы" delta={<Delta cur={d.ctr} prev={pd?.ctr} />} />
      {money && <Tile label="Цена клика" value={d.cpcCents != null ? eur1(Math.round(d.cpcCents)) : "—"} sub="средняя" delta={<Delta cur={d.cpcCents} prev={pd?.cpcCents} good="down" />} />}
      <Tile label="Конверсии Google" value={dec(t.conversions, t.conversions % 1 ? 1 : 0)} sub={`${pct(d.convRate, 1)} от кликов`} delta={<Delta cur={t.conversions} prev={prev?.conversions} />} />
      {money && <Tile label="Цена конверсии" value={d.cpaCents != null ? eur1(Math.round(d.cpaCents)) : "—"} sub="по данным Google" delta={<Delta cur={d.cpaCents} prev={pd?.cpaCents} good="down" />} />}
      {money && <Tile label="Ценность конверсий" value={eur(t.conversionsValueCents)} sub={d.roas != null ? `${dec(d.roas, 2)} € на 1 € рекламы (оценка Google)` : "ценность в кабинете не задана"} delta={<Delta cur={t.conversionsValueCents} prev={prev?.conversionsValueCents} />} />}
      {money && crmLeads !== undefined && <Tile label="Заявки CRM" value={num(crmLeads)} sub={crmLeads > 0 ? `одна — ${eur1(Math.round(t.spendCents / crmLeads))}` : "по названию кампании в сделке"} />}
    </div>
  );
}

export function Charts({ series, prev, money }: { series: DayPoint[]; prev: DayPoint[] | null; money: boolean }) {
  const pts = (k: "spendCents" | "clicks" | "conversions", xs: DayPoint[]) => xs.map((p) => ({ label: ruDay(p.day), value: p[k] }));
  const sum = (k: "spendCents" | "clicks" | "conversions") => series.reduce((a, p) => a + p[k], 0);
  return (
    <section aria-label="Графики по дням" className="card mb-4 grid gap-4 p-4 md:grid-cols-3">
      {money && <TrendChart title="Расход по дням" points={pts("spendCents", series)} prev={prev ? pts("spendCents", prev) : null} fmt={(n) => eur(n)} summary={`всего ${eur(sum("spendCents"))}`} />}
      <TrendChart title="Клики по дням" points={pts("clicks", series)} prev={prev ? pts("clicks", prev) : null} fmt={(n) => num(n)} summary={`всего ${num(sum("clicks"))}`} />
      <TrendChart title="Конверсии Google по дням" points={pts("conversions", series)} prev={prev ? pts("conversions", prev) : null} fmt={(n) => dec(n, n % 1 ? 1 : 0)} summary={`всего ${dec(sum("conversions"), 1)}`} />
      {prev && <p className="text-xs text-muted md:col-span-3">Пунктир — прошлый период той же длины.</p>}
    </section>
  );
}

/** Impressions → clicks → Google conversions; bar height on a log scale (otherwise the small steps are invisible). */
export function Funnel({ t }: { t: GTotals }) {
  const steps: FunnelStep[] = funnel(t);
  const max = Math.log10(Math.max(10, t.impressions));
  const h = (v: number) => (v <= 0 ? 2 : Math.max(6, (Math.log10(Math.max(1, v)) / max) * 100));
  return (
    <section aria-label="Путь от показа до конверсии" className="card mb-4 p-4">
      <h2 className="text-base font-semibold">Путь от показа до конверсии</h2>
      <p className="text-sm text-muted">Данные Google за период: сколько людей дошло до каждого шага.</p>
      <ol className="mt-3 grid grid-cols-3 gap-3">
        {steps.map((s, i) => (
          <li key={s.key} className="flex min-w-0 flex-col">
            <span className="text-xs text-muted">{i + 1}. {s.label}</span>
            <span className="num text-xl font-bold">{s.key === "conversions" ? dec(s.value, s.value % 1 ? 1 : 0) : num(s.value)}</span>
            <span className="text-xs text-muted">{pct(s.ofStart, s.ofStart != null && s.ofStart < 0.01 ? 2 : 1)} от показов{s.ofPrev != null ? ` · ${pct(s.ofPrev, 1)} от шага раньше` : ""}</span>
            <div className="mt-2 flex h-28 items-end rounded-xl bg-stone-2/60" aria-hidden><div className="w-full rounded-xl bg-primary/70" style={{ height: `${h(s.value)}%` }} /></div>
          </li>
        ))}
      </ol>
      <p className="mt-2 text-xs text-muted">Высота полос — в логарифмической шкале. Конверсии — оценка Google, не продажи.</p>
    </section>
  );
}

export function ShareTiles({ o }: { o: GoogleOverview }) {
  const s = o.share;
  if (s.searchIs == null && s.budgetLostIs == null && s.rankLostIs == null) return (
    <p className="mb-4 rounded-xl border border-line px-3 py-2.5 text-sm text-muted">Доли показов в поиске пока нет: её пришлёт новая версия скрипта Google Ads.</p>
  );
  return (
    <section aria-label="Доля показов в поиске" className="mb-4 grid grid-cols-2 gap-2 lg:grid-cols-4">
      <Tile label="Как часто вас показывали" value={pct(s.searchIs, 0)} sub="от всех возможных показов в поиске" />
      <Tile label="Не показали: мало бюджета" value={pct(s.budgetLostIs, 0)} sub="доля показов" />
      <Tile label="Не показали: рейтинг ниже" value={pct(s.rankLostIs, 0)} sub="ставка и качество" />
      <Tile label="Вверху страницы" value={pct(s.topImpPct, 0)} sub={`на самом верху ${pct(s.absTopImpPct, 0)}`} />
    </section>
  );
}

export function CampaignTable({ rows, money, q }: { rows: CampaignSummary[]; money: boolean; q: string }) {
  if (!rows.length) return <div className="card mb-4 px-5 py-8 text-center text-sm text-muted">За период кампаний с показами нет.</div>;
  return (
    <section aria-label="Кампании" className="card mb-4 overflow-x-auto">
      <h2 className="px-3 pt-3 text-base font-semibold">Кампании</h2>
      <table className="w-full min-w-[760px] text-sm">
        <thead><tr className="text-left text-xs text-muted">
          <th className="px-3 py-1.5">Кампания</th>{money && <th className="px-2 py-1.5 text-right">Расход</th>}<th className="px-2 py-1.5 text-right">Клики</th>
          <th className="px-2 py-1.5 text-right">Кликаб.</th>{money && <th className="px-2 py-1.5 text-right">Цена клика</th>}<th className="px-2 py-1.5 text-right">Конв. Google</th>
          {money && <th className="px-2 py-1.5 text-right">Цена конв.</th>}<th className="px-3 py-1.5 text-right">Нет показов: бюджет</th>
        </tr></thead>
        <tbody>{rows.map((c) => {
          const ctr = c.impressions > 0 ? c.clicks / c.impressions : null;
          return (
            <tr key={c.externalId} className="border-t border-line/60 align-top">
              <td className="px-3 py-2">
                <Link href={`/ads/google/campaign/${c.externalId}${q}`} className="font-semibold text-primary hover:underline">{c.name}</Link>
                <span className="block text-xs text-muted">{[c.channelType ? TYPE_RU[c.channelType] ?? c.channelType : null, statusRu(c.status) || c.status, c.bidStrategy ? BID_RU[c.bidStrategy] ?? c.bidStrategy : null, money && c.budgetDailyCents != null ? `${eur(c.budgetDailyCents)} в день` : null].filter(Boolean).join(" · ")}</span>
              </td>
              {money && <td className="num px-2 py-2 text-right">{eur(c.spendCents)}<Delta cur={c.spendCents} prev={c.prev.spendCents} good="none" /></td>}
              <td className="num px-2 py-2 text-right">{num(c.clicks)}</td>
              <td className="num px-2 py-2 text-right">{pct(ctr, 1)}</td>
              {money && <td className="num px-2 py-2 text-right">{c.clicks > 0 ? eur1(Math.round(c.spendCents / c.clicks)) : "—"}</td>}
              <td className="num px-2 py-2 text-right">{dec(c.conversions, c.conversions % 1 ? 1 : 0)}<Delta cur={c.conversions} prev={c.prev.conversions} /></td>
              {money && <td className="num px-2 py-2 text-right">{c.conversions > 0 ? eur1(Math.round(c.spendCents / c.conversions)) : "—"}</td>}
              <td className={clsx("num px-3 py-2 text-right", (c.budgetLostIs ?? 0) >= 0.2 && "font-semibold text-warn-text")}>{pct(c.budgetLostIs, 0)}</td>
            </tr>
          );
        })}</tbody>
      </table>
    </section>
  );
}

/** One business: the whole «Обзор» of Google. */
export function GoogleOverviewView({ o, money, q, showTitle }: { o: GoogleOverview; money: boolean; q: string; showTitle: boolean }) {
  const t = o.totals, d = o.derived;
  const days = o.period.days;
  return (
    <section aria-label={`Google: ${BIZ_LABEL[o.business]}`} className="mb-8" data-biz={o.business}>
      {showTitle && <h2 className="mb-2 text-lg font-bold">{BIZ_LABEL[o.business]}</h2>}
      {o.feed.missingDays.length > 0 && (
        <p role="status" className="mb-3 rounded-xl border border-warn/40 bg-warn/[0.07] px-3 py-2.5 text-sm">
          Нет данных за {o.feed.missingDays.length} дн. периода ({o.feed.missingDays.slice(0, 4).map(ruDay).join(", ")}{o.feed.missingDays.length > 4 ? "…" : ""}). Суточный запуск скрипта дозагрузит последние 30 дней.
        </p>
      )}
      <div className="card mb-4 p-4">
        <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-base font-semibold">Итог периода</h2>
          <span className="text-xs text-muted">Цифры Google, не подтверждённые продажи.</span>
        </div>
        <p className="mb-3 text-base">
          {money ? <>За {days} дн. потрачено {eur(t.spendCents)}. </> : null}
          Google насчитал конверсий: {dec(t.conversions, t.conversions % 1 ? 1 : 0)}{money && d.cpaCents != null ? <>, одна конверсия — {eur1(Math.round(d.cpaCents))}</> : null}.
        </p>
        <TotalsTiles t={t} d={d} prev={o.prev} pd={o.prevDerived} money={money} crmLeads={o.crmLeads} />
        {o.prev && <p className="mt-2 text-xs text-muted">Сравнение с {ruDay(o.period.prevFrom)}–{ruDay(o.period.prevTo)}: зелёное — лучше, красное — хуже.</p>}
      </div>
      <Charts series={o.series} prev={o.prevSeries} money={money} />
      <Funnel t={t} />
      <ShareTiles o={o} />
      <CampaignTable rows={o.campaigns} money={money} q={q} />
      <div className="grid gap-3 md:grid-cols-2">
        <div className="card p-4 text-sm">
          <h3 className="font-semibold">Качество ключей</h3>
          {o.quality.withScore === 0 ? <p className="mt-1 text-muted">Оценок качества пока нет.</p> : <>
            <p className="mt-1">Средняя оценка (по расходу): <b className="num">{dec(o.quality.avgScore, 1)}</b> из 10 · ключей с оценкой: {num(o.quality.withScore)}</p>
            <p className="mt-0.5">Оценка 5 и ниже: <b className="num">{num(o.quality.low)}</b>{money ? <> · их расход за 30 дн. {eur(o.quality.lowSpendCents)}</> : null}</p>
            <p className="mt-0.5 text-xs text-muted">Ниже среднего: ожидаемая кликабельность — {o.quality.below.ctr}, релевантность объявления — {o.quality.below.relevance}, страница — {o.quality.below.landing}.</p>
          </>}
        </div>
        <div className="card p-4 text-sm">
          <h3 className="font-semibold">Поисковые запросы</h3>
          {o.terms.terms === 0 ? <p className="mt-1 text-muted">Запросов за период нет.</p> : <>
            <p className="mt-1">Запросов: <b className="num">{num(o.terms.terms)}</b>{money ? <> · расход {eur(o.terms.costCents)}</> : null}</p>
            {money && <p className="mt-0.5">Без результата (15+ кликов): <b className="num">{eur(o.terms.wasteCostCents)}</b> на {num(o.terms.wasteTerms)} запр.</p>}
            <p className="mt-0.5 text-xs text-muted">Минус-слова предлагаются на странице кампании и уходят на решение.</p>
          </>}
        </div>
      </div>
    </section>
  );
}

/** Period chips of the new Google screens (the Meta periods + 90 days + the previous month) and the comparison switch. */
export function GPeriodBar({ q, path, period, periods, compare, defaults }: { q: Record<string, string | undefined>; path: string; period: string; periods: readonly { key: string; label: string }[]; compare?: boolean; defaults: Record<string, string> }) {
  const href = (patch: Record<string, string>) => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...q, ...patch })) if (v && v !== defaults[k]) sp.set(k, v);
    const s = sp.toString();
    return `${path}${s ? `?${s}` : ""}`;
  };
  const chip = (on: boolean) => clsx("inline-flex min-h-[44px] shrink-0 items-center rounded-xl px-3 text-sm font-semibold", on ? "bg-ink text-white" : "bg-stone-2 text-ink-2 hover:bg-stone-3");
  return (
    <div className="-mx-4 mb-4 flex items-center gap-1.5 overflow-x-auto px-4 md:mx-0 md:px-0" role="group" aria-label="Период">
      {periods.map((p) => <Link key={p.key} href={href({ p: p.key })} aria-current={period === p.key ? "true" : undefined} className={chip(period === p.key)}>{p.label}</Link>)}
      {compare !== undefined && <Link href={href({ cmp: compare ? "off" : "prev" })} aria-pressed={compare} className={clsx(chip(false), "border", compare ? "border-primary text-ink" : "border-line")}>{compare ? "Сравнение: вкл" : "Сравнение: выкл"}</Link>}
    </div>
  );
}
