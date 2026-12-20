import Link from "next/link";
import { t as tl } from "@/i18n";
import { getSession } from "@/lib/auth";
import { getScope } from "@/lib/scope";
import { getSetting } from "@/lib/settings";
import { fillTemplate } from "@/lib/crm/constants";
import { debts, KIND_LABEL, METHOD_LABEL, monthBounds, paymentsInPeriod, revenueCents, shiftMonth, totalsByMethod } from "@/lib/finance";
import { fmtMoney, sumCents } from "@/lib/money";
import { fmtDateTime } from "@/components/ui/datetime";
import { PageHeader, Empty, Pill } from "@/components/ui";
import { DebtReminder } from "@/components/finance/debt-reminder";
import { RemindDebtsButton } from "@/components/today/actions";
import { remindableDebts } from "@/lib/today/owner";
import { PayButton } from "@/components/orders/pay-sheet";
import { ymd } from "@/lib/time";
import { monthRange } from "@/lib/numbers/period";
import { received, altegioUnpaidEstimate } from "@/lib/numbers/revenue";
import { owed as owedFn } from "@/lib/numbers/debt";
import { monthResult } from "@/lib/numbers/month-result";
import { MonthResultView } from "@/components/money/month-result";
import { InfoTip } from "@/components/ui/info-tip";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { numCaption } from "@/lib/numbers/types";
import { monthSummary } from "@/lib/billing/summary";
import { PhoneCollapse } from "@/components/ui/phone-collapse";
import type { Business } from "@/lib/db/schema";

export const dynamic = "force-dynamic";
const eur = (c: number) => fmtMoney(c, { decimals: "always" });
const MONTHS = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь"];

