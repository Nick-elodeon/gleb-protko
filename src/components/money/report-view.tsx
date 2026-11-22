import Link from "next/link";
import { fmtMoney } from "@/lib/money";
import type { DocRef, Line, PnlComparison } from "@/lib/reports/pnl";
import { numCaption, type Num } from "@/lib/numbers/types";
import type { Owed } from "@/lib/numbers/debt";
import { InfoTip } from "@/components/ui/info-tip";
import { noSourceHref, type RevenueSources } from "@/lib/numbers/revenue";
import type { Business } from "@/lib/db/schema";
import { t as tl } from "@/i18n";

const eur = (c: number) => fmtMoney(c, { decimals: "always" });
const signed = (c: number) => `${c > 0 ? "+" : ""}${eur(c)}`;
const dmy = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
export const DRILL_LIMIT = 200;

function Docs({ docs }: { docs: (DocRef & { dueDate?: string | null; overdue?: boolean })[] }) {
  const shown = docs.slice(0, DRILL_LIMIT);
  return (
    <ul className="divide-y divide-line border-t border-line bg-stone/40 text-sm" data-drill>
      {shown.map((d) => (
        <li key={`${d.kind}:${d.id}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-2">
          <span className="num w-20 shrink-0 text-xs text-muted">{dmy(d.date)}</span>
          <span className="min-w-0 flex-1 basis-40">
            <Link href={d.href} className="font-semibold hover:text-primary">{d.label}</Link>
            <span className="block truncate text-xs text-muted">{[d.party, d.note, d.dueDate ? `оплатить до ${dmy(d.dueDate)}${d.overdue ? " · просрочен" : ""}` : ""].filter(Boolean).join(" · ")}</span>
          </span>
          <span className="num text-right font-semibold">{eur(d.cents)}{d.grossCents !== d.cents && <span className="block text-xs font-normal text-muted">документ {eur(d.grossCents)}</span>}</span>
        </li>
      ))}
      {docs.length > shown.length && <li className="px-4 py-2 text-xs text-muted">Показаны первые {shown.length} из {docs.length}. Полный список: «Документы CSV».</li>}
    </ul>
  );
}

/** One line of the report: a number you can open down to the documents (`<details>`, no script). */
export function LineRow({ line, prev, tone }: { line: Line; prev?: number; tone?: "revenue" | "expense" }) {
  const d = prev === undefined ? null : line.cents - prev;
  return (
    <li>
      <details className="group">
        <summary className="flex min-h-[48px] cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-0.5 px-4 py-2.5 hover:bg-stone/50">
          <span className="min-w-0 flex-1 basis-44 text-body"><span className="mr-1.5 inline-block text-muted transition-transform group-open:rotate-90" aria-hidden>›</span>{line.label}
            <span className="ml-2 text-xs text-muted">{line.docs.length} {line.docs.length === 1 ? "документ" : "док."}</span>
            {d !== null && <span className="block text-xs text-muted">прошлый период {eur(prev!)} · {signed(d)}</span>}</span>
          <span className={"num text-right text-body font-semibold " + (tone === "expense" ? "" : "")}>{eur(line.cents)}</span>
        </summary>
        <Docs docs={line.docs} />
      </details>
    </li>
  );
}

function Total({ label, cents, prev, strong }: { label: string; cents: number; prev?: number; strong?: boolean }) {
  return (
    <div className={"flex flex-wrap items-baseline gap-x-3 px-4 py-2.5 " + (strong ? "bg-stone" : "")}>
      <span className={"min-w-0 flex-1 basis-44 " + (strong ? "text-body font-bold" : "text-body font-semibold")}>{label}
        {prev !== undefined && <span className="block text-xs font-normal text-muted">прошлый период {eur(prev)} · {signed(cents - prev)}</span>}</span>
      <span className={"num text-right " + (strong ? "text-title font-bold" : "text-body font-bold") + (strong && cents < 0 ? " text-bad-text" : "")} data-total>{eur(cents)}</span>
    </div>
  );
}

/** Numbers the report prints beside the P&L with their own period and source: ad spend of the cabinets (not in the P&L yet) and the Altegio estimate (not in the revenue). */
export type ReportNotes = {
  period: string; adSpend: Num | null; altegio: Num | null; /** `ui.owner_v2`: owner words and ONE «Нам должны» (same function as «Сегодня»). */ v2?: boolean; owed?: Owed | null;
  /** Is there any source of revenue (payments, paid invoices or orders, Altegio). None and the revenue is 0 → no «result» with a minus, a note instead. */
  revenueSource?: RevenueSources; noSourceBiz?: Business[];
};

/** No revenue source at all and nothing in the revenue: the result is not a real number (it would be «minus = only the expenses»). */
export const noRevenueData = (r: PnlComparison["current"], notes?: ReportNotes): boolean => !!notes?.revenueSource && !notes.revenueSource.any && r.revenue.totalCents === 0;

export function NoRevenueNote({ biz }: { biz: Business[] }) {
  const polar = biz.includes("polar");
  return (
    <p className="rounded-xl border border-warn/30 bg-warn/[0.06] px-4 py-3 text-sm" data-no-revenue>
      {tl("numbers.report.noSource", { altegio: polar ? tl("numbers.report.noSourceAltegio") : "" })}{" "}
      <Link className="font-semibold text-primary" href={noSourceHref(biz)}>{(polar ? tl("numbers.revenue.noSourceLink") : tl("numbers.revenue.noSourceLinkHs"))}</Link>
    </p>
  );
}

export function ReportBody({ cmp, notes }: { cmp: PnlComparison; notes?: ReportNotes }) {
  const { current: r, previous: p } = cmp;
  const prevLine = (side: "revenue" | "expenses", key: string) => p[side].lines.find((l) => l.key === key)?.cents ?? 0;
  const orphan = (side: "revenue" | "expenses") => p[side].lines.filter((l) => !r[side].lines.some((x) => x.key === l.key));
  return (
    <div className="space-y-6">
      <section aria-labelledby="rev-h" data-section="revenue">
        <h2 id="rev-h" className="mb-2 text-lg font-semibold">Выручка</h2>
        <div className="card overflow-hidden">
          {r.revenue.lines.length === 0 && orphan("revenue").length === 0 ? <p className="px-4 py-4 text-sm text-muted">За период выручки нет.</p> : (
            <ul className="divide-y divide-line">
              {r.revenue.lines.map((l) => <LineRow key={l.key} line={l} prev={prevLine("revenue", l.key)} />)}
              {orphan("revenue").map((l) => <LineRow key={`p-${l.key}`} line={{ ...l, cents: 0, docs: [] }} prev={l.cents} />)}
            </ul>
          )}
          <div className="border-t border-line"><Total label="Итого выручка" cents={r.revenue.totalCents} prev={p.revenue.totalCents} /></div>
        </div>
        <p className="mt-1.5 text-xs text-muted" data-revenue-caption>{notes ? `${notes.period} · ` : ""}платежи в журнале, {notes?.v2 ? "без НДС там, где есть счёт" : "без PVN там, где есть счёт"}. Визиты Polar без внесённой оплаты сюда не входят{notes?.altegio && (notes.altegio.value ?? 0) > 0 ? `: ${eur(notes.altegio.value ?? 0)} (оценка по прайсу записи)` : ""}. Без счёта ({notes?.v2 ? "НДС" : "PVN"} не выделен): {eur(r.revenue.withoutVatSplitCents)}.{r.mode === "cash" && r.vatInPaymentsCents !== 0 && <> {notes?.v2 ? "НДС" : "PVN"} внутри платежей по счетам: {eur(r.vatInPaymentsCents)} (в выручку не входит).</>}</p>
      </section>

      <section aria-labelledby="exp-h" data-section="expenses">
        <h2 id="exp-h" className="mb-2 text-lg font-semibold">Расходы</h2>
        <div className="card overflow-hidden">
          {r.expenses.lines.length === 0 && orphan("expenses").length === 0 ? <p className="px-4 py-4 text-sm text-muted">Подтверждённых расходов за период нет.</p> : (
            <ul className="divide-y divide-line">
              {r.expenses.lines.map((l) => <LineRow key={l.key} line={l} prev={prevLine("expenses", l.key)} tone="expense" />)}
              {orphan("expenses").map((l) => <LineRow key={`p-${l.key}`} line={{ ...l, cents: 0, docs: [] }} prev={l.cents} tone="expense" />)}
            </ul>
          )}
          <div className="border-t border-line"><Total label="Итого расходы" cents={r.expenses.totalCents} prev={p.expenses.totalCents} /></div>
        </div>
        <p className="mt-1.5 text-xs text-muted">{notes?.v2 ? "Подтверждённые расходы по дате расхода, без НДС: он вынесен в раздел «Для бухгалтера» ниже. Если компания не плательщик НДС, входной НДС остаётся расходом: уточните у бухгалтера." : "Подтверждённые расходы по дате расхода, без PVN: PVN вынесен в раздел ниже. Если компания не плательщик PVN, входной PVN остаётся расходом: уточните у бухгалтера."}</p>
        {r.sharedExpenses && (
          <details className="card mt-2 overflow-hidden"><summary className="flex min-h-[44px] cursor-pointer list-none items-center justify-between gap-3 px-4 py-2.5 text-sm"><span>Общие расходы без бизнеса (в этот вид не входят): {r.sharedExpenses.docs.length}</span><span className="num font-semibold">{eur(r.sharedExpenses.cents)}</span></summary><Docs docs={r.sharedExpenses.docs} /></details>
        )}
      </section>

      <section aria-labelledby="res-h" data-section="result">
        <h2 id="res-h" className="sr-only">Результат</h2>
        {noRevenueData(r, notes) ? (
          <div className="space-y-2">
            <NoRevenueNote biz={notes?.noSourceBiz ?? []} />
            <div className="card overflow-hidden"><div className="flex flex-wrap items-baseline gap-x-3 bg-stone px-4 py-2.5"><span className="min-w-0 flex-1 basis-44 text-body font-bold">{tl("numbers.report.resultNoData")}</span><span className="num text-right text-title font-bold" data-total>—</span></div></div>
          </div>
        ) : <div className="card overflow-hidden"><Total strong label="Результат (выручка − расходы)" cents={r.resultCents} prev={p.resultCents} /></div>}
        {notes?.adSpend && <p className="mt-1.5 text-xs text-muted" data-ad-note>{r.expenses.adsCents > 0 ? `Реклама Meta и Google уже в расходах: ${eur(r.expenses.adsCents)}${r.ads.vatAssumed ? " (с НДС: он не возвращается, допущение)" : ""}. ` : ""}За период кабинеты насчитали {eur(notes.adSpend.value ?? 0)} ({numCaption(notes.adSpend)}). Кабинет и счёт платформы за один месяц не складываются: берётся один из них.</p>}
      </section>

      <section aria-labelledby="vat-h" data-section="vat">
        <h2 id="vat-h" className="mb-1 text-lg font-semibold">{notes?.v2 ? "НДС (PVN)" : "PVN"} <span className="text-sm font-normal text-muted">ориентир для бухгалтера</span>{notes?.v2 && <InfoTip id="term.pvn" />}</h2>
        <p className="mb-2 text-xs text-muted">Это не декларация: ставки и вычет проверяет бухгалтер.{r.mode === "cash" ? ` ${tl("numbers.report.vatCashNote")}` : ""}</p>
        <div className="card overflow-hidden">
          <ul className="divide-y divide-line">
            <li><details className="group"><summary className="flex min-h-[48px] cursor-pointer list-none flex-wrap items-center gap-x-3 px-4 py-2.5 hover:bg-stone/50"><span className="min-w-0 flex-1 basis-44 text-body"><span className="mr-1.5 inline-block text-muted transition-transform group-open:rotate-90" aria-hidden>›</span>{notes?.v2 ? "НДС с продаж" : "PVN начисленный"} (счета и сторно){notes?.v2 && <InfoTip id="term.vatOutput" />}
              <span className="block text-xs text-muted">{r.vat.outputRates.map((x) => `${x.rate} %: основа ${eur(x.baseCents)}, PVN ${eur(x.vatCents)}`).join(" · ") || "документов нет"}</span></span><span className="num text-right text-body font-semibold">{eur(r.vat.outputCents)}</span></summary><Docs docs={r.vat.outputDocs} /></details></li>
            <li><details className="group"><summary className="flex min-h-[48px] cursor-pointer list-none flex-wrap items-center gap-x-3 px-4 py-2.5 hover:bg-stone/50"><span className="min-w-0 flex-1 basis-44 text-body"><span className="mr-1.5 inline-block text-muted transition-transform group-open:rotate-90" aria-hidden>›</span>{notes?.v2 ? "НДС с покупок, можно вычесть" : "PVN к вычету"} (расходы){notes?.v2 && <InfoTip id="term.vatInput" />}
              <span className="block text-xs text-muted">ставка по расходам расчётная{r.vat.inputRates.length ? `: ${r.vat.inputRates.map((x) => `${x.rate} %: PVN ${eur(x.vatCents)}`).join(" · ")}` : ""}</span></span><span className="num text-right text-body font-semibold">{eur(r.vat.inputCents)}</span></summary><Docs docs={r.vat.inputDocs} /></details></li>
          </ul>
          <div className="border-t border-line"><Total label="Разница (начисленный − к вычету)" cents={r.vat.balanceCents} prev={p.vat.balanceCents} /></div>
        </div>
      </section>

      <section aria-labelledby="ar-h" data-section="receivables">
        {notes?.v2 && notes.owed && notes.owed.value != null ? (
          <>
            <h2 id="ar-h" className="mb-2 text-lg font-semibold">Нам должны <InfoTip id="num.owed" /></h2>
            <div className="card px-4 py-3" data-owed>
              <div className="num text-display" data-total>{eur(notes.owed.value)}{notes.owed.lateCents > 0 && <span className="ml-2 block text-small font-normal text-muted sm:inline">из них просрочено {eur(notes.owed.lateCents)}</span>}</div>
              <div className="text-small text-muted">{numCaption(notes.owed)}</div>
            </div>
            <details className="card mt-2 overflow-hidden">
              <summary className="flex min-h-[48px] cursor-pointer list-none items-center gap-2 px-4 py-2.5 text-sm">Выставленные счета без оплаты: {r.receivables.docs.length} на {eur(r.receivables.totalCents)}<InfoTip text="Только выставленные счета обоих бизнесов. В «Нам должны» к ним добавлены заказы без счёта, а счёт к заказу не считается дважды." /></summary>
              {r.receivables.docs.length ? <Docs docs={r.receivables.docs} /> : <p className="border-t border-line px-4 py-3 text-sm text-muted">Все выставленные счета оплачены.</p>}
            </details>
          </>
        ) : (
          <>
        <h2 id="ar-h" className="mb-2 text-lg font-semibold">Дебиторка и непогашенные счета <span className="text-sm font-normal text-muted">на {dmy(r.receivables.asOf)}</span></h2>
        <div className="card overflow-hidden">
          <details className="group" open={r.receivables.docs.length > 0 && r.receivables.docs.length <= 8}>
            <summary className="flex min-h-[48px] cursor-pointer list-none flex-wrap items-center gap-x-3 px-4 py-2.5 hover:bg-stone/50"><span className="min-w-0 flex-1 basis-44 text-body"><span className="mr-1.5 inline-block text-muted transition-transform group-open:rotate-90" aria-hidden>›</span>Не оплачено клиентами
              <span className="block text-xs text-muted">счетов: {r.receivables.docs.length} · просрочено {eur(r.receivables.overdueCents)} · прошлый период {eur(p.receivables.totalCents)}</span></span><span className="num text-right text-body font-bold" data-total>{eur(r.receivables.totalCents)}</span></summary>
            {r.receivables.docs.length ? <Docs docs={r.receivables.docs} /> : <p className="border-t border-line px-4 py-3 text-sm text-muted">Все выставленные счета оплачены.</p>}
          </details>
        </div>
        <p className="mt-1.5 text-xs text-muted" data-receivables-caption>Счета обоих бизнесов, с PVN, на {dmy(r.receivables.asOf)}: оплаты и сторно учтены на конец периода. Это список счетов; «Нам должны» (то же число, что на «Сегодня») считает заказы и счета без заказа, без повторов.</p>
          </>
        )}
      </section>
    </div>
  );
}
