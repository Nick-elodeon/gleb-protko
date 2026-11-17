import Link from "next/link";
import { notFound } from "next/navigation";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { getScope } from "@/lib/scope";
import { discrepancies, listStatements } from "@/lib/bank/service";
import { fmtMoney } from "@/lib/money";
import { PageHeader, Empty, Pill } from "@/components/ui";
import { BankUpload } from "@/components/money/bank-upload";
import type { Business } from "@/lib/db/schema";

export const dynamic = "force-dynamic";
const eur = (c: number) => fmtMoney(c, { decimals: "always" });
const dmy = (d: string | null) => (d ? d.split("-").reverse().join(".") : "—");
const BIZ: Record<string, string> = { polar: "Polar", homestory: "HomeStory" };

export default async function BankPage() {
  const [session, scope] = await Promise.all([getSession(), getScope()]);
  const biz: Business | undefined = scope === "all" ? undefined : scope;
  if (!session || !can(session, "finance.read", { business: biz, type: "bank_statement" }) || !(await loadFeatureFlags())["money.bank"]) notFound();
  const canWrite = can(session, "finance.write", { business: biz, type: "bank_statement" });
  const [rows, d] = await Promise.all([listStatements(session, biz), discrepancies(session, biz)]);
  const totalLines = rows.reduce((a, r) => a + r.total, 0), openLines = rows.reduce((a, r) => a + r.open, 0), matchedLines = rows.reduce((a, r) => a + r.matched, 0);
  return (
    <div className="page-wide space-y-6">
      <PageHeader title="Банк" sub="Выписка из банка: сопоставьте поступления со счетами и списания с расходами. Всё применяется только вашим нажатием." />
      {canWrite ? <BankUpload businesses={session.businesses as ("polar" | "homestory")[]} /> : <p className="rounded-xl border border-line bg-white px-4 py-3 text-sm text-muted">У вашей учётной записи права на просмотр: загружать выписки и сопоставлять строки может владелец или менеджер с доступом к финансам.</p>}

      {rows.length > 0 && (
        <section aria-label="Сводка расхождений" data-bank-discrepancies>
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2"><h2 className="text-lg font-semibold">Расхождения</h2>
            <span className="text-sm text-muted">сопоставлено {matchedLines} из {totalLines} · осталось разобрать {openLines}</span></div>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="card p-4"><div className="text-xs text-muted">Поступления без пары</div><div className="num mt-1 text-[19px] font-bold sm:text-[24px]">{eur(d.openIncoming.cents)}</div><div className="text-xs text-muted">строк: {d.openIncoming.count}</div></div>
            <div className="card p-4"><div className="text-xs text-muted">Списания без расхода</div><div className="num mt-1 text-[19px] font-bold sm:text-[24px]">{eur(d.openOutgoing.cents)}</div><div className="text-xs text-muted">строк: {d.openOutgoing.count}{d.foreignOpen ? ` · не в евро: ${d.foreignOpen}` : ""}</div></div>
            <div className="card p-4"><div className="text-xs text-muted">Оплаты вручную, которых нет в выписке</div><div className="num mt-1 text-[19px] font-bold sm:text-[24px]">{eur(d.manualPaymentsNoLine.cents)}</div><div className="text-xs text-muted">платежей по счетам (перевод): {d.manualPaymentsNoLine.count}</div></div>
            <div className="card p-4"><div className="text-xs text-muted">Расходы переводом, которых нет в выписке</div><div className="num mt-1 text-[19px] font-bold sm:text-[24px]">{eur(d.expensesNoLine.cents)}</div><div className="text-xs text-muted">записей: {d.expensesNoLine.count}</div></div>
          </div>
          <p className="mt-2 text-xs text-muted">Два правых блока считаются за период загруженных выписок ({dmy(d.periodFrom)} – {dmy(d.periodTo)}): это записанные в системе деньги, для которых в выписке нет строки.</p>
        </section>
      )}

      <section aria-label="Загруженные выписки">
        <h2 className="mb-3 text-lg font-semibold">Выписки по периодам</h2>
        {rows.length === 0 ? <Empty title="Выписок пока нет" text={canWrite ? "Загрузите файл camt.053 или CSV из интернет-банка: система предложит, каким счетам и расходам соответствуют строки." : "Выписок пока нет."} /> : (
          <ul className="card divide-y divide-line">
            {rows.map((r) => {
              const done = r.total ? Math.round(((r.matched + r.ignored) / r.total) * 100) : 100;
              return (
                <li key={r.id}><Link href={`/finance/bank/${r.id}`} className="block px-4 py-3 hover:bg-stone/50">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="num text-sm font-semibold">{dmy(r.periodFrom)} – {dmy(r.periodTo)}</span>
                    <Pill tone="neutral">{r.format === "camt053" ? "camt.053" : "CSV"}</Pill>
                    <span className="text-xs text-muted">{r.business ? BIZ[r.business] : "общий счёт"}{r.accountIban ? ` · ${r.accountIban.slice(0, 4)}…${r.accountIban.slice(-4)}` : ""}</span>
                    <span className="ml-auto text-sm">{r.open === 0 ? <Pill tone="ok">Всё разобрано</Pill> : <span>осталось <b>{r.open}</b> из {r.total}</span>}</span>
                  </div>
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-stone-2" role="progressbar" aria-label="Разобрано" aria-valuemin={0} aria-valuemax={100} aria-valuenow={done}><div className="h-full bg-ok" style={{ width: `${done}%` }} /></div>
                  <p className="mt-1 text-xs text-muted">сопоставлено {r.matched} · не относится к бизнесу {r.ignored} · {r.fileName}{r.duplicateCount ? ` · повторов пропущено: ${r.duplicateCount}` : ""}</p>
                </Link></li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