export default async function Finance({ searchParams }: { searchParams: Promise<{ month?: string; method?: string; kind?: string; voided?: string; pay?: string }> }) {
  const [session, scope, sp] = await Promise.all([getSession(), getScope(), searchParams]);
  if (!session || session.role === "viewer") return (
    <div className="mx-auto max-w-xl py-16 text-center"><h1 className="h1">Финансы только для владельца и редактора</h1><p className="sub mt-2">У вашей учётной записи права на просмотр. Попросите владельца расширить доступ.</p></div>
  );
  const biz: Business | undefined = scope === "all" ? undefined : scope;
  const { month, from, to } = monthBounds(sp.month);
  const method = sp.method && sp.method in METHOD_LABEL ? sp.method : undefined;
  const kind = sp.kind && sp.kind in KIND_LABEL ? sp.kind : undefined;
  const showVoided = sp.voided === "1";
  const [all, shownAll, debtRows, rule] = await Promise.all([
    paymentsInPeriod({ from, to, business: biz, includeVoided: true }),
    paymentsInPeriod({ from, to, business: biz, method, kind, includeVoided: true }),
    biz === "polar" ? Promise.resolve([]) : debts(),
    getSetting("rules"),
  ]);
  const shown = showVoided ? shownAll : shownAll.filter((p) => !p.voidedAt);
  const [y, m] = month.split("-").map(Number);
  // Одна функция с панелью «Сегодня» и сводкой: платежи + (Polar) посещённые записи Altegio без платежа, отдельно подписанные.
  const ms = await monthSummary(month, biz);
  // «Получено» = только платёжный журнал. Визиты Altegio без платежа: отдельная строка-оценка, в «Получено» не входят. У каждого числа подпись периода и источника.
  const today = ymd(new Date());
  const bizList: Business[] = biz ? [biz] : ["polar", "homestory"];
  const range = monthRange(month, today, "today");
  const flags = await loadFeatureFlags();
  const v2 = flags["ui.owner_v2"] === true;
  const [recv, altegio, owed, result] = await Promise.all([
    received(bizList, range), altegioUnpaidEstimate(bizList, range), owedFn(bizList, today),
    v2 ? monthResult(session, month, today, new Date(), biz ?? "all") : Promise.resolve(null),
  ]);
  const debtByOrder = new Map(debtRows.map((d) => [d.orderId, d]));
  const revTotal = recv.value ?? 0;
  const revAltegio = altegio.value ?? 0;
  const q = (patch: Record<string, string | undefined>) => {
    const p = new URLSearchParams({ month, ...(method ? { method } : {}), ...(kind ? { kind } : {}), ...(showVoided ? { voided: "1" } : {}), ...patch } as Record<string, string>);
    for (const [k, v] of [...p.entries()]) if (!v) p.delete(k);
    return `?${p.toString()}`;
  };
  const debtTotal = sumCents(debtRows.map((d) => d.debtCents));
  const lateTotal = sumCents(debtRows.filter((d) => d.late).map((d) => d.debtCents));
  const byMethod = totalsByMethod(shown);
  const isOwner = session.role === "owner";
  const remindable = isOwner ? (await remindableDebts(debtRows, new Date())).length : 0;
  const canPay = session.role === "owner" || session.role === "manager";
  const exportBiz = biz ? `&business=${biz}` : "";
  const summary = (
      <section aria-label="Сводка месяца: счета и расходы" data-month-summary>
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2"><h2 className="text-lg font-semibold">Сводка месяца: {MONTHS[m - 1]} {y}</h2>
          <span className="flex gap-3 text-sm font-semibold text-primary"><Link href="/finance/invoices">Счета</Link><Link href="/finance/expenses">Расходы</Link>{isOwner && <Link href="/finance/settings">Настройки</Link>}</span></div>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="card p-4"><div className="text-xs text-muted">Выставлено счетов</div><div className="num mt-1 text-title font-bold sm:text-display">{eur(ms.invoicedCents)}</div><div className="text-xs text-muted">документов: {ms.invoicedCount}</div></div>
          <div className="card p-4"><div className="text-xs text-muted">Оплачено по счетам</div><div className="num mt-1 text-title font-bold sm:text-display">{eur(ms.paidOnInvoicesCents)}</div><div className="text-xs text-muted">ждут оплаты: {eur(ms.outstandingCents)}{ms.overdueCents > 0 ? ` · просрочено ${eur(ms.overdueCents)}` : ""}</div></div>
          <div className="card p-4"><div className="text-xs text-muted">Расходы за месяц</div><div className="num mt-1 text-title font-bold sm:text-display">{eur(ms.expensesCents)}</div><div className="text-xs text-muted">записей: {ms.expensesCount} · в т.ч. НДС {eur(ms.expensesVatCents)}</div></div>
          <div className="card p-4"><div className="text-xs text-muted">Требует внимания</div><div className="mt-1 text-sm">черновиков чеков: <b>{ms.draftCount}</b><br />ждут решения: <b>{ms.needsApprovalCount}</b></div></div>
        </div>
        <p className="mt-2 text-xs text-muted">Счета, платежи и расходы. Прибыль и НДС: «Отчёт», «Закрытие месяца».</p>
      </section>
  );
  return (
    <div className="page-wide space-y-8">
      <PageHeader title={v2 && result ? "Деньги" : "Финансы"} sub={v2 && result ? "Итог месяца: сколько заработали, сколько ушло и кто ещё должен." : "Деньги считаются по журналу платежей: сколько получено и кто должен."} />
      {v2 && result && (
        <>
          <div className="flex items-center gap-1" aria-label="Месяц">
            <Link className="btn-ghost min-h-[44px] px-3" href={q({ month: shiftMonth(month, -1) })} aria-label="Предыдущий месяц">←</Link>
            <span className="w-40 text-center text-sm font-semibold first-letter:uppercase" data-month>{MONTHS[m - 1]} {y}</span>
            <Link className="btn-ghost min-h-[44px] px-3" href={q({ month: shiftMonth(month, 1) })} aria-label="Следующий месяц">→</Link>
          </div>
          <MonthResultView r={result} monthTitle={`${MONTHS[m - 1]} ${y}`} />
        </>
      )}
      {!(v2 && result) && <section aria-label="Итоги" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="card p-4"><div className="text-xs text-muted">Получено за {MONTHS[m - 1]} {y}</div><div className="num mt-1 text-title font-bold sm:text-display">{eur(revTotal)}</div><div className="text-xs text-muted">{numCaption(recv)} · платежей: {all.filter((p) => !p.voidedAt).length}</div>{revAltegio > 0 && <div className="mt-1 text-xs text-muted" data-altegio-estimate>Визиты Polar без внесённой оплаты: {eur(revAltegio)} (оценка по прайсу записи, в «Получено» не входит)</div>}</div>
        {biz !== "polar" && <div className="card p-4"><div className="text-xs text-muted">Должны нам</div><div className="num mt-1 text-title font-bold sm:text-display text-warn-text">{eur(debtTotal)}</div><div className="text-xs text-muted">{numCaption(owed)} · заказов с остатком: {debtRows.length}</div></div>}
        {biz !== "polar" && <div className="card p-4"><div className="text-xs text-muted">Из них заказ уже готов</div><div className={"num mt-1 text-title font-bold sm:text-display " + (lateTotal > 0 ? "text-bad-text" : "")}>{eur(lateTotal)}</div><div className="text-xs text-muted">этап «Готово» и дальше</div></div>}
        <div className="card p-4"><div className="text-xs text-muted">По способам</div><div className="mt-1 space-y-0.5 text-sm">{totalsByMethod(all).length ? totalsByMethod(all).map((t) => <div key={t.method} className="flex flex-wrap justify-between gap-x-2"><span className="text-muted">{t.label}</span><span className="num font-semibold">{eur(t.cents)}</span></div>) : <span className="text-muted">Платежей нет</span>}</div></div>
      </section>}

      {!(v2 && result) && summary}

      {biz !== "polar" && (
        <section aria-labelledby="debt-h" id="debts">
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2"><h2 id="debt-h" className="text-lg font-semibold">{v2 ? `Нам должны ${eur(owed.value ?? 0)} · ${owed.phrase}` : "Должны нам"}</h2>{isOwner && debtRows.length > 0 && <a className="text-sm font-semibold text-primary" href="/api/finance/export?kind=debts">Скачать список должников (CSV)</a>}</div>
          {debtRows.length > 0 && (
            <div className="mb-3 flex flex-wrap items-center gap-3 rounded-xl border border-line bg-white px-4 py-3 text-body" data-debts-strip>
              <span>Должны: <b>{eur(sumCents(debtRows.map((d) => d.debtCents)))}</b> · заказов: <b>{debtRows.length}</b></span>
              {isOwner && remindable > 0 && <RemindDebtsButton n={remindable} className="btn-ghost ml-auto" />}
            </div>
          )}
          {sp.pay === "1" && canPay && debtRows.length > 0 && <p className="mb-3 rounded-xl border border-primary/30 bg-primary/[0.05] px-4 py-3 text-sm">Выберите заказ и нажмите «Принять оплату». Нет в списке: откройте «Заказы».</p>}
          {v2 && <p className="mb-3 text-xs text-muted" data-owed-caption>{numCaption(owed)}</p>}
          {(v2 ? owed.items.length : debtRows.length) === 0 ? <Empty title="Долгов нет" text="Все заказы и счета оплачены полностью." /> : (
            <ul className="card divide-y divide-line">
              {debtRows.map((d) => (
                <li key={d.orderId} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                  <Link href={`/orders/${d.orderId}`} className="min-w-0 flex-1 basis-56 hover:text-primary">
                    <span className="block truncate text-sm font-semibold">№{d.number} {d.name}</span>
                    <span className="block text-xs text-muted">{d.stageLabel}{d.late && <> · <span className="font-semibold text-bad-text">{d.paidCents > 0 ? "заказ готов, не доплачено" : "заказ готов, оплаты нет"}</span></>} · заказу {d.ageDays} {plural(d.ageDays, "день", "дня", "дней")}</span>
                  </Link>
                  <div className="w-40 text-right text-xs text-muted"><div className="num">{fmtMoney(d.paidCents, { decimals: "auto" })} из {fmtMoney(d.totalCents, { decimals: "auto" })}</div>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-stone-2" role="progressbar" aria-label="Оплачено" aria-valuemin={0} aria-valuemax={100} aria-valuenow={d.totalCents > 0 ? Math.round((d.paidCents / d.totalCents) * 100) : 0}><div className="h-full bg-warn" style={{ width: `${d.totalCents > 0 ? Math.min(100, Math.round((d.paidCents / d.totalCents) * 100)) : 0}%` }} /></div></div>
                  <div className="num w-24 text-right text-body font-bold text-warn-text">{eur(d.debtCents)}</div>
                  {canPay && <PayButton orderId={d.orderId} totalCents={d.totalCents} paidCents={d.paidCents} className="btn-primary min-h-[44px] px-3 text-sm" />}
                  <DebtReminder orderId={d.orderId} name={d.name} phone={d.phone} number={d.number}
                    text={fillTemplate(rule.debt.text, { имя: d.name.split(" ")[0], номер: d.number, сумма: eur(d.debtCents) })} />
                </li>
              ))}
              {v2 && owed.items.filter((it) => it.kind === "invoice").map((it) => (
                <li key={it.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3" data-owed-invoice>
                  <Link href={it.href} className="min-w-0 flex-1 basis-56 hover:text-primary">
                    <span className="block truncate text-sm font-semibold">Счёт {it.number} · {it.name}</span>
                    <span className="block text-xs text-muted">{it.dueDate ? `оплатить до ${it.dueDate}` : "срок не указан"}{it.overdue && <> · <span className="font-semibold text-bad-text">просрочен</span></>}</span>
                  </Link>
                  <div className="num w-24 text-right text-body font-bold text-warn-text">{eur(it.debtCents)}</div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <section aria-labelledby="pay-h">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 id="pay-h" className="text-lg font-semibold">Платежи за период</h2>
          {!(v2 && result) && <div className="flex items-center gap-1">
            <Link className="btn-ghost min-h-[44px] px-3" href={q({ month: shiftMonth(month, -1) })} aria-label="Предыдущий месяц">←</Link>
            <span className="w-36 text-center text-sm font-semibold first-letter:uppercase">{MONTHS[m - 1]} {y}</span>
            <Link className="btn-ghost min-h-[44px] px-3" href={q({ month: shiftMonth(month, 1) })} aria-label="Следующий месяц">→</Link>
          </div>}
        </div>
        <PhoneCollapse title={<span className="text-sm font-semibold">Фильтры{method || kind || showVoided ? " (включены)" : ""}</span>} className="mb-3" summaryClassName="rounded-xl border border-line bg-white px-3 lg:hidden">
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm lg:mt-0">
          <span className="text-muted">Способ:</span>
          <Link className={chip(!method)} href={q({ method: undefined })}>Все</Link>
          {Object.entries(METHOD_LABEL).map(([k, l]) => <Link key={k} className={chip(method === k)} href={q({ method: k })}>{l}</Link>)}
          <span className="ml-2 text-muted">Вид:</span>
          <Link className={chip(!kind)} href={q({ kind: undefined })}>Все</Link>
          {Object.entries(KIND_LABEL).map(([k, l]) => <Link key={k} className={chip(kind === k)} href={q({ kind: k })}>{l}</Link>)}
          <Link className={chip(showVoided)} href={q({ voided: showVoided ? "" : "1" })}>Показывать отменённые</Link>
          {isOwner && <a className="ml-auto font-semibold text-primary" href={`/api/finance/export?kind=payments&month=${month}${exportBiz}`}>Скачать платежи за месяц (CSV)</a>}
        </div>
        </PhoneCollapse>
        {shown.length === 0 ? <Empty title="Платежей за период нет" text={biz === "polar" ? tl("numbers.payments.emptyPolar") : biz === undefined ? tl("numbers.payments.emptyAll") : "Платежи появляются, когда вы принимаете оплату в заказе."} /> : (
          <>
            <ul className="card divide-y divide-line">
              {shown.map((p) => (
                <li key={p.id} className={"flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 text-sm " + (p.voidedAt ? "bg-stone/60 text-muted" : "")}>
                  <span className="num w-24 text-xs text-muted sm:w-32">{fmtDateTime(p.paidAt, { year: false })}</span>
                  <span className="min-w-0 flex-1 basis-48">
                    {p.orderId ? <Link className="font-semibold hover:text-primary" href={`/orders/${p.orderId}`}>№{p.orderNumber} {p.name}</Link> : <Link className="font-semibold hover:text-primary" href={`/crm/contacts/${p.contactId}`}>{p.name}</Link>}
                    <span className="block text-xs text-muted">{KIND_LABEL[p.kind] ?? p.kind}, {(METHOD_LABEL[p.method] ?? p.method).toLowerCase()}{p.note && ` · ${p.note}`}{p.voidedAt && ` · отменён: ${p.voidReason}`}</span>
                  </span>
                  {p.voidedAt && <Pill tone="neutral">отменён</Pill>}
                  <span className={"num w-28 text-right font-semibold " + (p.voidedAt ? "line-through" : p.amountCents < 0 ? "text-bad-text" : "")}>{eur(p.amountCents)}</span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-right text-sm text-muted">Итого по выбранным: <span className="num font-semibold text-ink">{eur(revenueCents(shown))}</span>{byMethod.length > 0 && <> ({byMethod.map((t) => `${t.label.toLowerCase()} ${eur(t.cents)}`).join(", ")})</>}</p>
          </>
        )}
      </section>

      {v2 && result && (
        <details className="card p-4" data-accountant>
          <summary className="cursor-pointer text-body font-semibold">Для бухгалтера</summary>
          <div className="mt-4 space-y-4">
            {summary}
            <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm font-semibold text-primary">
              <Link href="/finance/report">Отчёт</Link><Link href="/finance/close">Закрытие месяца</Link><Link href="/finance/bank">Банк</Link>
              <Link href="/finance/invoices">Счета</Link><Link href="/finance/expenses">Расходы</Link>
            </p>
          </div>
        </details>
      )}
    </div>
  );
}

const plural = (n: number, a: string, b: string, c: string) => { const m = n % 100, d = n % 10; return m >= 11 && m <= 14 ? c : d === 1 ? a : d >= 2 && d <= 4 ? b : c; };
const chip = (on: boolean) => "inline-flex min-h-[36px] items-center rounded-full border px-3 py-1 text-small font-medium " + (on ? "border-primary bg-primary/[0.08] text-primary" : "border-line text-muted hover:bg-stone");
