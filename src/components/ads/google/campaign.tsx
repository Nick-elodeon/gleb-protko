import clsx from "clsx";
import type { AdGroupRow, CampaignDetail, CampaignTerm, KeywordRow } from "@/lib/ads/google-overview";
import { LABEL_RU } from "@/lib/ads/search-terms";
import { BID_RU, Charts, ShareTiles, TotalsTiles, TYPE_RU } from "./overview";
import { NegativeButton } from "./office-actions";
import { dec, eur, eur1, num, pct, statusRu } from "../meta/fmt";

const QS_WORD: Record<string, string> = { BELOW_AVERAGE: "ниже среднего", AVERAGE: "средне", ABOVE_AVERAGE: "выше среднего" };
const QS_TONE: Record<string, string> = { BELOW_AVERAGE: "bg-bad/10 text-bad-text", AVERAGE: "bg-stone-2 text-ink-2", ABOVE_AVERAGE: "bg-ok/10 text-ok-text" };
const MATCH_RU: Record<string, string> = { EXACT: "точное", PHRASE: "фразовое", BROAD: "широкое" };

function QsCell({ k }: { k: KeywordRow }) {
  if (k.qs == null) return <span className="text-xs text-muted">нет оценки</span>;
  const part = (label: string, v: string | null) => <span className={clsx("chip text-xs", QS_TONE[v ?? ""] ?? "bg-stone-2 text-muted")}>{label}: {QS_WORD[v ?? ""] ?? "—"}</span>;
  return (
    <div className="flex flex-col gap-1">
      <span className={clsx("num font-semibold", k.qs <= 4 ? "text-bad-text" : k.qs >= 7 ? "text-ok-text" : "")}>{k.qs}/10</span>
      <div className="flex flex-wrap gap-1">{part("клик", k.qsCtr)}{part("объявление", k.qsRelevance)}{part("страница", k.qsLanding)}</div>
    </div>
  );
}

