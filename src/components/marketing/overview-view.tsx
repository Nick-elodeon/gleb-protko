import Link from "next/link";
import clsx from "clsx";
import type { Overview, BizOverview } from "@/lib/marketing/summary";
import { delta } from "@/lib/marketing/period";
import { fmtMoney } from "@/lib/money";
import { MIN_LEADS_FOR_COST, type AdsHeadline } from "@/lib/numbers";
import { InfoTip } from "@/components/ui/info-tip";
import { Pill, BizChip } from "@/components/ui";
import { EmptyState } from "@/components/ui/empty-state";
import { CardBody } from "./card-view";
import { TrendChart } from "./trend-chart";
import { OverviewV2 } from "./overview-v2";

const RESULT_LABEL = { polar: "Записи", homestory: "Замеры" } as const;
const ruDay = (d: string) => d.slice(5).split("-").reverse().join(".");
const pctFmt = (n: number) => `${n > 0 ? "+" : ""}${n} %`;

/** A change against the previous period: arrow and words, not colour alone; nothing on a tiny base. `goodWhenUp=false` for costs. */
export function Change({ cur, prev, goodWhenUp = true, minBase = 3 }: { cur: number; prev: number | null; goodWhenUp?: boolean; minBase?: number }) {
  if (prev === null) return null;
  const d = delta(cur, prev, minBase);
  if (!d || d.abs === 0) return <span className="text-xs text-muted">без изменений</span>;
  const good = (d.abs > 0) === goodWhenUp;
  return <span className={clsx("text-xs font-semibold", good ? "text-ok-text" : "text-bad-text")}>{d.abs > 0 ? "▲" : "▼"} {d.pct !== null ? pctFmt(d.pct) : `${d.abs > 0 ? "+" : ""}${d.abs}`}<span className="sr-only"> к прошлому периоду, {good ? "лучше" : "хуже"}</span></span>;
}

function Cell({ label, value, hint, change }: { label: string; value: string; hint?: string; change?: React.ReactNode }) {
  return (
    <li className="min-w-0 rounded-lg border border-line bg-surface p-3">
      <div className="text-xs text-muted">{label}</div>
      <div className="num mt-0.5 text-xl font-bold">{value}</div>
      {change && <div className="mt-0.5">{change}</div>}
      {hint && <div className="mt-0.5 text-xs text-muted">{hint}</div>}
    </li>
  );
}

/** Block 3: the path to money in the CRM terms: spend → leads → bookings/measures → paid → revenue. */
export function FunnelStrip({ b, src }: { b: BizOverview; src: "crm" | "acct" }) {
  const f = b.funnel, p = b.prevFunnel;
  const leads = src === "crm" ? f.leads : b.platformLeads;
  const low = b.sufficiency.level !== "enough";
  const cpl = b.cplCents !== null && f.leads >= MIN_LEADS_FOR_COST ? b.cplCents : null; // цену показываем только от 5 заявок (B6)
  const cplOver = cpl !== null && b.targetCplCents !== null && cpl > b.targetCplCents;
  return (
    <ol className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6" aria-label="Путь до денег">
      <Cell label="Потрачено" value={fmtMoney(b.spendCents)} change={<Change cur={b.spendCents} prev={b.prevSpendCents} goodWhenUp={false} minBase={100} />} />
      <Cell label={src === "crm" ? "Заявки с рекламы" : "Обращения по данным Meta"} value={String(leads)} change={src === "crm" ? <Change cur={f.leads} prev={p?.leads ?? null} /> : undefined} hint={src === "acct" ? "оценка Meta, не заявки" : "сделки в CRM"} />
      <Cell label="Цена заявки" value={cpl !== null ? fmtMoney(cpl) : "—"} hint={cpl === null ? (b.cplReason ?? `цену покажем от ${MIN_LEADS_FOR_COST} заявок`) : b.targetCplCents ? `цель ${fmtMoney(b.targetCplCents)}${cplOver ? ", выше цели" : ""}` : "цель не задана"} />
      <Cell label={RESULT_LABEL[b.business]} value={String(f.results)} change={<Change cur={f.results} prev={p?.results ?? null} />} />
      <Cell label="Оплатили" value={String(f.paid)} change={<Change cur={f.paid} prev={p?.paid ?? null} />} />
      <Cell label="Выручка без НДС" value={fmtMoney(f.revenueCents)} change={<Change cur={f.revenueCents} prev={p?.revenueCents ?? null} minBase={100} />} hint={b.returnRatio !== null ? `на 1 € расхода ${b.returnRatio.toFixed(2).replace(".", ",")} €` : low ? "мало данных" : undefined} />
    </ol>
  );
}

