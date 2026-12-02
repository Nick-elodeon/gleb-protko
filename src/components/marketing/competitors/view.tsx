import Link from "next/link";
import type { ReactNode } from "react";
import { EmptyState } from "@/components/ui/empty-state";
import { InfoTip } from "@/components/ui/info-tip";
import type { BusinessView, CompetitorsScreen, CompetitorsView } from "@/lib/competitors/view";
import { AddCompetitorForm, AddDomainForm, AuctionUpload, EventButtons, ObservationForm, ProposeKeyButton, RadarPageForm, RadarRefreshButton, RefreshButton, SettingsForm, WatchHotButton, WatchToggle } from "./actions";
import { offerLabel } from "@/lib/competitors/adlibrary/radar";

const TABS: { v: CompetitorsView; label: string }[] = [{ v: "feed", label: "Лента" }, { v: "radar", label: "Реклама в Meta" }, { v: "list", label: "Конкуренты" }, { v: "keys", label: "Ключи" }];
const pct = (n: number | null) => (n === null ? "нет данных" : `${n}%`);
const TREND = { up: "растёт", down: "падает", flat: "без изменений" } as const;

function Sources({ b, sc }: { b: BusinessView; sc: CompetitorsScreen }) {
  const f = b.freshness;
  return (
    <p className="text-xs text-muted" aria-label="Источники и свежесть данных">
      Выдача Google (поставщик SERP): {f.serpLastDay ? `последний снимок ${f.serpLastDay}` : "снимков нет"}
      {" · "}Auction Insights: {f.auction ? `период по ${f.auction.periodTo}, загружено ${f.auction.uploadedAt}` : "не загружен"}
      {" · "}Библиотека рекламы Meta: {f.adLibrarySource === "api" ? `автоматически${f.adLibraryLast ? `, ${f.adLibraryLast}` : ""}` : f.adLibrarySource === "manual" ? `вручную${f.adLibraryLast ? `, ${f.adLibraryLast}` : ""}` : "нет данных"}
      {sc.money && sc.serp.limitUsd !== null && <> {" · "}Расход на SERP за месяц: ${sc.serp.spentUsd ?? 0} из ${sc.serp.limitUsd}</>}
    </p>
  );
}

function Feed({ b }: { b: BusinessView }) {
  // lint-copy-allow: старый текст пустого состояния
  if (!b.events.length) return <EmptyState type="first" title="Пока без новостей о конкурентах" text={<>Когда конкурент появится на ваших ключах или заметно изменит долю показов, это будет здесь. <InfoTip label="Что нужно для слежки" text="Нужны снимки поисковой выдачи: подключите поставщика в «Подключениях» и отметьте ключевые слова, за которыми следить." /></>} action={<Link href="/marketing/connections" className="btn-primary">Добавить конкурентов</Link>} />;
  return (
    <ul className="space-y-2">
      {b.digest && <li className="card p-3"><p className="text-xs text-muted">Сводка недели с {b.digest.weekStart} ({b.digest.mode === "ai" ? "ассистент" : "по шаблону"})</p><p className="whitespace-pre-line text-sm">{b.digest.text}</p></li>}
      {b.events.map((e) => (
        <li key={e.id} className="card flex flex-wrap items-start justify-between gap-2 p-3">
          <div className="min-w-0 flex-1">
            <p className="text-sm">{e.fresh && <span className="mr-2 rounded bg-accent/10 px-1.5 text-xs">новое</span>}{e.text}</p>
            <p className="text-xs text-muted">{e.day}{e.cluster ? ` · ${e.cluster}` : ""}{e.ruleKey ? ` · правило ${e.ruleKey}` : ""} · источник: {e.kind === "new_ads" ? "Библиотека рекламы" : e.kind === "auction_share_change" ? "Auction Insights" : "выдача Google"}</p>
          </div>
          {!e.seen && <EventButtons business={b.business} id={e.id} />}
        </li>
      ))}
    </ul>
  );
}

const LANG: Record<string, string> = { lv: "латышский", ru: "русский", en: "английский", lt: "литовский", et: "эстонский", de: "немецкий" };
const PLATFORM: Record<string, string> = { facebook: "Facebook", instagram: "Instagram", messenger: "Messenger", audience_network: "сайты партнёров", threads: "Threads", whatsapp: "WhatsApp" };

