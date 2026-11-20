import Link from "next/link";
import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { db, schema } from "@/lib/db";
import { ymd } from "@/lib/time";
import { fmtMoney } from "@/lib/money";
import { PageHeader, Pill } from "@/components/ui";
import { CloseActions } from "@/components/money/close-actions";
import { closedPeriods, failing, getClose, runChecklist } from "@/lib/reports/close";
import { isMonthKey, monthLabel, shiftMonthKey } from "@/lib/reports/period";

export const dynamic = "force-dynamic";
const eur = (c: number) => fmtMoney(c, { decimals: "always" });
const dt = (d: Date | string) => new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Riga", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(d));

export default async function ClosePage({ searchParams }: { searchParams: Promise<{ period?: string }> }) {
  const [session, sp, flags] = await Promise.all([getSession(), searchParams, loadFeatureFlags()]);
  if (!session || !can(session, "finance.read", { type: "invoice" }) || !flags["money.close"]) notFound();
  const now = new Date();
  const thisMonth = ymd(now).slice(0, 7);
  const period = isMonthKey(sp.period) ? sp.period : shiftMonthKey(thisMonth, -1);
  const owner = can(session, "finance.close");
  const [row, checks, closed] = await Promise.all([getClose(period), runChecklist(period, now), closedPeriods()]);
  const bad = failing(checks);
  const closable = period < thisMonth;
  const [pend] = row ? await db().select({ id: schema.approvals.id }).from(schema.approvals).where(and(eq(schema.approvals.kind, "month.close"), eq(schema.approvals.entityId, row.id), eq(schema.approvals.status, "pending"))) : [];
  const status = row?.status === "closed" ? "closed" : "open";
  const months = Array.from({ length: 12 }, (_, i) => shiftMonthKey(thisMonth, -i));
  const snap = row?.snapshot;
  return (
    <div className="page-wide space-y-5">
      <PageHeader title="Деньги: закрытие месяца" sub="Чек-лист, закрытие через «Решения» и заморозка документов месяца. Автоматически ничего не закрывается." />

      <nav aria-label="Месяц" className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
        {months.map((m) => (
          <Link key={m} href={`/finance/close?period=${m}`} aria-current={m === period ? "page" : undefined}
            className={"inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium " + (m === period ? "border-primary bg-primary/[0.08] text-primary" : "border-line text-muted hover:bg-stone")}>
            {monthLabel(m).split(" ").map((w, i) => (i === 0 ? w.slice(0, 3) : w.slice(2))).join(" ")}{closed.has(m) && <span className="text-xs text-ok-text">закрыт</span>}
          </Link>
        ))}
      </nav>

      <section className="card space-y-3 p-4" aria-labelledby="st-h" data-close-status={status}>
        <div className="flex flex-wrap items-center gap-2"><h2 id="st-h" className="text-lg font-semibold first-letter:uppercase">{monthLabel(period)}</h2>
          <Pill tone={status === "closed" ? "ok" : pend ? "warn" : "neutral"}>{status === "closed" ? "Закрыт" : pend ? "Ждёт вашего решения" : closable ? "Открыт" : "Идёт"}</Pill></div>
        {status === "closed" && row?.closedAt && <p className="text-sm text-muted">Закрыт {dt(row.closedAt)}. Платежи, счета и расходы месяца заморожены: правка и удаление запрещены, исправления вносятся текущим периодом (сторно счёта, возврат платежа).{snap?.forced ? " Закрыт с замечаниями." : ""}</p>}
        {status === "closed" && snap && (
          <dl className="grid grid-cols-2 gap-3 text-sm lg:grid-cols-4">
            <div><dt className="text-xs text-muted">Результат Cash</dt><dd className="num font-semibold">{eur(snap.cash.resultCents)}</dd></div>
            <div><dt className="text-xs text-muted">Результат Accrual</dt><dd className="num font-semibold">{eur(snap.accrual.resultCents)}</dd></div>
            <div><dt className="text-xs text-muted">PVN начисл. / к вычету</dt><dd className="num font-semibold">{eur(snap.vat.outputCents)} / {eur(snap.vat.inputCents)}</dd></div>
            <div><dt className="text-xs text-muted">Непогашенные счета</dt><dd className="num font-semibold">{eur(snap.receivablesCents)}</dd></div>
          </dl>
        )}
        {owner ? <CloseActions period={period} status={status} failing={bad.length} pending={!!pend} closable={closable} /> : <p className="text-sm text-muted">Закрывает и открывает месяц владелец. Вы можете смотреть чек-лист и скачать пакет.</p>}
      </section>

      <section aria-labelledby="ck-h" data-section="checklist">
        <h2 id="ck-h" className="mb-2 text-lg font-semibold">Чек-лист</h2>
        <ul className="card divide-y divide-line">
          {checks.map((c) => (
            <li key={c.key} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3" data-check={c.key} data-ok={c.ok ? "1" : "0"}>
              <Pill tone={c.na ? "neutral" : c.ok ? "ok" : "bad"}>{c.na ? "не подключено" : c.ok ? "ОК" : `нужно: ${c.count}`}</Pill>
              <span className="min-w-0 flex-1 basis-56 text-[15px]">{c.label}{c.note && <span className="block text-xs text-muted">{c.note}</span>}</span>
              {!c.ok && !c.na && c.href && <Link href={c.href} className="text-sm font-semibold text-primary">Открыть</Link>}
            </li>
          ))}
        </ul>
        <p className="mt-1.5 text-xs text-muted">Проверки без ИИ, по данным системы. Список расширяется: сверка с банком появится вместе с импортом выписки.</p>
      </section>

      <section aria-label="Выгрузка" className="card flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3 text-sm">
        <Link className="font-semibold text-primary" href={`/finance/report?period=${period}&mode=accrual`}>Отчёт за месяц</Link>
        {flags["money.reports"] && <a className="font-semibold text-primary" href={`/api/money/package?period=${period}&business=both`}>Пакет для бухгалтера (ZIP)</a>}
        {status !== "closed" && <span className="text-xs text-muted">Месяц не закрыт: пакет будет предварительным.</span>}
      </section>

      {row && row.history.length > 0 && (
        <section aria-labelledby="hist-h" data-section="history">
          <h2 id="hist-h" className="mb-2 text-lg font-semibold">Журнал</h2>
          <ul className="card divide-y divide-line text-sm">
            {[...row.history].reverse().map((h, i) => (
              <li key={i} className="flex flex-wrap items-baseline gap-x-3 px-4 py-2.5"><span className="num w-36 text-xs text-muted">{dt(h.at)}</span><span className="font-semibold">{h.action === "closed" ? (h.forced ? "Закрыт с замечаниями" : "Закрыт") : "Открыт заново"}</span>{h.reason && <span className="min-w-0 flex-1 text-muted">{h.reason}</span>}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
