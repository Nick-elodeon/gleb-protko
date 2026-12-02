import Link from "next/link";
import type { ReactNode } from "react";
import { TrendChart } from "@/components/marketing/trend-chart";
import { EmptyState } from "@/components/ui/empty-state";
import { InfoTip } from "@/components/ui/info-tip";
import type { Board } from "@/lib/ads/board/load";
import { fmtMoney } from "@/lib/ads/board/load";
import { CHIP_RU, CONF_RU, RESULT_LABEL, costPer, ctrOf, logHeight, similarBrief, type Chip, type Judged } from "@/lib/ads/board/model";
import { CopyBrief, Funnel, PrepareButton, StepAnswer } from "./client";

export const BOARD_TABS = [
  { v: "overview", label: "Обзор" }, { v: "creatives", label: "Креативы" }, { v: "how", label: "Как работает" }, { v: "actions", label: "Что сделать" },
  { v: "proposals", label: "Предложения" }, { v: "competitors", label: "Конкуренты" }, { v: "new", label: "Новая кампания" },
] as const;
export type BoardTab = (typeof BOARD_TABS)[number]["v"];

const n0 = (v: number) => v.toLocaleString("ru-RU");
const chipTone: Record<Chip, string> = { better: "bg-ok/10 text-ok-text", worse: "bg-bad/10 text-bad-text", average: "bg-stone-2 text-ink-2", thin: "bg-stone-2 text-muted" };
export const ChipView = ({ j }: { j: Pick<Judged, "chip" | "confidence"> }) => <span className={`rounded px-1.5 py-0.5 text-xs ${chipTone[j.chip]}`}>{CHIP_RU[j.chip]}{j.chip !== "thin" ? ` · ${CONF_RU[j.confidence]}` : ""}</span>;
const delta = (a: number, b: number) => (b > 0 ? `${a >= b ? "+" : "−"}${Math.abs(Math.round(((a - b) / b) * 100))} % к прошлому периоду` : "");
const dd = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;

export function BoardTabs({ tab, biz, p, actions }: { tab: BoardTab; biz: string; p: string; actions: number }) {
  return (
    <nav aria-label="Разделы рекламы" className="flex gap-1 overflow-x-auto">
      {BOARD_TABS.map((t) => <Link key={t.v} href={`?biz=${biz}&tab=${t.v}&p=${p}`} aria-current={t.v === tab ? "page" : undefined} className={`min-h-[44px] whitespace-nowrap rounded-lg px-3 py-2 text-sm ${t.v === tab ? "bg-accent/10 font-semibold" : ""}`}>{t.label}{t.v === "actions" && actions ? ` (${actions})` : ""}</Link>)}
    </nav>
  );
}

export function PeriodBar({ b, tab }: { b: Board; tab: BoardTab }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
      <span className="flex gap-1" role="group" aria-label="Период">{(["7", "30", "90"] as const).map((x) => <Link key={x} href={`?biz=${b.business}&tab=${tab}&p=${x}`} aria-current={b.period === x ? "true" : undefined} className={`min-h-[36px] rounded-lg border border-line px-2 py-1.5 ${b.period === x ? "bg-accent/10 font-semibold text-ink" : ""}`}>{x} дней</Link>)}</span>
      <span>Валюта и часовой пояс: {b.currency} · {b.timezone}</span>
      <span>{b.from} — {b.to}, по вчера включительно</span>
      <span>Обновлено: {b.syncedAt ? b.syncedAt.slice(0, 16).replace("T", " ") : "ещё не было"}</span>
    </div>
  );
}

// ------------------------------------------------------------------ Обзор