/** «Реклама в Meta» (радар из Social Assist): что конкуренты показывают сейчас, сколько дней, с какими предложениями. Только библиотека рекламы Meta. */
export function RadarTab({ b, sc }: { b: BusinessView; sc: CompetitorsScreen }) {
  const r = b.radar;
  const active = r ? r.ads.filter((a) => a.active) : [];
  const pagesMissing = b.competitors.filter((c) => c.kind !== "person" && c.metaPageIds.length === 0);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {sc.canRun && sc.adLibraryApi && <RadarRefreshButton business={b.business} />}
        <span className="text-xs text-muted">{sc.adLibraryApi ? `Библиотека читается по понедельникам${r?.lastRead ? `, последний раз ${r.lastRead}` : ""}.` : "Доступ к библиотеке рекламы не подключён: владелец подключает его в «Подключениях». Пока можно добавлять наблюдения вручную."}</span>
      </div>
      <p className="text-xs text-muted">Только тексты, даты, языки и площадки. <InfoTip label="Что видно в библиотеке" text="Бюджетов, аудиторий и результатов в библиотеке нет. «Идёт 30+ дней» значит «наверное, работает», это не факт." /></p>
      {r && r.signals.length > 0 && (
        <div className="card p-3"><h3 className="text-sm font-semibold">Что заметно</h3>
          <ul className="space-y-1 text-sm">{r.signals.slice(0, 12).map((x, i) => <li key={i}><span className="text-xs text-muted">{x.day} · </span>{x.text}</li>)}</ul>
        </div>
      )}
      {r && r.competitors.length > 0 && (
        <ul className="grid gap-2 sm:grid-cols-2" aria-label="Конкуренты в Meta">
          {r.competitors.map((c) => (
            <li key={c.competitorId ?? c.name} className="card space-y-1 p-3 text-sm">
              <h3 className="font-semibold">{c.name}</h3>
              <p>Идёт сейчас: {c.active} из {c.total}{c.longest !== null ? ` · самое долгое ${c.longest} дн.` : ""}</p>
              {c.offers.length > 0 && <p className="text-xs">Предложения: {c.offers.map(offerLabel).join(", ")}</p>}
              {c.languages.length > 0 && <p className="text-xs text-muted">Языки: {c.languages.map(([l, n]) => `${LANG[l] ?? l} ${n}`).join(", ")}</p>}
              {c.platforms.length > 0 && <p className="text-xs text-muted">Где: {c.platforms.map((p) => PLATFORM[p] ?? p).join(", ")}</p>}
            </li>
          ))}
        </ul>
      )}
      {active.length === 0 ? <EmptyState type="first" title="Активной рекламы конкурентов не видно" text="Добавьте конкурентам страницы Facebook." /> : (
        <ul className="space-y-2" aria-label="Объявления конкурентов">
          {active.slice(0, 60).map((a) => (
            <li key={a.id} className="card space-y-1 p-3 text-sm">
              <p className="text-xs text-muted">{a.competitor} · {a.days !== null ? `идёт ${a.days} дн.` : "срок неизвестен"}{a.deliveryStart ? ` · с ${a.deliveryStart}` : ""}{a.language ? ` · ${LANG[a.language] ?? a.language}` : ""}{a.longRunner && <span className="ml-2 rounded bg-ok/10 px-1.5 text-ok-text">наверное, работает</span>}</p>
              {a.title && <p className="font-semibold">{a.title}</p>}
              {a.text && <p className="whitespace-pre-line text-ink-2">{a.text.slice(0, 400)}</p>}
              <p className="text-xs text-muted">{a.offers.length ? `Предложения: ${a.offers.map(offerLabel).join(", ")}` : ""}{a.domains.length ? `${a.offers.length ? " · " : ""}ведёт на ${a.domains.join(", ")}` : ""}{a.url && <> · <a className="underline" href={a.url} target="_blank" rel="noopener noreferrer">в библиотеке</a></>}</p>
            </li>
          ))}
        </ul>
      )}
      {sc.canRun && pagesMissing.length > 0 && (
        <details className="card p-3"><summary className="min-h-[44px] cursor-pointer text-sm font-semibold">Страницы Facebook конкурентов ({pagesMissing.length} без страницы)</summary>
          <div className="space-y-2 pt-2">{pagesMissing.map((c) => <RadarPageForm key={c.id} business={b.business} id={c.id} name={c.name} />)}</div>
        </details>
      )}
    </div>
  );
}

