import Link from "next/link";
import { t } from "@/i18n";
import { notFound } from "next/navigation";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { getScope } from "@/lib/scope";
import { ymd } from "@/lib/time";
import { PageHeader } from "@/components/ui";
import { ReportBody } from "@/components/money/report-view";
import { getClose } from "@/lib/reports/close";
import { loadComparison, modeLabel, modeLabelRu, modeNote, type BizFilter, type Mode } from "@/lib/reports/pnl";
import { neighbour, periodOrDefault } from "@/lib/reports/period";
import { fmtMoney } from "@/lib/money";
import { resolveBusiness } from "@/lib/reports/package";
import { adScope } from "@/lib/ads/repo";
import { monthRange, rangeLabel } from "@/lib/numbers/period";
import { adSpend } from "@/lib/numbers/spend";
import { altegioUnpaidEstimate, revenueSources } from "@/lib/numbers/revenue";
import { rangeBounds } from "@/lib/numbers/period";
import { getSetting } from "@/lib/settings";
import { owedV1 } from "@/lib/numbers/debt";
import { InfoTip } from "@/components/ui/info-tip";
import type { ReportNotes } from "@/components/money/report-view";

export const dynamic = "force-dynamic";
const chip = (on: boolean) => "inline-flex min-h-[44px] items-center rounded-full border px-3.5 py-1 text-[14px] font-medium " + (on ? "border-primary bg-primary/[0.08] text-primary" : "border-line text-muted hover:bg-stone");
const BIZ_NAME: Record<BizFilter, string> = { both: "Все бизнесы", polar: "Polar", homestory: "HomeStory" };

