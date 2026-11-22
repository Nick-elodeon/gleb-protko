import { Suspense } from "react";
import Link from "next/link";
import { and, gte, lt, sql, desc } from "drizzle-orm";
import clsx from "clsx";
import { db, schema } from "@/lib/db";
import { periodMetrics, delta, dailySeries } from "@/lib/metrics";
import { env, integrationStatus } from "@/lib/env";
import { altegioConfigured } from "@/lib/altegio/creds";
import { formatInTimeZone } from "date-fns-tz";
import { Kpi, Bars, Empty, PageHeader } from "@/components/ui";
import { NotConnected } from "@/components/ui/not-connected";
import { getScope, scopeBiz } from "@/lib/scope";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { adsCampaigns, dayAdd } from "@/lib/ads/repo";
import { slotLoad } from "@/lib/crm/bookings";
import { dayRange } from "@/lib/crm/bookings";
import { ymd } from "@/lib/time";
import { fmtMoney } from "@/lib/money";
import { received, altegioUnpaidEstimate } from "@/lib/numbers/revenue";
import { dayShift, daysBetween, rangeLabel } from "@/lib/numbers/period";
import { SyncButtons } from "./sync-buttons";
import { loadConnectionFacts, isLinked } from "@/lib/integrations/status";
import { MetricsTable } from "@/components/metrics/metrics-table";

export const dynamic = "force-dynamic";

const PILLAR: Record<string, string> = { experience: "Опыт и атмосфера", education: "Обучение", community: "Люди и комьюнити", offer: "Офферы", results: "Отзывы", home_tubs: "Домашние купели", other: "Без рубрики" };

