import Link from "next/link";
import clsx from "clsx";
import type { BizMoney } from "@/lib/marketing/money";
import { fmtMoney } from "@/lib/money";
import { Pill, BizChip } from "@/components/ui";
import { PlatformInvoiceButton } from "./money-forms";

const ORIGIN: Record<string, string> = { api: "по данным кабинета", csv: "по файлу из Ads Manager", manual: "введено вручную", none: "нет данных" };
const PACE_TONE = { on_track: "ok", ahead: "warn", behind: "warn", over_budget: "bad", no_plan: "neutral", no_data: "neutral" } as const;
const PACE_LABEL = { on_track: "По плану", ahead: "Быстрее плана", behind: "Медленнее плана", over_budget: "Перерасход", no_plan: "Плана нет", no_data: "Нет данных" } as const;
const NAME = { polar: "Polar Recovery Club", homestory: "HomeStory Riga" } as const;

function Tile({ label, value, hint, children }: { label: string; value: string; hint?: string; children?: React.ReactNode }) {
  return <li className="min-w-0 rounded-lg border border-line bg-white p-3"><div className="text-xs text-muted">{label}</div><div className="num mt-0.5 text-xl font-bold">{value}</div>{hint && <div className="mt-0.5 text-xs text-muted">{hint}</div>}{children}</li>;
}