export function Overview({ b }: { b: Board }) {
  const L = RESULT_LABEL[b.k], t = b.total;
  if (!b.accounts) return <EmptyState type="first" title="Нет кабинета Meta этого бизнеса" text="Привяжите кабинет в «Подключениях»: данные придут со следующим обновлением." action={<Link href="/marketing/connections" className="btn-primary">Подключения</Link>} />;
  if (t.impressions === 0 && t.spendCents === 0) return <EmptyState type="first" title="За период рекламы не было" text="Выберите период длиннее или проверьте, что кабинет обновляется." />;
  const cost = costPer(t.spendCents, t.results);
  const maxF = Math.max(...b.funnel.map((s) => s.value), 1);
  const top = b.actions.filter((a) => a.kind !== "waitForData").slice(0, 3);
  return (
    <div className="space-y-4">
      <section className="card space-y-3 p-4" aria-label="Итог периода">
        <header className="flex flex-wrap items-baseline justify-between gap-2"><h2 className="text-base font-semibold">Итог периода</h2><span className="text-xs text-muted">Цифры Meta, не подтверждённые продажи.</span></header>
        <p>За {b.period} дней потрачено {fmtMoney(t.spendCents)}.{t.results > 0 ? ` Meta насчитала: ${L.many.toLowerCase()} — ${n0(t.results)}, одна ${L.one} — ${fmtMoney(cost)}.` : ` Meta не насчитала результатов (${L.many.toLowerCase()}).`}</p>
        <dl className="grid gap-2 sm:grid-cols-3">
          <div className="rounded-xl bg-stone-2 p-3"><dt className="text-xs text-muted">Расходы</dt><dd className="text-2xl font-semibold tabular-nums">{fmtMoney(t.spendCents)}</dd><dd className="text-xs text-muted">{delta(t.spendCents, b.prev.spendCents)}</dd></div>
          <div className="rounded-xl bg-stone-2 p-3"><dt className="text-xs text-muted">{L.many}</dt><dd className="text-2xl font-semibold tabular-nums">{n0(t.results)}</dd><dd className="text-xs text-muted">{delta(t.results, b.prev.results)}</dd></div>
          <div className="rounded-xl bg-stone-2 p-3"><dt className="text-xs text-muted">{L.cost}</dt><dd className="text-2xl font-semibold tabular-nums">{fmtMoney(cost)}</dd><dd className="text-xs text-muted">раньше {fmtMoney(costPer(b.prev.spendCents, b.prev.results))}</dd></div>
        </dl>
      </section>
      {b.funnel.length > 1 && <Funnel title={b.k === "purchase" ? "Путь от показа до покупки" : b.k === "lead" ? "Путь от показа до заявки" : "Путь от показа до сайта"} lead="Данные Meta за период: сколько людей дошло до каждого шага."
        steps={b.funnel.map((s) => ({ ...s, height: logHeight(s.value, maxF) }))} />}
      <section className="card grid gap-4 p-4 sm:grid-cols-2" aria-label="Графики">
        <TrendChart title="Расход в день" unit="€" points={b.daily.map((d) => ({ label: dd(d.date), value: d.spendCents / 100 }))} prev={b.prevDaily.map((d) => ({ label: dd(d.date), value: d.spendCents / 100 }))} fmt={(v) => v.toFixed(0)} summary={fmtMoney(t.spendCents)} />
        <TrendChart title={`${L.many} в день`} points={b.daily.map((d) => ({ label: dd(d.date), value: d.results }))} prev={b.prevDaily.map((d) => ({ label: dd(d.date), value: d.results }))} summary={n0(t.results)} />
        <TrendChart title={`${L.cost}, по дням`} unit="€" points={b.daily.filter((d) => d.costCents != null).map((d) => ({ label: dd(d.date), value: d.costCents! / 100 }))} fmt={(v) => v.toFixed(2)} summary={fmtMoney(cost)} />
        <TrendChart title="Кликабельность, %" points={b.daily.filter((d) => d.ctr != null).map((d) => ({ label: dd(d.date), value: Math.round(d.ctr! * 100) / 100 }))} fmt={(v) => v.toFixed(2)} summary={`${(ctrOf(t) ?? 0).toFixed(2)} %`} />
        <p className="text-xs text-muted sm:col-span-2">Пунктир — прошлый период такой же длины.</p>
      </section>
      {top.length > 0 && (
        <section className="card space-y-2 p-4" aria-label="Что сделать">
          <h2 className="text-base font-semibold">Что сделать в первую очередь</h2>
          <ol className="space-y-2 text-sm">{top.map((a) => <li key={a.key}><b>{a.title}</b><p className="text-ink-2">{a.why}</p></li>)}</ol>
          <Link href={`?biz=${b.business}&tab=actions&p=${b.period}`} className="btn-ghost min-h-11">Все шаги ({b.actions.length})</Link>
        </section>
      )}
      <Table title="Кампании" b={b} rows={b.campaigns} />
      <details className="card p-3 text-sm"><summary className="cursor-pointer font-semibold">Что значат слова</summary><ul className="list-disc space-y-1 pl-5 text-ink-2">
        <li>Кликабельность — сколько из 100 увидевших нажали.</li><li>Охват — сколько разных людей увидели рекламу; частота — сколько раз в среднем.</li>
        <li>Цена результата — расход, делённый на результаты одной цели. Разные цели не складываем.</li><li>Цифры Meta: она приписывает себе покупку или заявку в течение 7 дней после клика.</li>
      </ul></details>
    </div>
  );
}

