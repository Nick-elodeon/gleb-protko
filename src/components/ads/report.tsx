import clsx from "clsx";
import { Money, Pill, type Tone } from "@/components/ui";
import { actionsOf, actionText, isMeasured, verdictOf, friendlyAdName, rankAds, type AdReport, type Verdict } from "@/lib/ads/core";
import { AssignCampaign } from "./activity-form";

const TONE: Record<Verdict, Tone> = { working: "ok", early: "neutral", attention: "warn", unmeasured: "info" };
const pct = (n: number | null) => (n === null ? "—" : `${n.toFixed(2)}%`);
const num = (n: number) => n.toLocaleString("ru-RU");

export function Kpis({ report }: { report: AdReport }) {
  const o = report.overview, res = report.kind === "leads" ? "Заявки" : "Покупки";
  const results = report.kind === "leads" ? report.campaigns.reduce((s, c) => s + c.purchases, 0) : o.purchases;
  const items: [string, React.ReactNode][] = [
    ["Расход", <Money key="s" value={o.spend} />], [res, num(results)],
    [report.kind === "leads" ? "Цена заявки" : "Цена покупки", o.cpa === null ? "—" : <Money key="c" value={o.cpa} />],
    [report.kind === "leads" ? "CTR" : "ROAS", report.kind === "leads" ? pct(o.ctr) : o.roas === null ? "—" : `${o.roas}×`],
  ];
  return (
    <div className="card mb-6 grid grid-cols-2 divide-line sm:grid-cols-4 sm:divide-x">
      {items.map(([l, v]) => <div key={l} className="p-4"><div className="text-xs text-muted">{l}</div><div className="num mt-1 text-2xl font-bold">{v}</div></div>)}
    </div>
  );
}

export function Actions({ report }: { report: AdReport }) {
  const a = actionsOf(report);
  if (!a.length) return null;
  return (
    <section className="mb-6" aria-label="Что сделать">
      <h2 className="mb-2 text-lg font-semibold">Что стоит сделать</h2>
      <ul className="card divide-y divide-line">{a.map((x) => <li key={x.id} className="flex gap-3 p-3 text-sm"><Pill tone={x.severity === "attention" ? "warn" : x.severity === "tip" ? "ok" : "neutral"}>{x.severity === "attention" ? "Внимание" : x.severity === "tip" ? "Подсказка" : "Инфо"}</Pill><span>{actionText(x, report.kind)}</span></li>)}</ul>
      <p className="mt-1 text-xs text-muted">Это подсказки по порогам. Рекламный кабинет Meta мы не меняем: решения принимаете вы.</p>
    </section>
  );
}

export function CampaignsTable({ report }: { report: AdReport }) {
  if (!report.campaigns.length) return null;
  const measured = isMeasured(report);
  return (
    <section className="mb-8" aria-label="Кампании по данным объявлений">
      <h2 className="mb-2 text-lg font-semibold">Кампании</h2>
      <div className="card overflow-x-auto">
        <table className="w-full min-w-[720px] text-sm">
          <thead><tr className="border-b border-line text-left text-[13px] text-muted"><th className="px-4 py-2.5 font-medium">Кампания</th><th className="px-4 py-2.5 text-right font-medium">Расход</th><th className="px-4 py-2.5 text-right font-medium">{report.kind === "leads" ? "Заявки" : "Покупки"}</th><th className="px-4 py-2.5 text-right font-medium">Цена</th><th className="px-4 py-2.5 font-medium">Вывод</th></tr></thead>
          <tbody className="divide-y divide-line">{report.campaigns.map((c) => { const v = verdictOf(c, report.kind, measured); return (
            <tr key={c.campaignId}><td className="px-4 py-2.5 font-medium">{c.campaignName || c.campaignId}</td><td className="px-4 py-2.5 text-right"><Money value={c.spend} /></td><td className="num px-4 py-2.5 text-right">{c.purchases}</td><td className="px-4 py-2.5 text-right">{c.cpa === null ? "—" : <Money value={c.cpa} />}</td>
              <td className="px-4 py-2.5"><Pill tone={TONE[v.verdict]}>{v.word}</Pill><span className="ml-2 text-xs text-muted">{v.why}</span></td></tr>); })}</tbody>
        </table>
      </div>
    </section>
  );
}

export function AdsTable({ report }: { report: AdReport }) {
  const measured = isMeasured(report);
  const ads = rankAds(report.ads);
  if (!ads.length) return null;
  return (
    <div className="card overflow-x-auto">
      <table className="w-full min-w-[820px] text-sm">
        <thead><tr className="border-b border-line text-left text-[13px] text-muted"><th className="px-4 py-2.5 font-medium">Объявление</th><th className="px-4 py-2.5 font-medium">Кампания</th><th className="px-4 py-2.5 text-right font-medium">Расход</th><th className="px-4 py-2.5 text-right font-medium">CTR</th><th className="px-4 py-2.5 text-right font-medium">{report.kind === "leads" ? "Заявки" : "Покупки"}</th><th className="px-4 py-2.5 text-right font-medium">Цена</th><th className="px-4 py-2.5 text-right font-medium">Частота</th><th className="px-4 py-2.5 font-medium">Вывод</th></tr></thead>
        <tbody className="divide-y divide-line">{ads.map((a) => { const v = verdictOf(a, report.kind, measured); return (
          <tr key={a.adId}><td className="px-4 py-2.5 font-medium">{friendlyAdName(a)}</td><td className="px-4 py-2.5 text-muted">{a.campaignName}</td><td className="px-4 py-2.5 text-right"><Money value={a.spend} /></td><td className="num px-4 py-2.5 text-right text-muted">{pct(a.ctr)}</td><td className="num px-4 py-2.5 text-right">{a.purchases}</td><td className="px-4 py-2.5 text-right">{a.cpa === null ? "—" : <Money value={a.cpa} />}</td><td className={clsx("num px-4 py-2.5 text-right", a.frequency !== null && a.frequency >= 4 && "font-semibold text-bad")}>{a.frequency ?? "—"}</td>
            <td className="px-4 py-2.5"><Pill tone={TONE[v.verdict]}>{v.word}</Pill></td></tr>); })}</tbody>
      </table>
    </div>
  );
}

export function Unassigned({ report, businesses, canAssign }: { report: AdReport; businesses: ("polar" | "homestory")[]; canAssign: boolean }) {
  if (!report.unassigned.length) return null;
  return (
    <section className="mb-8" aria-label="Кампании без бренда">
      <h2 className="mb-2 text-lg font-semibold">Кампании без бренда</h2>
      <p className="mb-2 text-sm text-muted">Бренд по названию не угадываем: привяжите кампанию вручную, иначе её видят только владельцы обоих брендов.</p>
      <ul className="card divide-y divide-line">{report.unassigned.map((u) => (
        <li key={u.campaignId} className="flex flex-wrap items-center gap-3 p-3 text-sm"><span className="min-w-0 flex-1 truncate font-medium">{u.campaignName || u.campaignId}</span><Money value={u.spend} />{canAssign && <AssignCampaign campaignId={u.campaignId} businesses={businesses} />}</li>))}</ul>
    </section>
  );
}

export function TokenDeferred() {
  return (
    <div className="card mb-8 p-4 text-sm" role="note">
      <p className="font-semibold">Автоматическая загрузка из Meta пока не подключена</p>
      <p className="mt-1 text-muted">Нужен токен с правом «ads_read» (только чтение). До этого данные можно загружать из файла или вводить вручную: отчёты, вердикты, анализ и история работают так же. Подключение отложено до выдачи токена владельцем.</p>
    </div>
  );
}