function ChannelRow({ c }: { c: BizOverview["channels"][number] }) {
  const name = c.platform === "meta" ? "Meta" : "Google";
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-2">
      <span className="font-semibold">{name}</span>
      <span className="num">{c.state === "none" ? "—" : fmtMoney(c.spendCents)}</span>
      <span className="num text-sm text-muted">{c.leads !== null && c.state !== "none" ? `${c.leads} ${plural(c.leads, "обращение", "обращения", "обращений")} по оценке Meta` : ""}{c.cplCents ? ` · ${fmtMoney(c.cplCents)} за обращение` : ""}</span>
      <span className="basis-full text-xs text-muted">{c.note}</span>
    </li>
  );
}

function Business({ b, scope, src, showChip, v2 = false }: { b: BizOverview; scope: string; src: "crm" | "acct"; showChip: boolean; v2?: boolean }) {
  const spendPts = b.series.map((p) => ({ label: ruDay(p.day), value: p.spendCents }));
  const leadPts = b.series.map((p) => ({ label: ruDay(p.day), value: p.leads }));
  const none = b.sufficiency.level === "none";
  return (
    <section className="card mb-4 space-y-4 p-4" aria-label={`Обзор: ${b.business}`}>
      {showChip && <div><BizChip biz={b.business} /></div>}
      {b.sufficiency.level === "low" && (v2
        ? <p role="note" className="text-small text-muted">Данных пока мало <InfoTip text={`Расход есть за ${b.sufficiency.daysWithData} дн., кликов ${b.sufficiency.clicks}. Выводы пока предварительные: нужно хотя бы 7 дней и 20 кликов.`} label="Почему мало данных" /></p>
        : <p role="note" className="rounded-lg bg-warn/10 px-3 py-2 text-sm">Мало данных: {b.sufficiency.daysWithData} дн. с расходом и {b.sufficiency.clicks} кликов. Выводы пока предварительные.</p>)}
      {none ? (
        <EmptyState bare type="first" title="Реклама ещё не загружена" text="Расход появится после загрузки отчёта из Ads Manager или подключения кабинета. Заявки берутся из сделок CRM." action={<Link href="/ads" className="btn-primary">Загрузить отчёт из Ads Manager</Link>} link={<Link href="/marketing/connections" className="link">Подключить Meta</Link>} />
      ) : (
        <>
          <FunnelStrip b={b} src={src} />
          <div className="grid gap-4 md:grid-cols-2">
            <TrendChart title="Расход" points={spendPts} prev={b.prevSeries?.map((p) => ({ label: ruDay(p.day), value: p.spendCents }))} fmt={(n) => fmtMoney(n)} summary={`всего ${fmtMoney(b.spendCents)}`} />
            <TrendChart title="Заявки из рекламы" points={leadPts} prev={b.prevSeries?.map((p) => ({ label: ruDay(p.day), value: p.leads }))} summary={`всего ${b.funnel.leads}`} />
          </div>
          <div>
            <h3 className="mb-1 text-sm font-semibold">Каналы</h3>
            <ul className="divide-y divide-line" aria-label="Каналы">{b.channels.map((c) => <ChannelRow key={c.platform} c={c} />)}</ul>
          </div>
        </>
      )}
      <p className="text-xs text-muted">Последние данные рекламы: {b.lastDay ? ruDay(b.lastDay) : "нет"}. <Link className="link" href={`/ads/money?biz=${scope}`}>Деньги маркетинга</Link></p>
    </section>
  );
}

/** Pure view of the Overview (renders without a request: used by the page and by tests). Blocks: 2 banners, 3 funnel, 4 decisions, 5–6 trend and channels, 7 content, 8 materials, 9 protection and competitors.
 * `v2` (`ui.owner_v2`): the owner's «Итог» — verdict, numbers line, decisions; the rest is under «Подробнее» (`overview-v2.tsx`). */
