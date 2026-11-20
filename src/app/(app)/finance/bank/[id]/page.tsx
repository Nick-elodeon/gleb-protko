import Link from "next/link";
import { notFound } from "next/navigation";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { getSetting } from "@/lib/settings";
import { NotFound, UserError } from "@/lib/crm/errors";
import { exactPlan, listLines } from "@/lib/bank/service";
import { fmtMoney } from "@/lib/money";
import { PageHeader, Empty, Pill } from "@/components/ui";
import { BankLineActions } from "@/components/money/bank-line-actions";
import { BankStatementActions } from "@/components/money/bank-statement-actions";

export const dynamic = "force-dynamic";
const eur = (c: number) => fmtMoney(c, { decimals: "always" });
const dmy = (d: string | null) => (d ? d.split("-").reverse().join(".") : "—");
const chip = (on: boolean) => "inline-flex min-h-[36px] items-center rounded-full border px-3 py-1 text-[13px] font-medium " + (on ? "border-primary bg-primary/[0.08] text-primary" : "border-line text-muted hover:bg-stone");
const STATE: Record<string, string> = { open: "Разобрать", matched: "Сопоставлено", ignored: "Не относится", all: "Все" };

export default async function StatementPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ state?: string; dir?: string; page?: string }> }) {
  const [{ id }, sp, session] = await Promise.all([params, searchParams, getSession()]);
  if (!session || !can(session, "finance.read", { type: "bank_statement" }) || !(await loadFeatureFlags())["money.bank"]) notFound();
  const canWrite = can(session, "finance.write", { type: "bank_statement" });
  const state = (sp.state && sp.state in STATE ? sp.state : "open") as "open" | "matched" | "ignored" | "all";
  const dir = sp.dir === "in" || sp.dir === "out" ? sp.dir : undefined;
  let data;
  try { data = await listLines(session, id, { state, dir, page: Number(sp.page) || 1 }); } catch (e) { if (e instanceof NotFound || e instanceof UserError) notFound(); throw e; }
  const { statement: st, lines, total, page, pages } = data;
  const [cats, plan] = await Promise.all([getSetting("money.expenseCategories"), canWrite ? exactPlan(session, id) : Promise.resolve({ count: 0, cents: 0, items: [] })]);
  const href = (patch: Record<string, string | undefined>) => {
    const p = new URLSearchParams({ state, ...(dir ? { dir } : {}), ...patch } as Record<string, string>);
    for (const [k, v] of [...p.entries()]) if (!v) p.delete(k);
    return `/finance/bank/${id}?${p.toString()}`;
  };
  const done = st.total ? Math.round(((st.matched + st.ignored) / st.total) * 100) : 100;
  return (
    <div className="page-wide space-y-5">
      <PageHeader back={{ href: "/finance/bank", label: "Банк" }} title={`Выписка ${dmy(st.periodFrom)} – ${dmy(st.periodTo)}`}
        sub={<>{st.format === "camt053" ? "camt.053" : "CSV"} · {st.business ? (st.business === "polar" ? "Polar" : "HomeStory") : "общий счёт"}{st.accountIban ? ` · ${st.accountIban.slice(0, 4)}…${st.accountIban.slice(-4)}` : ""} · {st.fileName}</>} />
      <section className="card space-y-3 p-4" aria-label="Прогресс сопоставления">
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm"><span>Сопоставлено: <b>{st.matched}</b></span><span>Осталось: <b>{st.open}</b></span><span className="text-muted">не относится к бизнесу: {st.ignored} · всего {st.total}</span>
          {st.openingCents !== null && st.closingCents !== null && <span className="ml-auto text-muted">остаток {eur(st.openingCents)} → {eur(st.closingCents)}</span>}</div>
        <div className="h-2 overflow-hidden rounded-full bg-stone-2" role="progressbar" aria-label="Разобрано" aria-valuemin={0} aria-valuemax={100} aria-valuenow={done}><div className="h-full bg-ok" style={{ width: `${done}%` }} /></div>
        {canWrite && <BankStatementActions id={id} exactCount={plan.count} exactCents={plan.cents} canDelete={st.matched === 0} />}
      </section>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {Object.entries(STATE).map(([k, l]) => <Link key={k} className={chip(state === k)} href={href({ state: k, page: undefined })}>{l}</Link>)}
        <span className="ml-2 text-muted">Тип:</span>
        <Link className={chip(!dir)} href={href({ dir: undefined, page: undefined })}>Все</Link><Link className={chip(dir === "in")} href={href({ dir: "in", page: undefined })}>Поступления</Link><Link className={chip(dir === "out")} href={href({ dir: "out", page: undefined })}>Списания</Link>
      </div>
      {lines.length === 0 ? <Empty title={state === "open" ? "Разбирать нечего" : "Строк нет"} text={state === "open" ? "Все строки этой выписки сопоставлены или помечены." : "По выбранному фильтру строк нет."} /> : (
        <ul className="card divide-y divide-line" data-bank-lines>
          {lines.map((l) => (
            <li key={l.id} className="space-y-2 px-4 py-3" data-line={l.id}>
              <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                <span className="num w-24 text-xs text-muted">{dmy(l.bookedOn)}</span>
                <span className="min-w-0 flex-1 basis-48"><span className="block truncate text-sm font-semibold">{l.counterparty || "Контрагент не указан"}</span>
                  <span className="line-clamp-2 break-words text-xs text-muted">{l.purpose || "Без назначения"}{l.reference ? ` · реф. ${l.reference}` : ""}</span></span>
                {l.status === "matched" && <Pill tone="ok">Сопоставлено</Pill>}{l.status === "ignored" && <Pill tone="neutral">Не относится к бизнесу</Pill>}
                <span className={"num w-28 text-right text-[16px] font-bold " + (l.amountCents < 0 ? "text-bad-text" : "")}>{l.amountCents < 0 ? "−" : "+"}{fmtMoney(Math.abs(l.amountCents), { decimals: "always" })}{l.currency !== "EUR" ? ` ${l.currency}` : ""}</span>
              </div>
              {l.target && <p className="text-sm">→ <Link className="font-semibold text-primary" href={l.target.href}>{l.target.label}</Link></p>}
              {l.status === "ignored" && l.ignoredReason && <p className="text-xs text-muted">{l.ignoredReason}</p>}
              <BankLineActions lineId={l.id} incoming={l.amountCents > 0} status={l.status} foreign={l.currency !== "EUR"} amountCents={l.amountCents} canWrite={canWrite}
                suggestions={l.suggestions.map((s) => ({ type: s.type, id: s.id, label: s.label, confidence: s.confidence, reasons: s.reasons, remainingCents: s.remainingCents, applicable: s.applicable, note: s.note }))}
                category={l.category} categories={cats.map((c) => ({ key: c.key, label: c.label }))} />
            </li>
          ))}
        </ul>
      )}
      {pages > 1 && (
        <nav className="flex items-center justify-center gap-2 text-sm" aria-label="Страницы">
          {page > 1 && <Link className="btn-ghost min-h-[44px] px-3" href={href({ page: String(page - 1) })}>← Назад</Link>}
          <span className="text-muted">Страница {page} из {pages} · строк: {total}</span>
          {page < pages && <Link className="btn-ghost min-h-[44px] px-3" href={href({ page: String(page + 1) })}>Дальше →</Link>}
        </nav>
      )}
    </div>
  );
}