function Table({ title, b, rows }: { title: string; b: Board; rows: Judged[] }) {
  const L = RESULT_LABEL[b.k];
  if (!rows.length) return null;
  return (
    <section className="card overflow-x-auto p-3" aria-label={title}>
      <h2 className="mb-2 text-base font-semibold">{title}</h2>
      <table className="w-full text-sm"><caption className="sr-only">{title}</caption>
        <thead><tr className="text-xs text-muted"><th scope="col" className="text-left">Название</th><th scope="col">Состояние</th><th scope="col" className="text-right">Расход</th><th scope="col" className="text-right">{L.many}</th><th scope="col" className="text-right">Цена</th><th scope="col" className="text-right">Кликабельность</th><th scope="col">Оценка</th></tr></thead>
        <tbody>{rows.slice(0, 40).map((r) => { const m = b.meta.get(r.externalId); return (
          <tr key={r.externalId} className="border-t border-line"><th scope="row" className="max-w-[18rem] truncate py-1.5 text-left font-normal">{r.name}</th><td className="text-center text-xs">{m?.status ? (/PAUSED/.test(m.status) ? "пауза" : m.status === "ACTIVE" ? "идёт" : m.status.toLowerCase()) : "—"}</td>
            <td className="text-right tabular-nums">{fmtMoney(r.t.spendCents)}</td><td className="text-right tabular-nums">{n0(r.t.results)}</td><td className="text-right tabular-nums">{fmtMoney(r.cost)}</td><td className="text-right tabular-nums">{ctrOf(r.t)?.toFixed(2) ?? "—"} %</td><td className="text-center"><ChipView j={r} /></td></tr>); })}</tbody>
      </table>
    </section>
  );
}

// ------------------------------------------------------------------ Креативы