export function OverviewView({ data, src = "crm", insights = null, v2 = false, headline = null, now = new Date(), targetCents = null, extras = null }: {
  data: Overview; src?: "crm" | "acct"; insights?: React.ReactNode; v2?: boolean; headline?: AdsHeadline | null; now?: Date; targetCents?: number | null; extras?: React.ReactNode;
}) {
  const showChip = data.scope === "all";
  const content = (data.pendingContent !== null || data.materials) && (
    <section aria-label="Контент и материалы" className="grid gap-3 sm:grid-cols-2">
      {data.pendingContent !== null && <div className="card p-4"><div className="text-xs text-muted">Посты на согласовании</div><div className="num mt-1 text-2xl font-bold">{data.pendingContent}</div><Link className="text-sm font-semibold text-primary" href="/content">Открыть «Контент»</Link></div>}
      {data.materials && <div className="card p-4"><div className="text-xs text-muted">Новые материалы</div><div className="num mt-1 text-2xl font-bold">{data.materials.fresh}</div><div className="text-sm text-muted">{data.materials.needDecision > 0 ? `${data.materials.needDecision} ждут решения по людям на кадре` : "решений не требуется"}</div><Link className="text-sm font-semibold text-primary" href="/content/pool">Открыть пул</Link></div>}
    </section>
  );
  const guard = data.money && (data.protection || data.competitors) && (
    <section aria-label="Защита и конкуренты" className="grid gap-3 sm:grid-cols-2">
      {data.protection && <div className="card p-4 text-sm"><div className="mb-1 flex items-center gap-2 font-semibold">Защита бюджета <Pill tone={data.protection.enabled ? "ok" : "neutral"}>{data.protection.enabled ? "включена" : "выключена"}</Pill></div><p className="text-muted">{data.protection.text}</p></div>}
      {data.competitors && <div className="card p-4 text-sm"><div className="mb-1 font-semibold">Конкуренты</div><p className="text-muted">{data.competitors.text}</p></div>}
    </section>
  );

  if (v2 && data.money) {
    const detail = (
      <>
        {data.total && <p className="text-small text-muted">Оба бизнеса: потрачено {fmtMoney(data.total.spendCents)}, заявок с рекламы {data.total.leads}. Цена заявки у каждого бизнеса своя, не складываем.</p>}
        {insights}
        {data.blocks.map((b) => <Business key={b.business} b={b} scope={data.scope} src={src} showChip={showChip} v2 />)}
        {data.blocks.length === 0 && <EmptyState type="first" title="Нет доступных бизнесов" text="Обратитесь к владельцу: вам не назначен ни один бизнес." />}
        {content}
        {guard}
      </>
    );
    return <OverviewV2 data={data} headline={headline} now={now} targetCents={targetCents} detail={detail} extras={extras} />;
  }

  return (
    <div className="space-y-4">
      {data.banners.length > 0 && (
        <ul className="space-y-2" aria-label="Что требует внимания">
          {data.banners.map((b, i) => (
            <li key={i} role={b.tone === "bad" ? "alert" : "status"} className={clsx("flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm", b.tone === "bad" ? "border-bad/40 bg-bad/[0.06]" : b.tone === "warn" ? "border-warn/40 bg-warn/[0.07]" : "border-line bg-stone-2/50")}>
              <span>{b.text}</span>{b.href && <Link href={b.href} className="font-semibold text-primary underline">{b.hrefLabel ?? "Открыть"}</Link>}
            </li>
          ))}
        </ul>
      )}

      {data.money && data.total && (
        <div className="card grid grid-cols-2 divide-line sm:divide-x" aria-label="Оба бизнеса: итого">
          <div className="p-4"><div className="text-xs text-muted">Потрачено, оба бизнеса</div><div className="num mt-1 text-2xl font-bold">{fmtMoney(data.total.spendCents)}</div><div className="text-xs text-muted">цена заявки у каждого бизнеса своя, не складываем</div></div>
          <div className="p-4"><div className="text-xs text-muted">Заявки с рекламы, оба</div><div className="num mt-1 text-2xl font-bold">{data.total.leads}</div></div>
        </div>
      )}

      {data.money && data.decisions && (
        <section aria-label="Решения" className="space-y-2">
          <div className="flex items-baseline justify-between"><h2 className="h2">Что решить</h2><Link href="/marketing/assistant" className="text-sm font-semibold text-primary">Все ({data.decisions.total})</Link></div>
          {data.decisions.cards.length === 0 ? <p className="card p-4 text-sm text-muted">Сегодня решать нечего: правила ничего не нашли.</p>
            : data.decisions.cards.map((c) => <CardBody key={c.id} c={c} compact showBiz={showChip} />)}
        </section>
      )}

      {data.money && insights}

      {data.money && data.blocks.map((b) => <Business key={b.business} b={b} scope={data.scope} src={src} showChip={showChip} />)}
      {data.money && data.blocks.length === 0 && <EmptyState type="first" title="Нет доступных бизнесов" text="Обратитесь к владельцу: вам не назначен ни один бизнес." />}

      {!data.money && (
        <EmptyState type="first" title="Деньги скрыты для вашей должности" text="Здесь обычно расход и цена заявки. Вам доступны материалы и посты на согласовании." action={<Link href="/content" className="btn-primary">Открыть «Контент»</Link>} />
      )}

      {content}
      {guard}
    </div>
  );
}

function plural(n: number, one: string, few: string, many: string) { const m10 = n % 10, m100 = n % 100; return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many; }
