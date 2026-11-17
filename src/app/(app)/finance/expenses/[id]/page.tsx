import { notFound } from "next/navigation";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { getSetting } from "@/lib/settings";
import { getExpense, receiptOf } from "@/lib/billing/expenses";
import { isUuid } from "@/lib/billing/service";
import { NotFound } from "@/lib/crm/errors";
import { aiReady } from "@/lib/ai";
import { fmtMoney } from "@/lib/money";
import { ymd } from "@/lib/time";
import { PageHeader, Pill } from "@/components/ui";
import { ExpenseForm } from "@/components/money/expense-form";
import { ExpenseVoid } from "@/components/money/expense-void";
import { loadFeatureFlags } from "@/lib/auth/flags";
import type { Business } from "@/lib/db/schema";

export const dynamic = "force-dynamic";
const cents = (c: number) => (c ? String(c / 100).replace(".", ",") : "");

export default async function ExpensePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const session = await getSession();
  let e;
  try { e = await getExpense(id); } catch (x) { if (x instanceof NotFound) notFound(); throw x; }
  if (!session || !can(session, "finance.read", { business: e.business, type: "expense" }) || !(await loadFeatureFlags())["money.expenses"]) notFound();
  const canWrite = can(session, "finance.write", { business: e.business, type: "expense" });
  const [cats, r, ai] = await Promise.all([getSetting("money.expenseCategories"), receiptOf(id), aiReady()]);
  const receiptUrl = r ? `/api/attachments/${r.att.id}` : null;
  const editable = e.status === "draft" || e.status === "needs_approval";
  if (editable && canWrite) {
    return (
      <div className="page-wide">
        <PageHeader back={{ href: "/finance/expenses", label: "Расходы" }} title={e.status === "draft" ? "Расход по чеку" : "Расход ждёт решения"} sub={e.status === "needs_approval" ? "Сумма выше порога: решает владелец в «Решениях». Поля можно поправить и записать заново." : undefined} />
        <ExpenseForm categories={cats} aiReady={ai} businesses={session.businesses.filter((b) => !e.business || b === e.business) as Business[]}
          initial={{ id: e.id, business: e.business, spentOn: e.spentOn ?? ymd(new Date()), amount: cents(Math.abs(e.amountCents)), vat: cents(Math.abs(e.vatCents)), correction: e.amountCents < 0, supplier: e.supplier, category: e.category, method: e.method, note: e.note, suggestion: e.suggestion, receiptUrl, receiptIsImage: !!r?.asset.mime.startsWith("image/") }} />
      </div>
    );
  }
  return (
    <div className="page-wide space-y-4">
      <PageHeader back={{ href: "/finance/expenses", label: "Расходы" }} title={e.supplier || "Расход"} sub={<Pill tone={e.status === "confirmed" ? "ok" : "bad"}>{e.status === "confirmed" ? "Записан" : e.status === "void" ? "Аннулирован" : e.status === "rejected" ? "Отклонён" : e.status}</Pill>} />
      <dl className="card grid gap-3 p-4 text-sm sm:grid-cols-2">
        <div><dt className="text-muted">Дата</dt><dd>{e.spentOn?.split("-").reverse().join(".") ?? "—"}</dd></div>
        <div><dt className="text-muted">Сумма</dt><dd className="num font-semibold">{fmtMoney(e.amountCents, { decimals: "always" })} (PVN {fmtMoney(e.vatCents, { decimals: "always" })})</dd></div>
        <div><dt className="text-muted">Категория</dt><dd>{cats.find((c) => c.key === e.category)?.label ?? e.category}</dd></div>
        <div><dt className="text-muted">Заметка</dt><dd>{e.note || "—"}</dd></div>
        {e.voidReason && <div><dt className="text-muted">Причина</dt><dd>{e.voidReason}</dd></div>}
      </dl>
      {receiptUrl && <a className="font-semibold text-primary" href={receiptUrl} target="_blank" rel="noreferrer">Открыть файл чека</a>}
      {canWrite && e.status === "confirmed" && <ExpenseVoid id={e.id} />}
    </div>
  );
}