function KeywordTable({ g, money }: { g: AdGroupRow; money: boolean }) {
  if (!g.keywords.length) return <p className="px-3 py-2 text-xs text-muted">Ключей с показами за период нет.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[820px] text-sm">
        <thead><tr className="text-left text-xs text-muted">
          <th className="px-3 py-1.5">Ключ</th><th className="px-2 py-1.5">Качество (из 10) и его части</th>{money && <th className="px-2 py-1.5 text-right">Ставка</th>}
          {money && <th className="px-2 py-1.5 text-right">Расход</th>}<th className="px-2 py-1.5 text-right">Клики</th><th className="px-2 py-1.5 text-right">Кликаб.</th>
          {money && <th className="px-2 py-1.5 text-right">Цена клика</th>}<th className="px-3 py-1.5 text-right">Конв.</th>
        </tr></thead>
        <tbody>{g.keywords.map((k) => (
          <tr key={k.id} className="border-t border-line/60 align-top">
            <td className="px-3 py-2"><span className="font-semibold">{k.text}</span><span className="block text-xs text-muted">{k.matchType ? MATCH_RU[k.matchType.toUpperCase()] ?? k.matchType.toLowerCase() : ""}{k.status ? ` · ${statusRu(k.status) || k.status}` : ""}</span></td>
            <td className="px-2 py-2"><QsCell k={k} /></td>
            {money && <td className="num px-2 py-2 text-right">{k.cpcBidCents != null ? eur1(k.cpcBidCents) : "—"}</td>}
            {money && <td className="num px-2 py-2 text-right">{eur(k.spendCents)}</td>}
            <td className="num px-2 py-2 text-right">{num(k.clicks)}</td>
            <td className="num px-2 py-2 text-right">{pct(k.impressions > 0 ? k.clicks / k.impressions : null, 1)}</td>
            {money && <td className="num px-2 py-2 text-right">{k.clicks > 0 ? eur1(Math.round(k.spendCents / k.clicks)) : "—"}</td>}
            <td className="num px-3 py-2 text-right">{dec(k.conversions, k.conversions % 1 ? 1 : 0)}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function TermsTable({ terms, money, objectId, canPropose }: { terms: CampaignTerm[]; money: boolean; objectId: string | null; canPropose: boolean }) {
  if (!terms.length) return <div className="card mb-4 px-5 py-6 text-center text-sm text-muted">Поисковых запросов за период нет.</div>;
  const sugg = terms.filter((t) => t.suggestion?.state === "suggest");
  return (
    <section aria-label="Поисковые запросы кампании" className="card mb-4 overflow-x-auto">
      <div className="px-3 pt-3">
        <h2 className="text-base font-semibold">Поисковые запросы</h2>
        <p className="text-xs text-muted">Что люди набирали перед кликом. Предложений в минус-слова: {sugg.length}. Предложение уходит на решение, кабинет сам не меняется.</p>
      </div>
      <table className="mt-2 w-full min-w-[760px] text-sm">
        <thead><tr className="text-left text-xs text-muted">
          <th className="px-3 py-1.5">Запрос</th><th className="px-2 py-1.5 text-right">Клики</th>{money && <th className="px-2 py-1.5 text-right">Расход</th>}
          <th className="px-2 py-1.5 text-right">Конв.</th><th className="px-3 py-1.5">Минус-слово</th>
        </tr></thead>
        <tbody>{terms.map((t) => (
          <tr key={t.term} className="border-t border-line/60 align-top">
            <td className="px-3 py-2">
              <span className="break-words font-semibold">{t.term}</span>
              <span className="block text-xs text-muted">{t.matchedKeyword ? `ключ «${t.matchedKeyword}»` : t.sourceView === "campaign_search_term_view" ? "Performance Max" : ""}{t.label ? ` · ${LABEL_RU[t.label]}${t.labelBy === "human" ? " (вы)" : " (авто)"}` : ""}{t.added ? " · уже ключ или минус" : ""}</span>
            </td>
            <td className="num px-2 py-2 text-right">{num(t.clicks)}</td>
            {money && <td className="num px-2 py-2 text-right">{eur(t.costCents, 2)}</td>}
            <td className="num px-2 py-2 text-right">{dec(t.conversions, t.conversions % 1 ? 1 : 0)}</td>
            <td className="px-3 py-2 text-xs">
              {t.suggestion?.state === "suggest" && <div className="flex flex-col items-start gap-1"><span className="text-warn-text">Предлагаем: {t.suggestion.reason}</span>{canPropose && objectId && <NegativeButton objectId={objectId} text={t.suggestion.text} why={`Поисковый запрос: ${t.suggestion.reason}`} />}</div>}
              {t.suggestion?.state === "blocked" && <span className="text-muted">Не предлагаем: {t.suggestion.reason}{t.suggestion.conflicts.length ? ` (${t.suggestion.conflicts.join(", ")})` : ""}</span>}
            </td>
          </tr>
        ))}</tbody>
      </table>
    </section>
  );
}

export function CampaignView({ d, money, canPropose }: { d: CampaignDetail; money: boolean; canPropose: boolean }) {
  const c = d.campaign;
  const meta = [c.channelType ? TYPE_RU[c.channelType] ?? c.channelType : null, statusRu(c.status) || c.status, c.bidStrategy ? `ставки: ${BID_RU[c.bidStrategy] ?? c.bidStrategy}` : null, money && c.budgetDailyCents != null ? `бюджет ${eur(c.budgetDailyCents)} в день` : null].filter(Boolean).join(" · ");
  const fakeOverview = { share: { searchIs: c.searchIs, budgetLostIs: c.budgetLostIs, rankLostIs: c.rankLostIs, topImpPct: c.topImpPct, absTopImpPct: c.absTopImpPct } } as Parameters<typeof ShareTiles>[0]["o"];
  return (
    <>
      <p className="mb-3 text-sm text-muted">{meta}</p>
      <div className="card mb-4 p-4">
        <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2"><h2 className="text-base font-semibold">Итог периода</h2><span className="text-xs text-muted">Цифры Google, не подтверждённые продажи.</span></div>
        <TotalsTiles t={c} d={d.derived} prev={c.prev} pd={d.prevDerived} money={money} crmLeads={c.crmLeads} />
      </div>
      <Charts series={d.series} prev={d.prevSeries} money={money} />
      <ShareTiles o={fakeOverview} />
      {d.assetGroups.length > 0 && (
        <section aria-label="Группы ресурсов" className="card mb-4 overflow-x-auto">
          <h2 className="px-3 pt-3 text-base font-semibold">Группы ресурсов (Performance Max)</h2>
          <table className="w-full min-w-[480px] text-sm"><tbody>{d.assetGroups.map((a) => (
            <tr key={a.id} className="border-t border-line/60"><td className="px-3 py-2 font-semibold">{a.name}</td>{money && <td className="num px-2 py-2 text-right">{eur(a.spendCents)}</td>}<td className="num px-2 py-2 text-right">{num(a.clicks)} кл.</td><td className="num px-3 py-2 text-right">{dec(a.conversions, a.conversions % 1 ? 1 : 0)} конв.</td></tr>
          ))}</tbody></table>
          <p className="px-3 pb-3 text-xs text-muted">У Performance Max нет групп объявлений и ключей: Google сам подбирает показы.</p>
        </section>
      )}
      {d.adGroups.length > 0 && (
        <section aria-label="Группы объявлений" className="mb-4">
          <h2 className="mb-2 text-base font-semibold">Группы объявлений и ключи</h2>
          <ul className="card divide-y divide-line">{d.adGroups.map((g, i) => (
            <li key={g.id}>
              <details open={i === 0}>
                <summary className="flex min-h-[44px] cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                  <span className="min-w-0 flex-1 basis-40 font-semibold">{g.name}</span>
                  {g.status && <span className="text-xs text-muted">{statusRu(g.status) || g.status}</span>}
                  {money && <span className="num text-sm font-semibold">{eur(g.spendCents)}</span>}
                  <span className="num text-xs text-ink-2">{num(g.clicks)} кл. · {pct(g.impressions > 0 ? g.clicks / g.impressions : null, 1)} · {dec(g.conversions, g.conversions % 1 ? 1 : 0)} конв.{money && g.conversions > 0 ? ` · ${eur1(Math.round(g.spendCents / g.conversions))} за конв.` : ""}</span>
                  <span className="text-xs text-muted">ключей: {g.keywords.length}</span>
                </summary>
                <KeywordTable g={g} money={money} />
              </details>
            </li>
          ))}</ul>
          <p className="mt-2 text-xs text-muted">Оценка качества — последняя за 14 дней. Части: клик, объявление, страница.</p>
        </section>
      )}
      <TermsTable terms={d.terms} money={money} objectId={c.objectId} canPropose={canPropose} />
    </>
  );
}