function List({ b, sel, canRun }: { b: BusinessView; sel: string | null; canRun: boolean }) {
  return (
    <div className="space-y-3">
      {/* lint-copy-allow: старый текст пустого состояния */}
      {b.competitors.length === 0 && <EmptyState type="first" title="Конкурентов пока нет" text="Добавьте сайты конкурентов: так мы отличим их от других рекламодателей в выдаче. Только публичные данные: выдача, публичная библиотека рекламы и ваши отчёты." />}
      {b.competitors.map((c) => (
        <article key={c.id} className="card space-y-1 p-3">
          <h3 className="text-sm font-semibold"><Link href={`?v=list&c=${c.id}&biz=${b.business}`}>{c.name}</Link>{c.kind === "person" && <span className="ml-2 text-xs text-muted">частное лицо: только ссылка</span>}</h3>
          <p className="text-xs text-muted">{c.domains.join(", ") || "сайт не указан"} · доля в выдаче за 7 дней: {pct(c.googleShare7)} (30 дней: {pct(c.googleShare30)}) · объявлений в Meta: {c.metaAds}</p>
          {c.libraryUrl && <a className="text-sm underline" href={c.libraryUrl} target="_blank" rel="noopener noreferrer">Открыть в библиотеке рекламы</a>}
          {sel === c.id && b.selectedCompetitor && (
            <div className="space-y-2 pt-2">
              {b.selectedCompetitor.headlines.length > 0 && <div><h4 className="text-sm font-semibold">Заголовки в Google</h4><ul className="list-disc pl-5 text-sm">{b.selectedCompetitor.headlines.map((h) => <li key={h}>{h}</li>)}</ul></div>}
              {b.selectedCompetitor.metaItems.length > 0 && <div><h4 className="text-sm font-semibold">Реклама в Meta</h4><ul className="space-y-1 text-sm">{b.selectedCompetitor.metaItems.map((m) => <li key={m.id}>{m.title || m.text.slice(0, 120)} <span className="text-xs text-muted">с {m.firstSeen} по {m.lastSeen}, {m.source === "api" ? "автоматически" : "вручную"}</span>{m.url && <> · <a className="underline" href={m.url} target="_blank" rel="noopener noreferrer">ссылка</a></>}</li>)}</ul></div>}
              {canRun && <><AddDomainForm business={b.business} id={c.id} />{c.kind !== "person" && <ObservationForm business={b.business} competitorId={c.id} />}</>}
            </div>
          )}
        </article>
      ))}
      {canRun && <AddCompetitorForm business={b.business} />}
      {b.unknownAdvertisers.length > 0 && <div className="card p-3"><h3 className="text-sm font-semibold">Рекламируются, но не в списке</h3><p className="text-sm text-ink-2">{b.unknownAdvertisers.map((u) => `${u.domain} (${u.share}%)`).join(", ")}</p></div>}
      <div className="card space-y-2 p-3"><h3 className="text-sm font-semibold">Auction Insights</h3>
        {canRun && <AuctionUpload business={b.business} />}
        {b.auction ? <AuctionTable a={b.auction} /> : <p className="text-sm text-ink-2">Отчёт ещё не загружен. Раз в неделю мы напомним задачей.</p>}
      </div>
    </div>
  );
}

function AuctionTable({ a }: { a: NonNullable<BusinessView["auction"]> }) {
  const n = (v: number | null, below: boolean) => (below ? "< 10 %" : v === null ? "—" : `${v}%`);
  return (
    <div className="overflow-x-auto">
      <p className="text-xs text-muted">Период {a.period}, уровень: {a.level}{a.objectName ? `, ${a.objectName}` : ""}</p>
      {a.warnings.map((w) => <p key={w} className="text-xs text-warn-text">{w}</p>)}
      <table className="w-full text-sm"><caption className="sr-only">Статистика аукционов</caption>
        <thead><tr><th scope="col" className="text-left">Домен</th><th scope="col">Доля показов</th><th scope="col">Пересечение</th><th scope="col">Выше нас</th><th scope="col">Верх страницы</th><th scope="col">Обходим</th></tr></thead>
        <tbody>{a.rows.map((r) => <tr key={r.domain}><th scope="row" className="text-left font-normal">{r.isUs ? "Мы" : r.competitor ?? r.domain}</th><td>{n(r.impressionShare, r.belowThreshold)}</td><td>{n(r.overlapRate, false)}</td><td>{n(r.positionAboveRate, false)}</td><td>{n(r.topOfPageRate, false)}</td><td>{n(r.outrankingShare, false)}</td></tr>)}</tbody>
      </table>
    </div>
  );
}