export default async function Analytics({ searchParams }: { searchParams: Promise<{ d?: string }> }) {
  const sp = await searchParams;
  const days = [7, 30, 90].includes(Number(sp.d)) ? Number(sp.d) : 30;
  const now = new Date(Date.now() + 86_400_000);
  const from = new Date(now.getTime() - days * 86_400_000);
  const prevFrom = new Date(from.getTime() - days * 86_400_000);
  const scope = await getScope();
  const biz = scopeBiz(scope);
  const polar = biz.includes("polar");
  const session0 = await getSession();
  const [cur, prev, series] = await Promise.all([periodMetrics(from, now), periodMetrics(prevFrom, from), dailySeries(from, now)]);
  const st = integrationStatus();
  // Подключена ли реклама Meta: тот же источник, что в «Настройках» и «Подключениях»; плюс если данные за период уже есть, их показываем.
  const adsOn = cur.adSpend > 0 || prev.adSpend > 0 || (session0 ? isLinked((await loadConnectionFacts(session0)).meta) : st.metaAds);
  // Small base: a jump from 3 to 12 is not "+300%". Hide the delta until the previous period has at least 10 units.
  const dl = (a: number, b: number) => (b >= 10 ? delta(a, b) : null);
  // «Получено»: одна функция с «Сегодня» и «Деньгами» (`lib/numbers`): платёжный журнал, без визитов Altegio без оплаты; те же дни, что у остальных чисел страницы.
  const todayDay = ymd(new Date());
  const winFrom = ymd(from), prevWinFrom = ymd(prevFrom), prevWinTo = dayShift(winFrom, -1);
  const session = session0;
  const canMoney = !!session && can(session, "finance.read");
  const mkRange = (f: string, t: string) => ({ from: f, to: t, days: daysBetween(f, t), label: rangeLabel(f, t), preset: "30d" as const, through: "today" as const });
  const [rev, revPrev, unpaid] = canMoney ? await Promise.all([
    received(["polar"], mkRange(winFrom, todayDay)), received(["polar"], mkRange(prevWinFrom, prevWinTo)), altegioUnpaidEstimate(["polar"], mkRange(winFrom, todayDay)),
  ]) : [null, null, null];
  const periodText = rangeLabel(winFrom, todayDay);
  const load = await slotLoad(dayRange(ymd(new Date())).from, 7);
  // Кампании: единая точка чтения рекламы (`ads/repo`), права до запроса (расходы — `ads.read`), бизнесы только из сессии.
  const campaigns = !adsOn || !session || !can(session, "ads.read") ? [] : (await adsCampaigns({ biz: biz.filter((b) => session.businesses.includes(b)), unassigned: false },
    formatInTimeZone(from, env().TZ_BUSINESS, "yyyy-MM-dd"), dayAdd(formatInTimeZone(now, env().TZ_BUSINESS, "yyyy-MM-dd"), -1), 10))
    .map((c) => ({ name: c.name, spend: c.spendCents / 100, leads: c.leads, clicks: c.clicks, impressions: c.impressions }));
  const services = await db().select({ s: schema.bookings.serviceTitle, n: sql<number>`count(*)::int`, first: sql<number>`count(*) filter (where ${schema.bookings.isFirstVisit})::int` })
    .from(schema.bookings).where(and(gte(schema.bookings.startsAt, from), lt(schema.bookings.startsAt, now), sql`${schema.bookings.status} <> 'cancelled'`))
    .groupBy(schema.bookings.serviceTitle).orderBy(desc(sql`count(*)`)).limit(8);
  const step = Math.max(1, Math.ceil(series.length / 15));
  const bars = series.filter((_, i) => i % step === 0 || i === series.length - 1).map((s) => ({ label: s.day.slice(8, 10), value: s.bookings }));

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <PageHeader title="Аналитика" sub="Записи, реклама и Instagram в одном месте. Сравнение с предыдущим периодом показываем, когда данных достаточно."
        actions={<div className="flex gap-1.5">{[7, 30, 90].map((d) => <Link key={d} href={`/analytics?d=${d}`} aria-current={d === days ? "page" : undefined} className={clsx("chip min-h-[36px] border px-3 py-1.5", d === days ? "border-primary bg-primary text-white" : "border-line bg-white")}>{d} дней</Link>)}</div>} />

      {polar ? (
      <section className="space-y-3">
        <h2 className="h2">Записи Polar</h2>
        {!(await altegioConfigured()) && <p className="text-xs text-muted">Altegio не подключён: считаем записи, что уже есть в системе.</p>}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Kpi label="Записи" value={cur.bookings} delta={dl(cur.bookings, prev.bookings)} />
          <Kpi label="Первые визиты" value={cur.firstVisits} delta={dl(cur.firstVisits, prev.firstVisits)} />
          <Kpi label="Получено (платежи Polar)" value={rev ? Math.round((rev.value ?? 0) / 100).toLocaleString("ru-RU") : null} unit={rev ? "€" : undefined} delta={rev && revPrev ? dl(rev.value ?? 0, revPrev.value ?? 0) : null} hint={rev ? `${periodText} · платежи в журнале${(unpaid?.value ?? 0) > 0 ? `; визиты без оплаты: ${Math.round((unpaid!.value ?? 0) / 100)} € (оценка, не входит)` : ""}` : "нужен доступ к деньгам"} />
          <Kpi label="Неявки" value={cur.noShows} hint={cur.bookings ? `${Math.round((cur.noShows / cur.bookings) * 100)}% от записей` : undefined} />
        </div>
        <div className="card flex flex-wrap items-baseline gap-x-4 gap-y-1 p-4"><span className="text-xs font-bold text-muted">Загрузка на 7 дней вперёд</span><span className="num text-2xl font-bold">{load.pct}%</span><span className="num text-sm text-muted">{load.booked} из {load.capacity} ч по расписанию</span></div>
        <div className="grid gap-3 lg:grid-cols-[2fr_1fr]">
          <div className="card p-4"><div className="mb-2 text-xs font-bold text-muted">Записи по дням</div><Bars data={bars} /></div>
          <div className="card p-4">
            <div className="mb-2 text-xs font-bold text-muted">По услугам</div>
            {services.length === 0 ? <p className="text-sm text-muted">Нет данных</p> : (
              <table className="w-full text-sm"><tbody>
                {services.map((s) => <tr key={s.s} className="border-t border-line first:border-0"><td className="py-1.5 pr-2">{s.s || "—"}</td><td className="num text-right font-bold">{s.n}</td><td className="num w-16 text-right text-xs text-muted">{s.first} нов.</td></tr>)}
              </tbody></table>
            )}
          </div>
        </div>
      </section>

      ) : <section className="space-y-3"><h2 className="h2">Записи Polar</h2><p className="card p-4 text-sm text-muted">Записи есть только у Polar. Выберите «Polar» или «Все».</p></section>}

      <section className="space-y-3">
        <h2 className="h2">Реклама</h2>
        <p className="text-small text-muted">Период: {periodText}. Те же суммы, что в разделе «Реклама»: там можно выбрать другой период. Заявки ниже — из CRM; «Обращения» в таблице считает сам рекламный кабинет, это не клиенты.</p>
        {!adsOn ? <NotConnected what="Рекламный кабинет Meta" manualAction="цифры здесь не показываем, чтобы не вводить в заблуждение. Заявки с рекламы заводите вручную в сделки с источником «Реклама»." /> : (
          <>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Kpi label="Потрачено на рекламу" value={Math.round(cur.adSpend)} unit="€" delta={dl(cur.adSpend, prev.adSpend)} hint={`${periodText} · кабинеты Meta и Google, без НДС`} />
              <Kpi label="Заявки с рекламы" value={cur.adLeads} delta={dl(cur.adLeads, prev.adLeads)} hint="сделки в CRM с меткой рекламы, не счёт кабинета" />
              <Kpi label="Цена заявки" value={cur.cpl} unit={cur.cpl === null ? undefined : "€"} hint={cur.cpl === null ? "покажем от 5 заявок" : "ниже — лучше"} />
              <Kpi label="€ за первый визит" value={cur.costPerFirstVisit} unit="€" hint="расход / первые визиты" />
            </div>
            {campaigns.length === 0 && <Empty title="Данных за период нет" text="Кабинет подключён, но за выбранный период расходов не найдено." />}
          </>
        )}
        {adsOn && campaigns.length > 0 && (
          <div className="card overflow-x-auto">
            <table className="w-full min-w-[560px] text-sm">
              <thead><tr className="text-left text-xs text-muted"><th className="p-3">Кампания</th><th className="p-3 text-right">Расход</th><th className="p-3 text-right">Показы</th><th className="p-3 text-right">Клики</th><th className="p-3 text-right" title="Так считает рекламный кабинет: нажатия на кнопки и анкеты. Это не клиенты из CRM.">Обращения</th><th className="p-3 text-right">€ за обращение</th></tr></thead>
              <tbody>
                {campaigns.map((c) => (
                  <tr key={c.name} className="border-t border-line">
                    <td className="p-3 font-bold">{c.name}</td>
                    <td className="num p-3 text-right">{fmtMoney(Math.round(Number(c.spend) * 100), { symbol: false })}</td>
                    <td className="num p-3 text-right">{c.impressions.toLocaleString("ru-RU")}</td>
                    <td className="num p-3 text-right">{c.clicks}</td>
                    <td className="num p-3 text-right">{c.leads}</td>
                    <td className="num p-3 text-right">{c.leads ? fmtMoney(Math.round((Number(c.spend) / c.leads) * 100), { symbol: false }) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="h2">Instagram</h2>
        {!st.instagram ? <NotConnected what="Instagram" manualAction="публикуйте посты вручную и отмечайте их в разделе «Контент»; статистика появится после подключения." /> : !polar ? <p className="card p-4 text-sm text-muted">Instagram подключён у Polar. Выберите «Polar» или «Все».</p> : (<>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <Kpi label="Просмотры" value={cur.views.toLocaleString("ru-RU")} delta={dl(cur.views, prev.views)} />
          <Kpi label="Охват" value={cur.reach.toLocaleString("ru-RU")} delta={dl(cur.reach, prev.reach)} />
          <Kpi label="Сохранения" value={cur.saves} delta={dl(cur.saves, prev.saves)} />
          <Kpi label="Репосты" value={cur.shares} delta={dl(cur.shares, prev.shares)} />
          <Kpi label="Подписчики" value={cur.followersEnd} hint={cur.followersStart !== null && cur.followersEnd !== null ? `${cur.followersEnd - cur.followersStart >= 0 ? "+" : ""}${cur.followersEnd - cur.followersStart} за период` : undefined} />
        </div>
        <div className="grid gap-3 lg:grid-cols-2">
          <div className="card p-4">
            <div className="mb-2 text-xs font-bold text-muted">Рубрики: что работает</div>
            {cur.byPillar.length === 0 ? <p className="text-sm text-muted">Опубликуй несколько постов — здесь появится сравнение рубрик.</p> : (
              <table className="w-full text-sm"><thead><tr className="text-left text-xs text-muted"><th className="py-1">Рубрика</th><th className="text-right">Постов</th><th className="text-right">Просм./пост</th><th className="text-right">Сохр.</th></tr></thead><tbody>
                {cur.byPillar.map((p) => <tr key={p.pillar} className="border-t border-line"><td className="py-1.5">{PILLAR[p.pillar] ?? p.pillar}</td><td className="num text-right">{p.posts}</td><td className="num text-right font-bold">{p.posts ? Math.round(p.views / p.posts) : 0}</td><td className="num text-right">{p.saves}</td></tr>)}
              </tbody></table>
            )}
          </div>
          <div className="card p-4">
            <div className="mb-2 text-xs font-bold text-muted">Топ публикаций</div>
            {cur.topPosts.length === 0 ? <p className="text-sm text-muted">Нет данных за период.</p> : (
              <ol className="space-y-2 text-sm">
                {cur.topPosts.map((t, i) => (
                  <li key={t.igMediaId} className="flex items-center gap-3">
                    <span className="num text-primary">{i + 1}</span>
                    <span className="flex-1">{t.mediaType ?? "Пост"} · <b className="num">{t.views.toLocaleString("ru-RU")}</b> просм. · {t.saves} сохр.</span>
                    {t.permalink && <a href={t.permalink} target="_blank" rel="noreferrer" className="font-bold text-primary">↗</a>}
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>
      </>)}
      </section>

      <Suspense fallback={<p className="card p-4 text-sm text-muted" aria-live="polite">Считаем метрики…</p>}><MetricsTable /></Suspense>

      <SyncButtons />
    </div>
  );
}