export default async function ReportPage({ searchParams }: { searchParams: Promise<{ period?: string; mode?: string; business?: string }> }) {
  const [session, scope, sp, flags] = await Promise.all([getSession(), getScope(), searchParams, loadFeatureFlags()]);
  if (!session || !can(session, "finance.read", { type: "invoice" }) || !flags["money.reports"]) notFound();
  const now = new Date();
  const thisMonth = ymd(now).slice(0, 7);
  const period = periodOrDefault(sp.period, thisMonth);
  const mode: Mode = sp.mode === "accrual" ? "accrual" : "cash";
  const requested: BizFilter | null = sp.business === "polar" || sp.business === "homestory" || sp.business === "both" ? sp.business : scope === "all" ? "both" : scope;
  const biz = resolveBusiness(session, requested);
  const allowedBoth = session.businesses.length >= 2;
  const cmp = await loadComparison(period.key, mode, biz, now);
  const closes = await Promise.all(period.months.map((m) => getClose(m)));
  const closedAll = closes.every((c) => c?.status === "closed");
  const closedSome = closes.some((c) => c?.status === "closed");
  const href = (patch: Record<string, string>) => `/finance/report?${new URLSearchParams({ period: period.key, mode, business: biz, ...patch }).toString()}`;
  const [y, m] = thisMonth.split("-").map(Number);
  const kindTarget = { month: thisMonth, quarter: `${y}-Q${Math.ceil(m / 3)}`, year: String(y) };
  const snap = period.kind === "month" ? closes[0]?.snapshot : null;
  const canClose = can(session, "finance.close") && flags["money.close"];
  // Подписи периода и источника: тот же период, что у отчёта (месяцы от первого до последнего, текущий — по сегодня); реклама и оценка Altegio отдельными числами.
  const today = ymd(now);
  const first = monthRange(period.months[0], today, "today"), last = monthRange(period.months[period.months.length - 1], today, "today");
  const nRange = { ...first, to: last.to, days: Math.round((Date.parse(`${last.to}T00:00:00Z`) - Date.parse(`${first.from}T00:00:00Z`)) / 86_400_000) + 1, label: rangeLabel(first.from, last.to) };
  const adsRange = { ...nRange, to: last.to === today ? new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10) : last.to };
  adsRange.label = rangeLabel(adsRange.from, adsRange.to < adsRange.from ? adsRange.from : adsRange.to);
  const bizList = biz === "both" ? session.businesses : [biz];
  const v2 = flags["ui.owner_v2"] === true;
  const notes: ReportNotes = {
    v2,
    owed: v2 ? await owedV1(bizList, today) : null, today, debtText: v2 ? (await getSetting("rules")).debt.text : undefined,
    period: nRange.label,
    adSpend: can(session, "ads.read") && adsRange.to >= adsRange.from ? await adSpend(adScope(session, biz === "both" ? "all" : biz), adsRange) : null,
    altegio: await altegioUnpaidEstimate(bizList, nRange),
    revenueSource: await revenueSources(bizList, rangeBounds(nRange).to),
    noSourceBiz: bizList,
  };
  return (
    <div className="page-wide space-y-5">
      <PageHeader title="Деньги: отчёт" sub="Прибыль и убытки. Числа считает программа по документам, ИИ не используется." />

      <div className="flex flex-wrap items-center gap-2" aria-label="Период">
        {(["month", "quarter", "year"] as const).map((k) => <Link key={k} className={chip(period.kind === k)} href={href({ period: period.kind === k ? period.key : kindTarget[k] })}>{k === "month" ? t("numbers.report.kind.month") : k === "quarter" ? t("numbers.report.kind.quarter") : t("numbers.report.kind.year")}</Link>)}
        <span className="ml-1 flex items-center gap-1">
          <Link className="btn-ghost min-h-[44px] px-3" href={href({ period: neighbour(period, -1) })} aria-label="Предыдущий период">←</Link>
          <span className="min-w-32 text-center text-sm font-semibold first-letter:uppercase" data-period>{period.label}</span>
          <Link className="btn-ghost min-h-[44px] px-3" href={href({ period: neighbour(period, 1) })} aria-label="Следующий период">→</Link>
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {(allowedBoth ? (["both", "polar", "homestory"] as const) : ([biz] as const)).map((b) => <Link key={b} className={chip(biz === b)} href={href({ business: b })}>{BIZ_NAME[b]}</Link>)}
        <span className="mx-1 hidden h-6 w-px bg-line sm:block" />
        {(["cash", "accrual"] as const).map((k) => <Link key={k} className={chip(mode === k)} href={href({ mode: k })}>{v2 ? (k === "cash" ? "По поступлениям" : "По счетам") : k === "cash" ? "Cash" : "Accrual"}</Link>)}
        {v2 && <InfoTip id="term.cash" text="По поступлениям: деньги, которые реально пришли и ушли. По счетам: что заработано по выставленным счетам и готовым заказам, даже если оплата ещё не пришла." />}
      </div>

      <div className="rounded-xl border border-line bg-white px-4 py-3 text-sm" data-mode-caption>
        {v2 ? <><b>Считаем: {modeLabelRu(mode).toLowerCase()}.</b> <InfoTip text={modeNote(mode).replace(/^(Cash|Accrual): /, "").replace(/PVN/g, "НДС (PVN)")} /></> : <><b>Режим: {modeLabel(mode)}.</b> <span className="text-muted">{modeNote(mode)}</span></>}
      </div>
      {closedAll ? (
        <p className="rounded-xl border border-ok/30 bg-ok/[0.06] px-4 py-3 text-sm" data-closed-banner>{period.kind === "month" ? "Месяц закрыт: документы заморожены." : "Все месяцы периода закрыты."}
          {snap && <span className="text-muted"> Итог при закрытии: {v2 ? "по поступлениям" : "Cash"} {fmtMoney(snap.cash.resultCents, { decimals: "always" })}, {v2 ? "по счетам" : "Accrual"} {fmtMoney(snap.accrual.resultCents, { decimals: "always" })} (оба бизнеса).</span>}</p>
      ) : (
        <p className="rounded-xl border border-warn/30 bg-warn/[0.06] px-4 py-3 text-sm" data-open-banner>{closedSome ? "Часть месяцев периода закрыта." : "Период не закрыт: данные предварительные."}
          {canClose && period.kind === "month" && period.key < thisMonth && <> <Link className="font-semibold text-primary" href={`/finance/close?period=${period.key}`}>Перейти к закрытию</Link>.</>}</p>
      )}

      <ReportBody cmp={cmp} notes={notes} />

      <details className="text-sm" data-export-menu>
        <summary className="inline-flex min-h-[44px] cursor-pointer list-none items-center font-semibold text-muted hover:text-primary">{t("numbers.owedBlock.export")}</summary>
        <div className="card mt-1 flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3" aria-label="Выгрузка">
          <a className="font-semibold text-primary" href={`/api/money/report?period=${period.key}&mode=${mode}&business=${biz}`}>Экспорт CSV</a>
          <a className="font-semibold text-primary" href={`/api/money/report?period=${period.key}&mode=${mode}&business=${biz}&detail=1`}>Документы CSV</a>
          <a className="font-semibold text-primary" href={`/api/money/package?period=${period.key}&business=${biz}`}>Пакет для бухгалтера (ZIP)</a>
          <span className="text-xs text-muted">Скачивания пишутся в журнал.<InfoTip text="CSV: «;», UTF-8, десятичная запятая. Формат под программу бухгалтера выбирает владелец." /></span>
        </div>
      </details>
    </div>
  );
}