function Keys({ b, canRun }: { b: BusinessView; canRun: boolean }) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">{canRun && <WatchHotButton business={b.business} />}{canRun && <RefreshButton business={b.business} />}<span className="text-xs text-muted">Под наблюдением: {b.watchedKeys} из {b.totalKeys}; снимков за 30 дней: {b.snapshots30}</span></div>
      {b.map.rows.length > 0 && (
        <div className="overflow-x-auto"><table className="w-full text-sm"><caption className="text-left text-sm font-semibold">Кто рекламируется по нашим темам (доля снимков за 7 дней)</caption>
          <thead><tr><th scope="col" className="text-left">Рекламодатель</th>{b.map.clusters.map((c) => <th scope="col" key={c}>{c}</th>)}</tr></thead>
          <tbody>{b.map.rows.map((r) => <tr key={r.domain}><th scope="row" className="text-left font-normal">{r.isUs ? "Мы" : r.competitor ?? r.domain}</th>{b.map.clusters.map((c) => { const x = r.cells[c]; return <td key={c}>{x ? <>{pct(x.share7)}{x.trend && <span className="text-xs text-muted"> {TREND[x.trend]}</span>}</> : "—"}</td>; })}</tr>)}</tbody></table></div>
      )}
      {b.gaps.length > 0 && <div className="card p-3"><h3 className="text-sm font-semibold">Где конкуренты есть, а нас нет</h3><ul className="space-y-1 text-sm">{b.gaps.map((g) => <li key={g.keywordId} className="flex flex-wrap items-center justify-between gap-2"><span>{g.text} <span className="text-xs text-muted">{g.advertisers.join(", ")} · {g.competitorShare}%</span></span>{canRun && <ProposeKeyButton business={b.business} keywordId={g.keywordId} />}</li>)}</ul></div>}
      {b.keyList.length === 0 ? <EmptyState type="first" title="Ключей пока нет" text="Ключевые слова берутся из раздела «Ключевые слова»: добавьте их там." /> : (
        <ul className="divide-y divide-line">{b.keyList.map((k) => <li key={k.id} className="flex flex-wrap items-center justify-between gap-2 py-1"><span className="text-sm">{k.text} <span className="text-xs text-muted">{k.lang.toUpperCase()}{k.cluster ? ` · ${k.cluster}` : ""}{k.advertisers !== null ? ` · рекламодателей: ${k.advertisers}` : ""}</span></span>{canRun ? <WatchToggle business={b.business} keywordId={k.id} on={k.watch} label={k.text} /> : <span className="text-xs text-muted">{k.watch ? "под наблюдением" : ""}</span>}</li>)}</ul>
      )}
      {b.snapshots.length > 0 && <details className="card p-3"><summary className="min-h-[44px] cursor-pointer text-sm font-semibold">Последние снимки выдачи</summary><ul className="space-y-2 text-sm">{b.snapshots.map((s) => <li key={s.id}><span className="text-xs text-muted">{s.day} · {s.slot} · {s.status}{s.costUsd !== null ? ` · $${s.costUsd}` : ""}</span><ol className="list-decimal pl-5">{s.items.map((i, n) => <li key={n}>{i.us ? "Мы: " : ""}{i.domain} <span className="text-xs text-muted">{i.block}, место {i.position}</span></li>)}</ol></li>)}</ul></details>}
      {canRun && <details className="card p-3"><summary className="min-h-[44px] cursor-pointer text-sm font-semibold">Настройки наблюдения</summary><SettingsForm business={b.business} s={b.settings} /></details>}
    </div>
  );
}

export function CompetitorsBody({ sc, view, c, k }: { sc: CompetitorsScreen; view: CompetitorsView; c: string | null; k: string | null }): ReactNode {
  void k;
  return (
    <div className="space-y-6">
      {!sc.serp.connected && <p className="rounded-lg border border-line p-3 text-sm">Поставщик выдачи не подключён{sc.serp.broken ? ": ключ перестал работать" : ""}. {sc.isOwner ? <Link className="underline" href="/marketing/connections">Подключить в «Подключениях»</Link> : "Попросите владельца подключить его."} Auction Insights и ручные наблюдения работают и без него.</p>}
      <nav aria-label="Разделы" className="flex gap-1">{TABS.map((t) => <Link key={t.v} href={`?v=${t.v}`} aria-current={t.v === view ? "page" : undefined} className={`min-h-[44px] rounded-lg px-3 py-2 text-sm ${t.v === view ? "bg-accent/10 font-semibold" : ""}`}>{t.label}</Link>)}</nav>
      {sc.businesses.map((b) => (
        <section key={b.business} aria-label={b.business === "polar" ? "Polar" : "HomeStory"} className="space-y-3">
          {sc.businesses.length > 1 && <h2 className="text-base font-semibold">{b.business === "polar" ? "Polar" : "HomeStory"}</h2>}
          <Sources b={b} sc={sc} />
          {view === "feed" && <Feed b={b} />}
          {view === "radar" && <RadarTab b={b} sc={sc} />}
          {view === "list" && <List b={b} sel={c} canRun={sc.canRun} />}
          {view === "keys" && <Keys b={b} canRun={sc.canRun} />}
        </section>
      ))}
    </div>
  );
}
