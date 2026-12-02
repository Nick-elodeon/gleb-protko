import Link from "next/link";
import { can } from "@/lib/auth/can";
import { Pill } from "@/components/ui";
import { DemandRefresh } from "@/components/seo/search";
import { searchPage, BIZ_LABEL, int, pct, pos } from "@/lib/search/page";
import { loadRivals } from "@/lib/search/rivals";
import { instagramRivals } from "@/lib/search/instagram-rivals";
import { demandLabel } from "@/lib/search/demand";

export const dynamic = "force-dynamic";

const IG_STATUS: Record<string, string> = { ok: "прочитан", not_found: "не найден или не бизнес-аккаунт", no_permission: "Meta не дала доступ", unavailable: "не ответил" };

export default async function Rivals({ searchParams }: { searchParams: Promise<{ biz?: string; ig?: string }> }) {
  const sp = await searchParams;
  const { s, business, owner, money } = await searchPage(sp.biz);
  const r = await loadRivals(business, { money });
  const ig = sp.ig === "1" ? await instagramRivals(business) : null;
  const competitorsScreen = s.features?.["ads.competitors"] === true && can(s, "competitors.read", { business });
  const nothing = !r.sources.gsc && !r.sources.serpSnapshots && !r.sources.auction && !r.sources.demandCached;
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {s.businesses.length > 1 && s.businesses.map((b) => <Link key={b} href={`/content/seo/rivals?biz=${b}`} aria-current={b === business ? "page" : undefined} className={b === business ? "btn btn-primary btn-sm" : "btn btn-sm"}>{BIZ_LABEL[b]}</Link>)}
        <span className="flex-1" />
        <DemandRefresh business={business} />
      </div>
      <section className="card mb-4 p-4 text-sm" aria-label="Откуда данные">
        <h3 className="mb-2 font-semibold">Откуда данные</h3>
        <ul className="grid gap-1">
          <li><Pill tone={r.sources.gsc ? "ok" : "neutral"}>{r.sources.gsc ? "есть" : "нет"}</Pill> Наши позиции: Search Console{r.sources.gscLastDay ? `, по ${r.sources.gscLastDay}` : ""}</li>
          <li><Pill tone={r.sources.demandCached ? "ok" : "neutral"}>{r.sources.demandCached ? "есть" : "нет"}</Pill> Спрос: Google Ads, цифры для {r.sources.demandCached} запросов</li>
          <li><Pill tone={r.sources.serpSnapshots ? "ok" : "neutral"}>{r.sources.serpSnapshots ? "есть" : "нет"}</Pill> Кто в топе: снимки выдачи за 30 дней ({r.sources.serpSnapshots}){r.sources.serpLastDay ? `, последний ${r.sources.serpLastDay}` : ""}</li>
          <li><Pill tone={r.sources.auction ? "ok" : "neutral"}>{r.sources.auction ? "есть" : "нет"}</Pill> Конкуренты в рекламе: статистика аукционов{r.sources.auction ? ` за ${r.sources.auction.periodFrom} — ${r.sources.auction.periodTo}` : ""}</li>
        </ul>
        {!r.sources.serpSnapshots && <p className="mt-2 text-muted">Кто стоит в топе по запросу, видно только из снимков выдачи платного сервиса.{competitorsScreen ? " " : ""}{competitorsScreen && <Link className="underline" href={`/marketing/competitors?biz=${business}`}>Настроить в «Конкурентах»</Link>}</p>}
        {!r.sources.gsc && <p className="text-muted">Без Search Console наша позиция неизвестна.{owner ? " " : ""}{owner && <Link className="underline" href={`/content/seo/setup?biz=${business}`}>Подключить</Link>}</p>}
        <p className="mt-2 text-xs text-muted">Только законные источники: свои данные Google и сервис по договору.</p><p className="text-xs text-muted">Выдачу Google сами не скачиваем.</p>
      </section>
      {nothing ? <div className="card p-6 text-sm text-muted">Пока нет ни одного источника. Начните с подключения Google.</div> : <>
        {r.visibility && <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
          <div className="card p-3"><div className="text-xs text-muted">Спрос, где мы в топ-3</div><div className="num text-xl font-bold">{pct(r.visibility.top3)}</div></div>
          <div className="card p-3"><div className="text-xs text-muted">Спрос, где мы в топ-10</div><div className="num text-xl font-bold">{pct(r.visibility.top10)}</div></div>
          <div className="card p-3"><div className="text-xs text-muted">Известный спрос в месяц</div><div className="num text-xl font-bold">{int(r.visibility.known)}</div></div>
        </div>}
        <section className="mb-6" aria-label="Кто конкурирует">
          <h3 className="mb-2 font-semibold">Кто конкурирует по нашим запросам</h3>
          {r.domains.length === 0 ? <div className="card p-4 text-sm text-muted">Нужны снимки выдачи или статистика аукционов, чтобы увидеть конкурентов.</div> : (
            <div className="card overflow-x-auto"><table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-muted"><th className="p-2">Сайт</th><th className="p-2 text-right">В топ-10</th><th className="p-2 text-right">В топ-3</th><th className="p-2 text-right">Средняя позиция</th><th className="p-2 text-right">Доля спроса</th><th className="p-2 text-right">В рекламе</th><th className="p-2 text-right">Доля показов в аукционе</th><th className="p-2 text-right">Выше нас</th></tr></thead>
              <tbody className="divide-y divide-line">{r.domains.map((d) => (
                <tr key={d.domain}><td className="p-2">{d.domain}{d.competitor && <span className="ml-2 text-xs text-muted">{d.competitor}</span>}</td>
                  <td className="num p-2 text-right">{d.organicTop10 || "—"}</td><td className="num p-2 text-right">{d.organicTop3 || "—"}</td><td className="num p-2 text-right">{pos(d.avgPosition)}</td>
                  <td className="num p-2 text-right">{pct(d.demandShare)}</td><td className="num p-2 text-right">{d.adsQueries || "—"}</td>
                  <td className="num p-2 text-right">{d.auction ? (d.auction.belowThreshold ? "< 10 %" : pct(d.auction.impressionShare)) : "—"}</td>
                  <td className="num p-2 text-right">{d.auction ? pct(d.auction.outrankingShare) : "—"}</td></tr>))}</tbody>
            </table></div>
          )}
        </section>
        <section className="mb-6" aria-label="Запросы и топ">
          <h3 className="mb-2 font-semibold">Запросы и кто в топе</h3>
          {r.queries.length === 0 ? <div className="card p-4 text-sm text-muted">Ядра запросов пока нет.</div> : (
            <div className="card overflow-x-auto"><table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-muted"><th className="p-2">Запрос</th><th className="p-2 text-right">В месяц</th><th className="p-2 text-right">Наша позиция</th><th className="p-2">Топ выдачи</th><th className="p-2">Реклама</th></tr></thead>
              <tbody className="divide-y divide-line">{r.queries.slice(0, 120).map((q) => (
                <tr key={`${q.lang}:${q.keyword}`}><td className="p-2">{q.keyword}<span className="ml-1 text-xs text-muted">{q.lang.toUpperCase()}</span></td>
                  <td className="num p-2 text-right">{q.demand ? demandLabel(q.demand) : q.demandNoData ? "нет данных" : "—"}</td>
                  <td className="num p-2 text-right">{q.our ? pos(q.our.position) : "—"}</td>
                  <td className="p-2 text-xs">{q.organic.length ? q.organic.slice(0, 5).map((o) => <span key={o.domain} className={o.us ? "mr-2 font-semibold text-ok-text" : "mr-2"}>{o.position}. {o.domain}</span>) : <span className="text-muted">нет снимка</span>}</td>
                  <td className="p-2 text-xs">{q.advertisers.length ? q.advertisers.slice(0, 4).join(", ") : q.serpDay ? "нет" : "—"}</td></tr>))}</tbody>
            </table></div>
          )}
        </section>
      </>}
      <section className="mb-6" aria-label="Конкуренты в Instagram">
        <h3 className="mb-2 font-semibold">Конкуренты в Instagram</h3>
        {!ig ? <Link className="btn btn-sm" href={`/content/seo/rivals?biz=${business}&ig=1`}>Показать их лучшие посты</Link>
          : !ig.connected ? <p className="card p-4 text-sm text-muted">{ig.reason}</p>
          : !ig.handles.length ? <p className="card p-4 text-sm text-muted">Аккаунты конкурентов не указаны: добавьте их в «Конкуренты» или в бренд-кит.</p>
          : <div className="card p-4 text-sm">
            <p className="mb-2 text-muted">{ig.handles.map((h) => `@${h}: ${IG_STATUS[ig.statuses[h] ?? "unavailable"]}`).join(" · ")}</p>
            {ig.posts.length === 0 ? <p className="text-muted">За 30 дней нет постов заметно лучше их обычных.</p> : <ul className="grid gap-2 sm:grid-cols-2">{ig.posts.map((p) => (
              <li key={p.permalink} className="rounded border border-line p-2"><a className="font-medium underline" href={p.permalink} target="_blank" rel="noopener noreferrer nofollow">@{p.handle}</a> <span className="text-xs text-muted">×{p.lift} к их обычному · {p.at.slice(0, 10)}</span><p className="mt-1 text-ink-2">{p.caption || "без подписи"}</p></li>))}</ul>}
          </div>}
      </section>
    </div>
  );
}