/** One business-month. Pure view: the page adds the forms (client components) through `extra`. */
export function MoneyView({ m, showChip, canEdit, extra }: { m: BizMoney; showChip: boolean; canEdit: boolean; extra?: React.ReactNode }) {
  const p = m.pacing;
  const pct = p.budgetCents ? Math.min(100, Math.round((m.spend.totalCents / p.budgetCents) * 100)) : null;
  const planPct = p.budgetCents && p.planToDateCents != null ? Math.min(100, Math.round((p.planToDateCents / p.budgetCents) * 100)) : null;
  return (
    <section className="card mb-4 space-y-4 p-4" aria-label={`Деньги: ${NAME[m.business]}`}>
      <header className="flex flex-wrap items-center gap-2">{showChip && <BizChip biz={m.business} />}<span className="text-sm text-muted">{m.from} — {m.to}, по вчера включительно</span></header>

      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5" aria-label="Итоги месяца">
        <Tile label="Расход на маркетинг" value={fmtMoney(m.spend.totalCents)} hint={m.spend.vatAssumed ? `с НДС ${m.spend.vatPct} %, допущение` : m.spend.vatCents > 0 ? `с НДС ${m.spend.vatPct} %` : "без добавления НДС"} />
        <Tile label="Выручка новых клиентов, без НДС" value={fmtMoney(m.revenue.cents)} hint={`новых клиентов ${m.revenue.newClients}, оплатили ${m.revenue.paidClients}`} />
        <Tile label="Результат" value={fmtMoney(m.resultCents)} hint="выручка минус расход" />
        <Tile label="Выручка на 1 € расхода" value={m.merX !== null ? `${m.merX.toFixed(2).replace(".", ",")} €` : "—"} hint={m.merX === null ? "расхода нет" : "новые клиенты / весь расход"} />
        <Tile label="Прибыль с маржой" value={m.margin ? fmtMoney(m.margin.profitCents) : "—"} hint={m.marginNote} />
      </ul>

      <div aria-label="Темп расхода">
        <div className="flex flex-wrap items-baseline justify-between gap-2"><h3 className="font-semibold">Бюджет месяца{m.budgetAssumed && <span className="ml-1.5 rounded bg-stone-2 px-1.5 py-0.5 text-[11px] font-semibold text-muted">допущение</span>}</h3><Pill tone={PACE_TONE[p.status]}>{PACE_LABEL[p.status]}</Pill></div>
        {pct !== null && (
          <div className="relative mt-2 h-3 overflow-hidden rounded-full bg-stone-2" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Израсходовано от бюджета месяца">
            <div className={clsx("h-full", m.spend.totalCents > (p.budgetCents ?? 0) ? "bg-bad" : "bg-primary")} style={{ width: `${pct}%` }} />
            {planPct !== null && <div className="absolute inset-y-0 w-0.5 bg-ink" style={{ left: `${planPct}%` }} title="План к этому дню" />}
          </div>
        )}
        <p className="mt-1.5 text-sm text-ink-2">{p.text}</p>
        {p.forecastCents != null && p.budgetCents != null && <p className="text-sm text-muted">Прогноз на конец месяца: <span className="num font-semibold">{fmtMoney(p.forecastCents)}</span> из {fmtMoney(p.budgetCents)}{p.preliminary ? ", предварительно" : ""}.</p>}
        {p.status === "no_plan" && canEdit && <Link href={`/marketing/settings/targets?biz=${m.business}`} className="text-sm font-semibold text-primary">Задать бюджет</Link>}
      </div>

      <div>
        <h3 className="mb-1 font-semibold">Откуда расход</h3>
        <div className="overflow-x-auto"><table className="w-full text-sm"><thead className="text-left text-xs text-muted"><tr><th className="py-1 font-semibold">Источник</th><th className="py-1 text-right font-semibold">Платформа показывает</th><th className="py-1 text-right font-semibold">НДС</th><th className="py-1 text-right font-semibold">Итого</th><th className="py-1 pl-3 font-semibold">Данные</th></tr></thead>
          <tbody className="divide-y divide-line">
            {m.spend.platforms.map((x) => <tr key={x.platform}><td className="py-1.5">{x.label}</td><td className="num py-1.5 text-right">{fmtMoney(x.rawCents)}</td><td className="num py-1.5 text-right">{x.vatIncluded ? "уже внутри" : fmtMoney(x.vatCents)}</td><td className="num py-1.5 text-right font-semibold">{fmtMoney(x.cents)}</td><td className="py-1.5 pl-3 text-muted">{ORIGIN[x.origin]}{x.manualUntil ? ` до ${x.manualUntil.split("-").reverse().join(".")}` : ""}</td></tr>)}
            <tr><td className="py-1.5">Другие расходы на маркетинг</td><td className="num py-1.5 text-right">{fmtMoney(m.spend.otherCents)}</td><td className="py-1.5 text-right text-muted">как в расходах</td><td className="num py-1.5 text-right font-semibold">{fmtMoney(m.spend.otherCents)}</td><td className="py-1.5 pl-3 text-muted">раздел «Деньги → Расходы»</td></tr>
          </tbody></table></div>
        {m.spend.doubleCount.length > 0 && (
          <div role="alert" className="mt-2 space-y-1 rounded-lg border border-warn/40 bg-warn/[0.07] p-3 text-sm">
            <p className="font-semibold">Возможно, расход посчитан дважды</p>
            <p>Эти расходы похожи на счёт самой платформы. Расход рекламы уже есть в таблице выше. Если это счёт платформы, отметьте его, и он уйдёт из «других расходов».</p>
            <ul className="divide-y divide-line">{m.spend.doubleCount.map((d) => <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5"><span>{d.supplier}, {fmtMoney(d.amountCents)}{d.spentOn ? `, ${d.spentOn}` : ""}</span>{canEdit && <PlatformInvoiceButton expenseId={d.id} />}</li>)}</ul>
          </div>
        )}
      </div>

      <div>
        <h3 className="mb-1 font-semibold">Откуда пришли клиенты</h3>
        <div className="overflow-x-auto"><table className="w-full text-sm"><thead className="text-left text-xs text-muted"><tr><th className="py-1 font-semibold">Источник</th><th className="py-1 text-right font-semibold">Заявки</th><th className="py-1 text-right font-semibold">Оплатили</th><th className="py-1 text-right font-semibold">Выручка</th><th className="py-1 text-right font-semibold">Расход</th><th className="py-1 text-right font-semibold">Цена заявки</th></tr></thead>
          <tbody className="divide-y divide-line">{m.sources.map((r) => (
            <tr key={r.key} className={r.key === "unknown" ? "bg-stone-2/50" : undefined}><td className="py-1.5"><span className="font-semibold">{r.label}</span>{r.note && <div className="text-xs text-muted">{r.note}</div>}</td>
              <td className="num py-1.5 text-right">{r.leads}</td><td className="num py-1.5 text-right">{r.paid}</td><td className="num py-1.5 text-right">{fmtMoney(r.revenueCents)}</td><td className="num py-1.5 text-right">{r.spendCents != null ? fmtMoney(r.spendCents) : "—"}</td><td className="num py-1.5 text-right">{r.costPerLeadCents != null ? fmtMoney(r.costPerLeadCents) : "—"}</td></tr>))}
          </tbody></table></div>
      </div>

      <p className="text-sm" role="note"><span className="font-semibold">Конверсии без согласия:</span> {m.consent.share !== null ? `${Math.round(m.consent.share * 100)} %` : "—"} <span className="text-muted">{m.consent.text}</span></p>
      <p className="text-xs text-muted">{m.e3.text}</p>
      {extra}
    </section>
  );
}
