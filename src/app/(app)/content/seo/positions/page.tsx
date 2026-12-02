import Link from "next/link";
import { Pill } from "@/components/ui";
import { SyncButton } from "@/components/seo/search";
import { searchPage, BIZ_LABEL, int, pct, pos } from "@/lib/search/page";
import { siteOf } from "@/lib/search/setup";
import { saConfigured } from "@/lib/search/google-sa";
import { GSC_ERROR_TEXT, type GscErrorCode } from "@/lib/search/gsc-client";
import { brandTerms, periodsFor, readOpportunities, readOverview, readPageTable, readQueryTable, PAGE_SIZE as PAGE, type Bucket, type BrandedFilter, type QuerySort } from "@/lib/search/gsc-read";

export const dynamic = "force-dynamic";

type SP = { biz?: string; days?: string; t?: string; q?: string; b?: string; br?: string; sort?: string; dir?: string; o?: string };
const DAYS = [7, 28, 90] as const;
const BUCKETS: [Bucket, string][] = [["all", "Все"], ["top3", "Топ-3"], ["top10", "4–10"], ["p11-20", "11–20"], ["21+", "21 и ниже"]];
const OPP: Record<string, string> = { striking: "Почти в топе", low_ctr: "Показывается, но не кликают", decay: "Страница теряет клики" };
const OPP_HINT: Record<string, string> = {
  striking: "Подтянуть страницу: заголовок и текст под этот запрос, ссылки с других страниц.",
  low_ctr: "Переписать заголовок и описание страницы, чтобы на неё хотелось нажать.",
  decay: "Проверить, что изменилось: текст, адрес, скорость, конкуренты.",
};

