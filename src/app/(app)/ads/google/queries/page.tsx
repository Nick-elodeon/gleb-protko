import Link from "next/link";
import { redirect } from "next/navigation";
import clsx from "clsx";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { marketingScope } from "@/lib/marketing/scope";
import { MarketingHeader } from "@/components/marketing/header";
import { accessOf, loadSearchTerms, TERM_FILTERS, type TermFilter } from "@/lib/ads/google-view";
import { LABEL_RU } from "@/lib/ads/search-terms";
import { GooglePeriodBar, GoogleSubNav, chip, ghref, type GQ } from "@/components/ads/google/parts";
import { ClassifyButton, TermLabelButtons } from "@/components/ads/google/term-label";
import { eur, num } from "@/components/ads/meta/fmt";

export const dynamic = "force-dynamic";
const FILTER_LABEL: Record<TermFilter, string> = { all: "Все", waste: "Без заявок, 15+ кликов", irrelevant: "Нерелевантные", unsure: "Под вопросом", unlabeled: "Без метки", converting: "С конверсиями" };
const D = { p: "30d", f: "all" };

/** «Google → Поисковые запросы» (C.1 п.5): terms, matched keyword, labels (dictionary, validated AI, your own). Read only: no negative is sent to the cabinet. */
export default async function QueriesPage({ searchParams }: { searchParams: Promise<GQ> }) {
  const s = await getSession();
  if (!s) redirect("/login");
  if (s.features?.["ads.google"] !== true) redirect("/marketing");
  const access = accessOf(s);
  if (!access.full) redirect("/marketing");
  const sp = await searchParams;
  const ms = await marketingScope(s, sp.biz);
  const f: TermFilter = (TERM_FILTERS as readonly string[]).includes(sp.f ?? "") ? (sp.f as TermFilter) : "all";
  const data = await loadSearchTerms(s, ms, { p: sp.p ?? "30d", f, q: sp.q });
  const q: GQ = { biz: sp.biz, p: sp.p, f: sp.f, q: sp.q };
  const single = ms.biz.length === 1 ? ms.biz[0] : null;
  return (
    <div className="page-wide" data-biz={ms.scope}>
      <MarketingHeader title="Поисковые запросы" sub="Что люди набирали, прежде чем увидеть ваше объявление. Только чтение." ms={ms} actions={single && can(s, "ads.propose", { business: single }) ? <ClassifyButton business={single} /> : undefined} />
      <GoogleSubNav q={q} on="queries" />
      <GooglePeriodBar q={q} path="/ads/google/queries" period={data.period.key} defaults={D} />
      <nav aria-label="Фильтр запросов" className="-mx-4 mb-3 flex gap-1.5 overflow-x-auto px-4 md:mx-0 md:px-0">
        {TERM_FILTERS.map((k) => <Link key={k} href={ghref("/ads/google/queries", q, { f: k }, D)} aria-current={f === k ? "page" : undefined} className={clsx(chip(f === k), "text-xs sm:text-sm")}>{FILTER_LABEL[k]}</Link>)}
      </nav>
      <form action="/ads/google/queries" className="mb-3 flex gap-2">
        {sp.biz && <input type="hidden" name="biz" value={sp.biz} />}{sp.p && <input type="hidden" name="p" value={sp.p} />}{sp.f && <input type="hidden" name="f" value={sp.f} />}
        <label className="sr-only" htmlFor="tq">Найти запрос</label><input id="tq" name="q" defaultValue={sp.q ?? ""} className="input min-w-0 flex-1" placeholder="Найти запрос" maxLength={60} /><button className="btn-ghost" type="submit">Найти</button>
      </form>
      {data.rows.length === 0 ? (
        <div className="card px-5 py-8 text-center text-sm text-muted">{data.total === 0 ? "Поисковых запросов пока нет: они появятся после первого ночного синка подключённого кабинета. Для Performance Max запросы приходят по кампании." : "По этому фильтру запросов нет."}</div>
      ) : (
        <ul className="card divide-y divide-line" aria-label="Поисковые запросы">
          {data.rows.map((r) => (
            <li key={`${r.campaignId}:${r.term}`} className="px-3 py-2.5">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="min-w-0 flex-1 basis-40 break-words text-sm font-semibold">{r.term}</span>
                {r.label && <span className={clsx("chip text-xs font-semibold", r.label === "irrelevant" ? "bg-bad/10 text-bad-text" : r.label === "relevant" ? "bg-ok/10 text-ok-text" : "bg-warn/10 text-warn-text")}>{LABEL_RU[r.label]}{r.labelBy === "human" ? " (вы)" : r.labelBy === "ai" ? " (авто)" : ""}</span>}
                {r.added && <span className="chip border border-line text-xs">уже ключ или минус</span>}
              </div>
              <p className="mt-0.5 text-xs text-muted">{r.campaignName}{r.matchedKeyword ? ` · ключ «${r.matchedKeyword}»${r.matchType ? ` (${r.matchType.toLowerCase()})` : ""}` : r.sourceView === "campaign_search_term_view" ? " · по кампании (PMax)" : ""}</p>
              <p className="num mt-0.5 text-xs text-ink-2">{num(r.clicks)} кл. · {num(r.impressions)} пок.{access.money ? ` · ${eur(r.costCents, 2)}` : ""} · конв. Google {r.conversions.toLocaleString("ru-RU", { maximumFractionDigits: 1 })}{r.crmLeads ? ` · заявок CRM ${r.crmLeads}` : ""}</p>
              {r.reason && <p className="mt-0.5 break-words text-xs text-ink-2">Причина: {r.reason}</p>}
              {r.business && can(s, "ads.propose", { business: r.business }) && <div className="mt-1.5"><TermLabelButtons business={r.business} term={r.term} current={r.label && r.labelBy === "human" ? r.label : null} /></div>}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-xs text-muted">Метки: словарь (бесплатно, работа, DIY, покупка ванны, лечение), ИИ через шлюз с проверкой ответа и ваша ручная метка (она главнее). Минус-слова панель в кабинет не отправляет: добавьте их там сами.</p>
    </div>
  );
}
