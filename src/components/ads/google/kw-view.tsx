import Link from "next/link";
import clsx from "clsx";
import type { BizKeywords, AccountKeyword } from "@/lib/kw/view";
import type { CoreRow } from "@/lib/kw/store";
import { guessLang } from "@/lib/kw/normalize";
import { eur, num } from "../meta/fmt";
import { AddIdeaForm, IdeasPanel, KeywordStatus, LandingForm, ListStatus, LoadCoreButton, PlannerButton, TermIdeaButton } from "./kw-actions";
import { chip, ghref, type GQ } from "./parts";

const INTENT: Record<string, string> = { hot: "горячий", warm: "тёплый", info: "информационный", brand: "бренд", competitor_brand: "чужой бренд", negative: "минус" };
const ST: Record<string, string> = { idea: "идея", active: "в работу", paused: "пауза", negative: "минус", rejected: "отклонён" };
const ACC: Record<CoreRow["accountStatus"], string> = { active: "в аккаунте", paused: "в аккаунте, на паузе", none: "нет в аккаунте", negative: "минус" };
const BIZ_NAME = { polar: "Polar Recovery Club", homestory: "HomeStory Riga" } as const;
const LANG_NAME = { lv: "LV", ru: "RU", en: "EN" } as const;
const LIST_ST: Record<string, string> = { proposed: "предложено", in_account: "в аккаунте", rejected: "отклонено" };

/** Volume as the range Keyword Planner gave: «0–10» for niche words, never as an absolute number. */
function Volume({ m }: { m: CoreRow["metric"] }) {
  if (!m) return <span className="text-muted">объём не загружен</span>;
  const low = m.rangeLow, high = m.rangeHigh;
  const txt = low != null && high != null ? (low === high ? `${low}` : `${low}–${high}`) : m.avgMonthlySearches != null ? `~${m.avgMonthlySearches}` : "нет данных";
  const tiny = (high ?? m.avgMonthlySearches ?? 0) <= 10;
  return <span className="num">{txt} в мес.{tiny && <span className="ml-1 text-muted">(мало данных, не считать нулём)</span>}</span>;
}
const bid = (micros: number | null) => (micros == null ? null : eur(Math.round(micros / 10_000), 2));

function CoreList({ b, money, canManage, canIdea }: { b: BizKeywords; money: boolean; canManage: boolean; canIdea: boolean }) {
  const groups = new Map<string, CoreRow[]>();
  for (const r of b.rows) groups.set(r.cluster, [...(groups.get(r.cluster) ?? []), r]);
  return (
    <div className="space-y-3">
      {[...groups.entries()].map(([cluster, rows]) => (
        <details key={cluster} className="card" open={groups.size <= 3}>
          <summary className="flex min-h-[44px] cursor-pointer list-none items-center justify-between gap-2 px-3 py-2"><span className="text-sm font-semibold">{cluster}</span><span className="text-xs text-muted">{rows.length}</span></summary>
          <ul className="divide-y divide-line border-t border-line">
            {rows.map((r) => (
              <li key={r.id} className="px-3 py-2.5">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="min-w-0 flex-1 basis-40 break-words text-sm font-semibold">{r.text}</span>
                  <span className="chip border border-line text-xs">{LANG_NAME[r.lang]}</span><span className="chip border border-line text-xs">{INTENT[r.intent] ?? r.intent}</span>
                  {r.gap && <span className="chip bg-warn/10 text-xs font-semibold text-warn-text">спрос есть, ключа нет</span>}
                </div>
                <p className="mt-0.5 text-xs text-ink-2"><Volume m={r.metric} />{r.metric?.competition ? ` · конкуренция: ${r.metric.competition.toLowerCase()}` : ""}{money && r.metric && (r.metric.bidLowMicros != null || r.metric.bidHighMicros != null) ? ` · ставка верха страницы ${bid(r.metric.bidLowMicros) ?? "—"}–${bid(r.metric.bidHighMicros) ?? "—"}` : ""}</p>
                <p className="mt-0.5 text-xs text-muted">Google: {ACC[r.accountStatus]} · статус: {ST[r.status] ?? r.status}{r.inAccount ? ` · 30 дней: ${num(r.clicks30)} кл.${money ? `, ${eur(r.spendCents30)}` : ""}, конв. ${r.conv30.toLocaleString("ru-RU", { maximumFractionDigits: 1 })}` : ""}</p>
                {r.intent === "competitor_brand" && <p className="mt-0.5 text-xs text-warn-text">Чужой бренд: не использовать в тексте объявления; приоритет низкий.</p>}
                {canManage && <div className="mt-1.5"><KeywordStatus id={r.id} status={r.status} /></div>}
              </li>
            ))}
          </ul>
        </details>
      ))}
      {canIdea && <div className="card p-3"><h4 className="mb-2 text-sm font-semibold">Новая идея</h4><AddIdeaForm business={b.business} /></div>}
    </div>
  );
}