export default async function Positions({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const { s, business, owner } = await searchPage(sp.biz);
  const site = await siteOf(business);
  const days = DAYS.find((d) => String(d) === sp.days) ?? 28;
  const base = (o: Partial<SP>) => { const u = new URLSearchParams(Object.entries({ biz: business, days: String(days), t: sp.t, q: sp.q, b: sp.b, br: sp.br, sort: sp.sort, dir: sp.dir, ...o }).filter(([, v]) => v) as [string, string][]); return `/content/seo/positions?${u}`; };
  const head = (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      {s.businesses.length > 1 && s.businesses.map((b) => <Link key={b} href={`/content/seo/positions?biz=${b}`} aria-current={b === business ? "page" : undefined} className={b === business ? "btn btn-primary btn-sm" : "btn btn-sm"}>{BIZ_LABEL[b]}</Link>)}
      <span className="flex-1" />
      {site && <SyncButton business={business} />}
    </div>
  );
  const saOk = await saConfigured();
  if (!saOk || !site) return (
    <div>{head}
      <div className="card p-6 text-sm">
        <h2 className="mb-2 text-lg font-semibold">Позиции в Google пока не подключены</h2>
        <p className="text-ink-2">{!saOk ? "Нужен сервисный аккаунт Google: загрузите ключ в «Подключение Google»." : `К бренду ${BIZ_LABEL[business]} не подключён сайт в Search Console.`}</p>
        <p className="mt-1 text-ink-2">Мы ничего не придумываем: без Search Console позиций здесь нет.</p>
        {owner ? <Link href={`/content/seo/setup?biz=${business}`} className="btn btn-primary mt-3 inline-block">Подключить Google</Link> : <p className="mt-2 text-muted">Попросите владельца подключить Google.</p>}
      </div>
    </div>
  );
  const err = site.status === "error" && site.errorCode ? GSC_ERROR_TEXT[site.errorCode as GscErrorCode] ?? site.errorCode : null;
  const periods = await periodsFor(site, days);
  if (!periods) return (
    <div>{head}
      {err && <p role="alert" className="card mb-4 p-4 text-sm text-bad-text">{err}</p>}
      <div className="card p-6 text-sm"><h2 className="mb-1 font-semibold">{site.property}</h2><p className="text-ink-2">{site.lastSyncAt ? "Search Console пока не прислал ни одного дня с показами." : "Данные загружаются: первый раз до часа, история за 16 месяцев догружается частями."}</p></div>
    </div>
  );
  const terms = brandTerms(business);
  const tab = sp.t === "pages" ? "pages" : "queries";
  const bucket = (BUCKETS.find(([k]) => k === sp.b)?.[0] ?? "all") as Bucket;
  const branded = (["all", "branded", "non"].includes(sp.br ?? "") ? sp.br : "all") as BrandedFilter;
  const sort = (["clicks", "impressions", "position", "ctr", "query"].includes(sp.sort ?? "") ? sp.sort : "clicks") as QuerySort;
  const dir = sp.dir === "asc" ? "asc" : "desc";
  const offset = Math.max(0, Math.min(10_000, Number(sp.o) || 0));
  const params = { sort, dir: dir as "asc" | "desc", search: (sp.q ?? "").slice(0, 100), bucket, branded, offset, days };
  const [ov, opps, table] = await Promise.all([readOverview(site, periods), readOpportunities(site, periods, terms), tab === "pages" ? readPageTable(site, periods, params) : readQueryTable(site, periods, terms, params)]);
  const delta = (a: number, b: number, lowerBetter = false) => { if (!b) return null; const d = a - b; if (Math.abs(d) < 1e-9) return null; const good = lowerBetter ? d < 0 : d > 0; return <span className={good ? "text-ok-text" : "text-bad-text"}>{d > 0 ? "+" : ""}{lowerBetter ? d.toFixed(1) : int(d)}</span>; };
  const sortLink = (k: QuerySort, label: string) => <Link href={base({ sort: k, dir: sort === k && dir === "desc" ? "asc" : "desc", o: undefined })} className="hover:text-ink">{label}{sort === k ? (dir === "desc" ? " ↓" : " ↑") : ""}</Link>;
  return (
    <div>
      {head}
      {err && <p role="alert" className="card mb-4 p-4 text-sm text-bad-text">{err}</p>}
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        <span className="font-semibold">{site.property}</span>
        <span className="text-muted">{periods.current.from} — {periods.current.to}</span>
        {DAYS.map((d) => <Link key={d} href={base({ days: String(d), o: undefined })} className={d === days ? "btn btn-primary btn-sm" : "btn btn-sm"}>{d} дн.</Link>)}
        {!site.backfillDone && <Pill tone="info">История догружается</Pill>}
      </div>
      <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="card p-3"><div className="text-xs text-muted">Клики</div><div className="num text-xl font-bold">{int(ov.now.clicks)}</div><div className="text-xs">{delta(ov.now.clicks, ov.before.clicks)}</div></div>
        <div className="card p-3"><div className="text-xs text-muted">Показы</div><div className="num text-xl font-bold">{int(ov.now.impressions)}</div><div className="text-xs">{delta(ov.now.impressions, ov.before.impressions)}</div></div>
        <div className="card p-3"><div className="text-xs text-muted">Кликабельность</div><div className="num text-xl font-bold">{pct(ov.now.ctr, 1)}</div></div>
        <div className="card p-3"><div className="text-xs text-muted">Средняя позиция</div><div className="num text-xl font-bold">{pos(ov.now.position)}</div><div className="text-xs">{delta(ov.now.position, ov.before.position, true)}</div></div>
      </div>
      {ov.hidden && ov.hidden.impressions > 0.2 && <p className="mb-3 text-xs text-muted">Google скрывает редкие запросы: в таблице нет {pct(ov.hidden.impressions)} показов.</p>}
      <div className="mb-4 flex flex-wrap gap-2 text-sm">{BUCKETS.map(([k, l]) => <Link key={k} href={base({ b: k === "all" ? undefined : k, t: undefined, o: undefined })} className={k === bucket ? "btn btn-primary btn-sm" : "btn btn-sm"}>{l}{k !== "all" ? ` · ${ov.buckets[k as Exclude<Bucket, "all">]}` : ""}</Link>)}</div>

      {opps.length > 0 && <section className="mb-6" aria-label="Что можно улучшить">
        <h3 className="mb-2 font-semibold">Что можно улучшить</h3>
        <ul className="grid gap-2 sm:grid-cols-2">{opps.map((o) => (
          <li key={o.key} className="card p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2"><Pill tone={o.type === "decay" ? "warn" : "info"}>{OPP[o.type]}</Pill><span className="min-w-0 break-all font-medium">{o.query ?? o.page}</span></div>
            <p className="mt-1 text-ink-2">{o.type === "decay" ? `Клики: ${o.before} → ${o.clicks} за ${days} дн.` : `Позиция ${pos(o.position)}, показов ${int(o.impressions)}, кликов ${int(o.clicks)}.`}</p>
            <p className="text-ink-2">{OPP_HINT[o.type]}</p>
            <p className="text-xs text-muted">Примерно +{o.gainLow}–{o.gainHigh} кликов в месяц, не обещание.</p>
          </li>))}</ul>
      </section>}

      <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
        <Link href={base({ t: undefined, o: undefined })} className={tab === "queries" ? "btn btn-primary btn-sm" : "btn btn-sm"}>Запросы</Link>
        <Link href={base({ t: "pages", o: undefined })} className={tab === "pages" ? "btn btn-primary btn-sm" : "btn btn-sm"}>Страницы</Link>
        {tab === "queries" && (["all", "non", "branded"] as const).map((k) => <Link key={k} href={base({ br: k === "all" ? undefined : k, o: undefined })} className={branded === k ? "btn btn-primary btn-sm" : "btn btn-sm"}>{k === "all" ? "Все запросы" : k === "non" ? "Без названия бренда" : "С названием бренда"}</Link>)}
        <form className="ml-auto flex gap-2" action="/content/seo/positions">
          {Object.entries({ biz: business, days: String(days), t: sp.t, b: sp.b, br: sp.br }).filter(([, v]) => v).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
          <input className="input" name="q" defaultValue={sp.q ?? ""} placeholder="Поиск" aria-label="Поиск по таблице" />
        </form>
      </div>
      {table.rows.length === 0 ? <div className="card p-6 text-sm text-muted">Под эти условия ничего нет.</div> : (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-muted">
              <th className="p-2">{sortLink("query", tab === "pages" ? "Страница" : "Запрос")}</th>
              <th className="p-2 text-right">{sortLink("clicks", "Клики")}</th><th className="p-2 text-right">{sortLink("impressions", "Показы")}</th>
              <th className="p-2 text-right">{sortLink("ctr", "Кликабельность")}</th><th className="p-2 text-right">{sortLink("position", "Позиция")}</th>
              <th className="p-2 text-right">{tab === "pages" ? "Клики раньше" : "Изменение"}</th>
            </tr></thead>
            <tbody className="divide-y divide-line">{tab === "pages"
              ? (table.rows as Awaited<ReturnType<typeof readPageTable>>["rows"]).map((r) => <tr key={r.page}><td className="max-w-md break-all p-2">{r.page}</td><td className="num p-2 text-right">{int(r.clicks)}</td><td className="num p-2 text-right">{int(r.impressions)}</td><td className="num p-2 text-right">{pct(r.ctr, 1)}</td><td className="num p-2 text-right">{pos(r.position)}</td><td className="num p-2 text-right">{int(r.clicksBefore)}</td></tr>)
              : (table.rows as Awaited<ReturnType<typeof readQueryTable>>["rows"]).map((r) => <tr key={r.query}><td className="p-2">{r.query}{r.branded && <span className="ml-2 text-xs text-muted">бренд</span>}</td><td className="num p-2 text-right">{int(r.clicks)}</td><td className="num p-2 text-right">{int(r.impressions)}</td><td className="num p-2 text-right">{pct(r.ctr, 1)}</td><td className="num p-2 text-right">{pos(r.position)}</td><td className="num p-2 text-right">{r.change == null ? "новый" : <span className={r.change > 0 ? "text-ok-text" : r.change < 0 ? "text-bad-text" : ""}>{r.change > 0 ? "▲" : r.change < 0 ? "▼" : ""}{Math.abs(r.change).toFixed(1)}</span>}</td></tr>)}
            </tbody>
          </table>
        </div>
      )}
      {table.total > PAGE && <div className="mt-3 flex gap-2 text-sm">
        {offset > 0 && <Link className="btn btn-sm" href={base({ o: String(Math.max(0, offset - PAGE)) })}>← Назад</Link>}
        <span className="text-muted">{offset + 1}–{Math.min(offset + PAGE, table.total)} из {table.total}</span>
        {offset + PAGE < table.total && <Link className="btn btn-sm" href={base({ o: String(offset + PAGE) })}>Дальше →</Link>}
      </div>}
      <p className="mt-4 text-xs text-muted">Источник: Google Search Console, только чтение. Позиция — средняя по показам.</p>
    </div>
  );
}