export function Creatives({ b }: { b: Board }) {
  const L = RESULT_LABEL[b.k];
  const ads = b.ads.filter((a) => a.t.impressions > 0);
  if (!ads.length) return <EmptyState type="first" title="Объявлений с показами за период нет" text="Выберите период длиннее." />;
  const judged = ads.filter((a) => a.chip === "better" || a.chip === "worse");
  const best = new Set(ads.filter((a) => a.chip === "better").sort((x, y) => (x.cost ?? 1e12) - (y.cost ?? 1e12)).slice(0, 3).map((a) => a.externalId));
  const worst = new Set(ads.filter((a) => a.chip === "worse").sort((x, y) => y.t.spendCents - x.t.spendCents).slice(0, 3).map((a) => a.externalId));
  const fmtStat = new Map<string, { n: number; spend: number; results: number }>();
  for (const a of ads) { const f = b.meta.get(a.externalId)?.format ?? "other"; const e = fmtStat.get(f) ?? { n: 0, spend: 0, results: 0 }; e.n++; e.spend += a.t.spendCents; e.results += a.t.results; fmtStat.set(f, e); }
  const FMT: Record<string, string> = { video: "Видео", image: "Картинка", carousel: "Карусель", other: "Другое" };
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted">Лучшие и худшие отмечаем, только когда у объявления ≥ {fmtMoney(1000)} расхода и ≥ 3 результата; сравниваем с ценой {L.one === "покупка" ? "покупки" : L.one === "заявка" ? "заявки" : "перехода"} по кабинету. Оценено {judged.length} из {ads.length}.</p>
      <ul className="flex flex-wrap gap-2 text-xs" aria-label="По форматам">{[...fmtStat].map(([f, e]) => <li key={f} className="rounded-lg bg-stone-2 px-2 py-1">{FMT[f] ?? f}: {e.n} объявл., {fmtMoney(e.spend)}, цена {fmtMoney(costPer(e.spend, e.results))}</li>)}</ul>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-label="Креативы">
        {ads.slice(0, 60).map((a) => { const m = b.meta.get(a.externalId); const f = b.fatigueByAd.get(a.externalId); return (
          <li key={a.externalId} className="card flex flex-col gap-2 p-3 text-sm">
            <div className="flex items-start gap-3">
              {m?.thumbnailUrl ? <img src={m.thumbnailUrl} alt="" className="h-20 w-20 shrink-0 rounded-lg object-cover" referrerPolicy="no-referrer" /> : <span className="flex h-20 w-20 shrink-0 items-center justify-center rounded-lg bg-stone-2 text-xs text-muted">{FMT[m?.format ?? "other"] ?? "—"}</span>}
              <div className="min-w-0"><p className="truncate font-semibold">{a.name}</p>{m?.title && <p className="truncate text-xs">{m.title}</p>}{m?.body && <p className="line-clamp-2 text-xs text-muted">{m.body}</p>}
                <p className="mt-1 flex flex-wrap gap-1">{best.has(a.externalId) && <span className="rounded bg-ok/10 px-1.5 text-xs text-ok-text">Лучший</span>}{worst.has(a.externalId) && <span className="rounded bg-bad/10 px-1.5 text-xs text-bad-text">Проверить</span>}<ChipView j={a} />{f && f.status !== "fresh" && <span className="rounded bg-warn/10 px-1.5 text-xs text-warn-text">{f.status === "fatigued" ? "устал" : "начинает уставать"}</span>}</p></div>
            </div>
            <dl className="grid grid-cols-4 gap-1 text-xs"><div><dt className="text-muted">Расход</dt><dd className="tabular-nums">{fmtMoney(a.t.spendCents)}</dd></div><div><dt className="text-muted">Показы</dt><dd className="tabular-nums">{n0(a.t.impressions)}</dd></div><div><dt className="text-muted">Клики, %</dt><dd className="tabular-nums">{ctrOf(a.t)?.toFixed(2) ?? "—"}</dd></div><div><dt className="text-muted">{L.one === "покупка" ? "Покупки" : L.one === "заявка" ? "Заявки" : "Переходы"}</dt><dd className="tabular-nums">{a.t.results} · {fmtMoney(a.cost)}</dd></div></dl>
            <div className="mt-auto flex flex-wrap gap-2">{best.has(a.externalId) && <><CopyBrief brief={similarBrief(m?.title || a.name, m?.format ?? null)} /><Link className="btn-ghost min-h-11" href={`?biz=${b.business}&tab=new&p=${b.period}&from=${a.externalId}`}>Запустить похожую</Link></>}{worst.has(a.externalId) && m?.id && <PrepareButton objectId={m.id} />}</div>
          </li>); })}
      </ul>
    </div>
  );
}

// ------------------------------------------------------------------ Как работает