export function KeywordsBusiness({ b, q, money, canManage, canIdea }: { b: BizKeywords; q: GQ; money: boolean; canManage: boolean; canIdea: boolean }) {
  const D = { f: "all", v: "core" };
  const lp = (lang: "lv" | "ru" | "en") => b.lang.find((x) => x.lang === lang)!;
  return (
    <section aria-label={BIZ_NAME[b.business]} className="mb-8 space-y-4" data-biz={b.business}>
      <h2 className="text-lg font-bold">{BIZ_NAME[b.business]}</h2>
      {!b.loaded ? (
        <div className="card space-y-2 p-4 text-sm"><p className="font-semibold">Ядро не загружено</p><p className="text-ink-2">Стартовое ядро из ресерча (2 бизнеса × 3 языка) вносится как данные: ключи со статусом «идея», стартовые минус-списки со статусом «предложено». Объёмы приходят из Keyword Planner после подключения Google Ads.</p>{canManage && <LoadCoreButton business={b.business} />}</div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Фильтры ядра">
            {([["all", "Все"], ["gap", "Спрос есть, ключа нет"], ["missing", "Нет в аккаунте"], ["expensive", "Дорогие без заявок"], ["new", "Новые идеи"]] as const).map(([k, l]) => <Link key={k} href={ghref("/ads/google/keywords", q, { f: k }, D)} aria-current={(q.f ?? "all") === k ? "page" : undefined} className={clsx(chip((q.f ?? "all") === k), "text-xs sm:text-sm")}>{l}</Link>)}
            {(["lv", "ru", "en"] as const).map((l) => <Link key={l} href={ghref("/ads/google/keywords", q, { lang: q.lang === l ? undefined : l }, D)} aria-pressed={q.lang === l} className={clsx(chip(q.lang === l), "text-xs sm:text-sm")}>{LANG_NAME[l]}</Link>)}
          </div>
          {b.lastMetricsMonth && <p className="text-xs text-muted">Объёмы Keyword Planner за {b.lastMetricsMonth.slice(0, 7)}: обновляются раз в месяц, по нишевым запросам Латвии часто «0–10». «Нет объёма» не повод удалять ключ.</p>}
          {b.rows.length === 0 ? <p className="text-sm text-muted">По фильтру ничего нет.</p> : <CoreList b={b} money={money} canManage={canManage} canIdea={canIdea} />}
        </>
      )}

      <div className="card space-y-2 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-semibold">Идеи</h3>{canManage && b.plannerReady && <PlannerButton />}</div>
        <IdeasPanel business={b.business} enabled={b.plannerReady && canIdea} />
        {b.termIdeas.length > 0 && (
          <div><h4 className="mb-1 mt-2 text-xs font-semibold text-muted">Из поисковых запросов: 2 и больше конверсий, цена в цели</h4>
            <ul className="divide-y divide-line rounded-xl border border-line">{b.termIdeas.map((t) => <li key={t.term} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm"><span className="min-w-0 flex-1 basis-32 break-words font-semibold">{t.term}</span><span className="num text-xs text-muted">{t.conversions.toLocaleString("ru-RU", { maximumFractionDigits: 1 })} конв.{money ? ` · ${eur(t.costCents)}` : ""}</span>{canIdea && <TermIdeaButton business={b.business} term={t.term} lang={guessLang(t.term)} />}</li>)}</ul></div>
        )}
      </div>

      <div className="card space-y-2 p-3">
        <h3 className="text-sm font-semibold">Минус-слова: стартовые списки</h3>
        {b.conflicts.length > 0 && <p role="alert" className="rounded-lg border border-bad/40 bg-bad/[0.05] px-3 py-2 text-sm">Минус-слова блокируют активные ключи: {b.conflicts.length}. Смотрите «Google → Минус-слова».</p>}
        {b.lists.length === 0 ? <p className="text-sm text-muted">Списков пока нет: они появятся вместе со стартовым ядром.</p> : (
          <ul className="space-y-2">{b.lists.map((l) => (
            <li key={l.id}><details className="rounded-xl border border-line">
              <summary className="flex min-h-[44px] cursor-pointer list-none flex-wrap items-center gap-2 px-3 py-2"><span className="min-w-0 flex-1 text-sm font-semibold">{l.name}</span><span className="chip border border-line text-xs">{LIST_ST[l.status] ?? l.status}</span><span className="text-xs text-muted">{l.items.length}</span></summary>
              <div className="space-y-2 border-t border-line px-3 py-2"><p className="break-words text-sm text-ink-2">{l.items.map((i) => i.text).join(", ")}</p>{canManage && <ListStatus id={l.id} status={l.status} />}<p className="text-xs text-muted">Панель ничего не отправляет в Google Ads: добавьте список в кабинете сами и отметьте здесь.</p></div>
            </details></li>
          ))}</ul>
        )}
      </div>

      <div className="card space-y-2 p-3">
        <h3 className="text-sm font-semibold">Языковая проверка</h3>
        <p className="text-xs text-muted">С сентября 2026 ручные языковые критерии в Search не поддерживаются: язык держат тексты, ключи и отдельные кампании.</p>
        <ul className="space-y-3">{(["lv", "ru", "en"] as const).map((l) => { const r = lp(l); return (
          <li key={l} className="text-sm">
            <p className="font-semibold">{LANG_NAME[l]}: ключей {r.keywords}, кампаний и групп {r.accountObjects}, страниц {r.landingPages}</p>
            {r.problems.length === 0 ? <p className="text-xs text-ok-text">{r.keywords === 0 ? "Ключей на этом языке нет." : "Замечаний нет."}</p> : r.problems.map((p) => <p key={p} className="text-xs text-warn-text">{p}</p>)}
            {canManage && r.keywords > 0 && <div className="mt-1"><LandingForm business={b.business} lang={l} /></div>}
          </li>
        ); })}</ul>
      </div>
    </section>
  );
}

const QS_TXT = (xs: (number | null)[]) => (xs.length ? xs.map((x) => x ?? "·").join(" → ") : "нет");
export function AccountKeywords({ rows, money }: { rows: AccountKeyword[]; money: boolean }) {
  if (!rows.length) return <div className="card px-5 py-8 text-center text-sm text-muted">Ключей из кабинета пока нет: они появятся после первого синка.</div>;
  return (
    <ul className="card divide-y divide-line" aria-label="Ключи кабинета">
      {rows.map((k) => (
        <li key={k.id} className="px-3 py-2.5">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1"><span className="min-w-0 flex-1 basis-40 break-words text-sm font-semibold">{k.text}{k.matchType ? <span className="ml-1 text-xs font-normal text-muted">[{k.matchType.toLowerCase()}]</span> : null}</span>{k.status && k.status !== "ENABLED" && <span className="chip border border-line text-xs">{k.status === "PAUSED" ? "пауза" : k.status.toLowerCase()}</span>}</div>
          <p className="mt-0.5 text-xs text-muted">{k.campaignName}</p>
          <p className="num mt-0.5 text-xs text-ink-2">30 дней: {num(k.clicks)} кл.{money ? `, ${eur(k.spendCents)}` : ""}, конв. Google {k.conversions.toLocaleString("ru-RU", { maximumFractionDigits: 1 })}</p>
          <p className="num mt-0.5 text-xs text-ink-2">Качество по дням: {QS_TXT(k.qs)}{k.qsParts ? ` · кликабельность ${k.qsParts.ctr ?? "—"}, релевантность ${k.qsParts.relevance ?? "—"}, страница ${k.qsParts.landing ?? "—"}` : ""}</p>
        </li>
      ))}
    </ul>
  );
}
