import clsx from "clsx";
import type { GoogleNode } from "@/lib/ads/google-view";
import { StatusPill } from "@/components/ui/index";
import { dec, eur, eur1, num, pct, statusRu, statusTone } from "../meta/fmt";

const LEVEL: Record<GoogleNode["level"], string> = { campaign: "Кампания", ad_group: "Группа", ad: "Объявление", keyword: "Ключ", asset_group: "Группа ресурсов (PMax)" };
const TYPE: Record<string, string> = { SEARCH: "Поиск", PERFORMANCE_MAX: "Performance Max", DISPLAY: "Медийная", SHOPPING: "Покупки", VIDEO: "Видео", DEMAND_GEN: "Demand Gen", LOCAL: "Локальная", SMART: "Smart" };
const BID: Record<string, string> = { TARGET_CPA: "целевая цена конверсии", TARGET_ROAS: "целевая отдача", MAXIMIZE_CONVERSIONS: "максимум конверсий", MAXIMIZE_CONVERSION_VALUE: "максимум ценности", MANUAL_CPC: "ручная цена клика", TARGET_SPEND: "максимум кликов", TARGET_IMPRESSION_SHARE: "доля показов" };
const QS_WORD: Record<string, string> = { BELOW_AVERAGE: "ниже среднего", AVERAGE: "средне", ABOVE_AVERAGE: "выше среднего" };
const DOT = { green: "bg-ok", yellow: "bg-warn", red: "bg-bad", grey: "bg-muted/50" } as const;
const LIGHT_WORD = { green: "в норме", yellow: "внимание", red: "проблема", grey: "нет вывода" } as const;

function Row({ n, money }: { n: GoogleNode; money: boolean }) {
  const ctr = n.impressions > 0 ? n.clicks / n.impressions : null;
  const cpc = n.clicks > 0 ? Math.round(n.spendCents / n.clicks) : null;
  return (
    <>
      <summary className="flex min-h-[44px] cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
        <span className={clsx("h-2.5 w-2.5 shrink-0 rounded-full", DOT[n.light])} aria-hidden /><span className="sr-only">{LIGHT_WORD[n.light]}: {n.lightText}</span>
        <span className="min-w-0 flex-1 basis-40 break-words text-sm font-semibold">{n.name || n.id}{n.matchType ? <span className="ml-1 text-xs font-normal text-muted">[{n.matchType.toLowerCase()}]</span> : null}</span>
        <span className="text-xs text-muted">{LEVEL[n.level]}</span>
        {n.status && <StatusPill tone={statusTone(n.status)}>{statusRu(n.status) || n.status}</StatusPill>}
        {money && <span className="num text-sm font-semibold">{eur(n.spendCents)}</span>}
        <span className="num text-xs text-ink-2">{num(n.clicks)} кл.</span>
        {n.level === "keyword" && n.qs?.score != null && <span className="chip border border-line text-xs">QS {n.qs.score}/10</span>}
      </summary>
      <div className="grid grid-cols-2 gap-x-4 gap-y-1 border-t border-line/60 bg-stone-2/40 px-3 py-2 text-xs text-ink-2 sm:grid-cols-4">
        <span>Показы: <b className="num">{num(n.impressions)}</b></span><span>Кликабельность: <b className="num">{pct(ctr, 2)}</b></span>
        {money && <span>Цена клика: <b className="num">{cpc != null ? eur1(cpc) : "—"}</b></span>}
        <span>Конверсии Google: <b className="num">{dec(n.conversions, 0)}</b></span>
        {money && n.crmLeads !== null && <span>Заявки CRM: <b className="num">{num(n.crmLeads)}</b></span>}
        {money && n.crmLeads !== null && n.crmLeads > 0 && <span>Цена заявки CRM: <b className="num">{eur1(Math.round(n.spendCents / n.crmLeads))}</b></span>}
        {n.level === "campaign" && <>
          {n.channelType && <span>Тип: <b>{TYPE[n.channelType] ?? n.channelType}</b></span>}
          {n.bidStrategy && <span>Ставки: <b>{BID[n.bidStrategy] ?? n.bidStrategy}</b></span>}
          {money && n.budgetDailyCents != null && <span>Бюджет в день: <b className="num">{eur(n.budgetDailyCents)}</b>{n.budgetShared ? <span className="ml-1 chip bg-warn/10 text-warn-text">общий</span> : null}</span>}
          <span>Доля показов: <b className="num">{pct(n.searchIs, 0)}</b></span><span>Потеряно (бюджет): <b className="num">{pct(n.budgetLostIs, 0)}</b></span><span>Потеряно (рейтинг): <b className="num">{pct(n.rankLostIs, 0)}</b></span>
          <span>Верх страницы: <b className="num">{pct(n.topImpPct, 0)}</b></span><span>Самый верх: <b className="num">{pct(n.absTopImpPct, 0)}</b></span>
        </>}
        {n.level === "keyword" && (n.qs?.score != null
          ? <span className="col-span-2 sm:col-span-4">Качество: ожидаемая кликабельность — {QS_WORD[n.qs.ctr ?? ""] ?? "—"}, релевантность объявления — {QS_WORD[n.qs.relevance ?? ""] ?? "—"}, страница — {QS_WORD[n.qs.landing ?? ""] ?? "—"}</span>
          : <span className="col-span-2 sm:col-span-4">Оценка качества появится, когда у ключа будет достаточно показов.</span>)}
        {n.level === "asset_group" && <span className="col-span-2 sm:col-span-4">Performance Max: данные только по кампании и группам ресурсов; групп объявлений и ключей у неё нет.</span>}
        <span className="col-span-2 sm:col-span-4">{n.enough ? "Данных достаточно." : "Данных мало (меньше 100 кликов)."} {n.lightText}</span>
      </div>
    </>
  );
}

function Node({ n, money, depth }: { n: GoogleNode; money: boolean; depth: number }) {
  return (
    <li>
      <details className="group" open={depth === 0 && n.children.length > 0 ? undefined : undefined}>
        <Row n={n} money={money} />
        {n.children.length > 0 && <ul className="ml-3 border-l border-line/70 pl-1">{n.children.map((c) => <Node key={`${c.level}:${c.id}`} n={c} money={money} depth={depth + 1} />)}</ul>}
      </details>
    </li>
  );
}

/** Item 4 (and the Quality Score of item 6 on keyword rows). Campaign → group → keyword / ad; PMax: campaign → asset group only. */
export function GoogleTree({ tree, money, unassigned, isOwner }: { tree: GoogleNode[]; money: boolean; unassigned: number; isOwner: boolean }) {
  if (!tree.length) return <div className="card px-5 py-8 text-center text-sm text-muted">За выбранный период кампаний с показами нет. Данные появятся после первого синка кабинета.</div>;
  return (
    <section aria-label="Дерево кампаний" className="mb-6">
      <ul className="card divide-y divide-line">{tree.map((n) => <Node key={n.id} n={n} money={money} depth={0} />)}</ul>
      {unassigned > 0 && isOwner && <p className="mt-2 text-xs text-warn-text">Кампаний без привязки к бизнесу: {unassigned}. Привяжите их в «Подключениях».</p>}
    </section>
  );
}
