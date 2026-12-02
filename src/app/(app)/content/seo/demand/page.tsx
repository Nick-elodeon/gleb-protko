import Link from "next/link";
import { can } from "@/lib/auth/can";
import { DemandRefresh, IdeasForm, COMP } from "@/components/seo/search";
import { searchPage, BIZ_LABEL, eur, int, pos } from "@/lib/search/page";
import { keyQueries } from "@/lib/search/rivals";
import { googleAccess, readCached, usageToday, volumeKey, demandLabel } from "@/lib/search/demand";
import { positionsFor } from "@/lib/search/gsc-read";
import { bingConfigured } from "@/lib/search/bing";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";

const ACCESS: Record<string, string> = { panel: "через кабинет Google Ads в панели", service_account: "через сервисный аккаунт", none: "не подключено" };
const LANG: Record<string, string> = { lv: "LV", ru: "RU", en: "EN" };

export default async function Demand({ searchParams }: { searchParams: Promise<{ biz?: string; lang?: string }> }) {
  const sp = await searchParams;
  const { s, business, owner, money } = await searchPage(sp.biz);
  const keys = (await keyQueries(business)).filter((k) => !sp.lang || k.lang === sp.lang);
  const [cached, ours, access, used] = await Promise.all([readCached(keys.map((k) => ({ keyword: k.keyword, lang: k.lang }))), positionsFor(business, keys.map((k) => k.keyword)), googleAccess(), usageToday("google")]);
  const rows = keys.map((k) => ({ ...k, v: cached.volumes.get(volumeKey(k.keyword, k.lang)) ?? null, our: ours.get(k.keyword) ?? null }))
    .sort((a, b) => (b.v?.google?.avgMonthly ?? -1) - (a.v?.google?.avgMonthly ?? -1) || a.keyword.localeCompare(b.keyword));
  const known = rows.filter((r) => r.v?.google || r.v?.googleNoData).length;
  const bing = bingConfigured();
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {s.businesses.length > 1 && s.businesses.map((b) => <Link key={b} href={`/content/seo/demand?biz=${b}`} aria-current={b === business ? "page" : undefined} className={b === business ? "btn btn-primary btn-sm" : "btn btn-sm"}>{BIZ_LABEL[b]}</Link>)}
        {["", "lv", "ru", "en"].map((l) => <Link key={l || "all"} href={`/content/seo/demand?biz=${business}${l ? `&lang=${l}` : ""}`} className={(sp.lang ?? "") === l ? "btn btn-primary btn-sm" : "btn btn-sm"}>{l ? LANG[l] : "Все языки"}</Link>)}
        <span className="flex-1" />
        {access !== "none" && <DemandRefresh business={business} />}
      </div>
      <div className="card mb-4 p-4 text-sm">
        <p>Спрос по данным Google Ads: {ACCESS[access]}. Сегодня запросов: {used} из {env().KEYWORD_GOOGLE_DAILY_OPS}.</p>
        <p className="text-muted">Цифры хранятся 30 дней. Малый спрос Google даёт диапазоном «0–10».</p>
        {bing && <p className="text-muted">Bing: показы за 90 дней, отдельно от Google.</p>}
        {access === "none" && <p className="mt-1 text-warn-text">Пока нечем считать спрос.{owner ? " " : " Попросите владельца подключить Google."}{owner && <Link className="underline" href={`/content/seo/setup?biz=${business}`}>Подключить Google</Link>}</p>}
      </div>
      {access !== "none" && <IdeasForm business={business} canAdd={can(s, "kw.write", { business })} money={money} />}
      <h3 className="mb-2 font-semibold">Ключевые запросы {BIZ_LABEL[business]} · цифры есть для {known} из {rows.length}</h3>
      {rows.length === 0 ? <div className="card p-6 text-sm text-muted"><p>Ядра запросов пока нет.</p><p>Загрузите его в «Реклама → Google → Ключевые слова».</p><p>Или подключите Search Console.</p></div> : (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-muted"><th className="p-2">Запрос</th><th className="p-2">Язык</th><th className="p-2">Группа</th><th className="p-2 text-right">В месяц</th><th className="p-2">Сезон (12 мес.)</th><th className="p-2">Конкуренция в рекламе</th>{money && <th className="p-2 text-right">Ставка за клик</th>}{bing && <th className="p-2 text-right">Bing</th>}<th className="p-2 text-right">Наша позиция</th></tr></thead>
            <tbody className="divide-y divide-line">{rows.map((r) => {
              const g = r.v?.google ?? null, series = g?.series ?? [], max = Math.max(1, ...series.map((x) => x.s));
              return (
                <tr key={`${r.lang}:${r.keyword}`}>
                  <td className="p-2">{r.keyword}{r.from === "gsc" && <span className="ml-2 text-xs text-muted">из Search Console</span>}</td>
                  <td className="p-2">{LANG[r.lang]}</td>
                  <td className="p-2 text-muted">{r.cluster}</td>
                  <td className="num p-2 text-right">{r.v ? (r.v.googleNoData ? "нет данных" : demandLabel(g)) : "—"}</td>
                  <td className="p-2">{series.length ? <span className="flex h-5 items-end gap-px" aria-label={`По месяцам: ${series.map((x) => x.s).join(", ")}`}>{series.map((x) => <span key={`${x.y}-${x.m}`} className="w-1.5 bg-primary" style={{ height: `${Math.max(8, (x.s / max) * 100)}%` }} />)}</span> : "—"}</td>
                  <td className="p-2">{COMP[g?.competition ?? ""] ?? "—"}</td>
                  {money && <td className="num p-2 text-right">{g?.lowBidMicros != null && g?.highBidMicros != null ? `${eur(g.lowBidMicros)}–${eur(g.highBidMicros)}` : "—"}</td>}
                  {bing && <td className="num p-2 text-right">{int(r.v?.bing?.impressions)}</td>}
                  <td className="num p-2 text-right">{r.our ? pos(r.our.position) : "—"}</td>
                </tr>);
            })}</tbody>
          </table>
        </div>
      )}
      <p className="mt-4 text-xs text-muted">«—» в спросе: ещё не спрашивали Google. «нет данных»: Google ответил без цифр.</p>
    </div>
  );
}