export function How({ b }: { b: Board }) {
  const L = RESULT_LABEL[b.k], t = b.total, avg = costPer(t.spendCents, t.results);
  return (
    <div className="space-y-4">
      <section className="card space-y-2 p-4 text-sm" aria-label="Как это посчитано">
        <h2 className="text-base font-semibold">Как работает ваша реклама</h2>
        <p>Цель, по которой считаем: <b>{L.many.toLowerCase()}</b>. Средняя цена по кабинету за {b.period} дней: <b>{fmtMoney(avg)}</b> ({n0(t.results)} при расходе {fmtMoney(t.spendCents)}).</p>
        <p className="text-muted">«Лучше» или «хуже» ставим, когда диапазон цены объекта (80 %) не пересекается со средней или отличается больше чем на 20–25 %. Меньше {fmtMoney(1000)} или меньше 3 результатов — «мало данных». <InfoTip label="Почему диапазон" text="При малом числе результатов цена сильно скачет. Диапазон показывает, где цена, скорее всего, на самом деле." /></p>
      </section>
      <Table title="Кампании" b={b} rows={b.campaigns} />
      <Table title="Группы объявлений" b={b} rows={b.adsets} />
      <Table title="Объявления" b={b} rows={b.ads} />
      {b.breakdowns.length > 0 && <div className="grid gap-3 sm:grid-cols-2">{b.breakdowns.map((x) => (
        <section key={x.key} className="card p-3 text-sm" aria-label={x.label}>
          <h3 className="mb-2 font-semibold">{x.label}</h3>
          <ul className="space-y-1">{x.rows.map((r) => <li key={r.value}><div className="flex justify-between gap-2"><span className="truncate">{r.value}</span><span className="tabular-nums text-muted">{fmtMoney(r.spendCents)} · заявок {r.leads}{r.cost ? ` · ${fmtMoney(r.cost)}` : ""}</span></div><span className="mt-0.5 block h-1.5 rounded bg-stone-2"><span className="block h-1.5 rounded bg-primary" style={{ width: `${Math.max(2, Math.round(r.share * 100))}%` }} /></span></li>)}</ul>
        </section>))}</div>}
      <section className="card p-3 text-sm" aria-label="По дням недели">
        <h3 className="mb-2 font-semibold">По дням недели</h3>
        <ul className="grid grid-cols-7 gap-1 text-center text-xs">{b.dow.map((d) => { const max = Math.max(1, ...b.dow.map((x) => x.spendCents)); return <li key={d.day}><span className="mx-auto flex h-20 w-6 items-end rounded bg-stone-2"><span className="block w-6 rounded bg-primary" style={{ height: `${Math.round((d.spendCents / max) * 100)}%` }} /></span>{d.day}<br /><span className="text-muted">{d.results} · {fmtMoney(costPer(d.spendCents, d.results))}</span></li>; })}</ul>
      </section>
    </div>
  );
}

// ------------------------------------------------------------------ Что сделать

export function Actions({ b }: { b: Board }) {
  if (!b.actions.length) return <EmptyState type="first" title="Сейчас менять нечего" text="Ни одно объявление не выделяется в худшую или лучшую сторону." />;
  return (
    <ol className="space-y-2" aria-label="Что сделать">
      {b.actions.map((a, i) => (
        <li key={a.key} className="card space-y-1 p-3 text-sm">
          <div className="flex flex-wrap items-baseline justify-between gap-2"><b>{i + 1}. {a.title}</b><span className="text-xs text-muted">{CONF_RU[a.confidence]}</span></div>
          <p><span className="text-muted">Почему: </span>{a.why}</p>
          <p><span className="text-muted">Что сделать: </span>{a.todo}</p>
          {a.effect && <p className="text-xs text-ok-text">{a.effect}</p>}
          <div className="flex flex-wrap gap-2 pt-1">
            {a.kind === "pauseWorse" && a.objectId && <PrepareButton objectId={a.objectId} />}
            {a.kind === "moveToWinners" && <Link className="btn-ghost min-h-11" href={`/ads/meta?biz=${b.business}`}>Открыть кабинет в панели</Link>}
            {a.brief && <CopyBrief brief={a.brief} />}
            {a.kind === "refreshFatigued" && a.externalId && <Link className="btn-ghost min-h-11" href={`?biz=${b.business}&tab=new&p=${b.period}&from=${a.externalId}`}>Новая кампания</Link>}
            <StepAnswer id={a.key} />
          </div>
        </li>
      ))}
    </ol>
  );
}

// ------------------------------------------------------------------ Предложения

export function Proposals({ b }: { b: Board }) {
  const L = RESULT_LABEL[b.k];
  const bestAd = b.ads.filter((a) => a.chip === "better").sort((x, y) => (x.cost ?? 1e12) - (y.cost ?? 1e12))[0] ?? null;
  const fmtDim = b.dims.find((d) => d.key === "format");
  const tired = b.ads.filter((a) => b.fatigueByAd.get(a.externalId)?.status === "fatigued").length;
  const ideas: { title: string; why: string; href: string | null }[] = [];
  if (bestAd) ideas.push({ title: "Повторить лучшее объявление в новой кампании", why: `«${bestAd.name}»: ${L.one} по ${fmtMoney(bestAd.cost)} при средней ${fmtMoney(costPer(b.total.spendCents, b.total.results))}.`, href: `?biz=${b.business}&tab=new&p=${b.period}&from=${bestAd.externalId}` });
  if (fmtDim?.winner) ideas.push({ title: `Больше объявлений в формате «${fmtDim.winner}»`, why: `Этот формат даёт самую низкую цену${fmtDim.clear ? " (разница больше разброса)" : " (разница пока в пределах разброса — это эксперимент)"}.`, href: `?biz=${b.business}&tab=new&p=${b.period}` });
  if (tired) ideas.push({ title: "Обновить уставшие креативы", why: `${tired} объявл. показывают признаки усталости: частота растёт, кликабельность падает.`, href: `?biz=${b.business}&tab=actions&p=${b.period}` });
  return (
    <div className="space-y-4">
      <section className="card space-y-2 p-4 text-sm" aria-label="Что выигрывает">
        <h2 className="text-base font-semibold">Что выигрывает в этом кабинете</h2>
        <p className="text-muted">По истории этого кабинета. Сегмент без 3 результатов не сравниваем.</p>
        {b.dims.filter((d) => d.segments.length).map((d) => (
          <div key={d.key}><h3 className="font-semibold">{d.label}{d.winner ? <span className="ml-2 text-xs font-normal text-ok-text">лидер: {d.winner}{d.clear ? "" : " (без доказанного преимущества)"}</span> : <span className="ml-2 text-xs font-normal text-muted">лидера нет</span>}</h3>
            <ul className="mt-1 space-y-0.5">{d.segments.slice(0, 8).map((s) => <li key={s.value} className="flex justify-between gap-2"><span>{s.rank}. {s.value}</span><span className="tabular-nums text-muted">{fmtMoney(s.spendCents)} · {s.results} · {fmtMoney(s.cost)}{s.low && s.high ? ` (${fmtMoney(s.low)}–${fmtMoney(s.high)})` : ""}</span></li>)}</ul></div>
        ))}
        {!b.dims.some((d) => d.segments.length) && <p>Пока мало данных для сравнения.</p>}
      </section>
      <section className="space-y-2" aria-label="Предложения">
        <h2 className="text-base font-semibold">Что можно запустить</h2>
        {ideas.length === 0 ? <p className="text-sm text-muted">Явных предложений пока нет: данных мало или все объявления близки к среднему.</p> : ideas.map((x) => (
          <article key={x.title} className="card space-y-1 p-3 text-sm"><b>{x.title}</b><p className="text-ink-2">{x.why}</p>{x.href && <Link className="btn-primary min-h-11" href={x.href}>Подготовить</Link>}<p className="text-xs text-muted">Создаётся на паузе через «Решения»; запуск — отдельным нажатием владельца.</p></article>
        ))}
      </section>
    </div>
  );
}

export const Section = ({ children }: { children: ReactNode }) => <div className="space-y-3">{children}</div>;
