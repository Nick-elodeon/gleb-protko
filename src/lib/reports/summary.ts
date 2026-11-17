/** One table of the P&L for files (CSV and PDF): the same rows for both methods side by side. Pure. */
import type { PnlReport } from "./pnl";

export type SummaryRow = { section: string; label: string; cash: number | null; accrual: number | null; style: "head" | "line" | "total" | "info" };

const union = (a: { key: string; label: string }[], b: { key: string; label: string }[]) => {
  const m = new Map<string, string>();
  for (const x of [...a, ...b]) if (!m.has(x.key)) m.set(x.key, x.label);
  return [...m.entries()].map(([key, label]) => ({ key, label }));
};

export function summaryRows(cash: PnlReport, accrual: PnlReport): SummaryRow[] {
  const rows: SummaryRow[] = [];
  const val = (r: PnlReport, side: "revenue" | "expenses", key: string) => r[side].lines.find((l) => l.key === key)?.cents ?? 0;
  rows.push({ section: "Выручка", label: "Выручка (без PVN, где есть счёт)", cash: null, accrual: null, style: "head" });
  for (const l of union(cash.revenue.lines, accrual.revenue.lines)) rows.push({ section: "Выручка", label: l.label, cash: val(cash, "revenue", l.key), accrual: val(accrual, "revenue", l.key), style: "line" });
  rows.push({ section: "Выручка", label: "Итого выручка", cash: cash.revenue.totalCents, accrual: accrual.revenue.totalCents, style: "total" });
  rows.push({ section: "Выручка", label: "из них без счёта (PVN не выделен)", cash: cash.revenue.withoutVatSplitCents, accrual: accrual.revenue.withoutVatSplitCents, style: "info" });
  rows.push({ section: "Расходы", label: "Расходы (без PVN)", cash: null, accrual: null, style: "head" });
  for (const l of union(cash.expenses.lines, accrual.expenses.lines)) rows.push({ section: "Расходы", label: l.label, cash: val(cash, "expenses", l.key), accrual: val(accrual, "expenses", l.key), style: "line" });
  rows.push({ section: "Расходы", label: "Итого расходы", cash: cash.expenses.totalCents, accrual: accrual.expenses.totalCents, style: "total" });
  if (cash.sharedExpenses || accrual.sharedExpenses) rows.push({ section: "Расходы", label: "Общие расходы без бизнеса (не включены)", cash: cash.sharedExpenses?.cents ?? 0, accrual: accrual.sharedExpenses?.cents ?? 0, style: "info" });
  rows.push({ section: "Результат", label: "Результат (выручка − расходы)", cash: cash.resultCents, accrual: accrual.resultCents, style: "total" });
  rows.push({ section: "PVN", label: "PVN начисленный (счета и сторно по дате счёта)", cash: cash.vat.outputCents, accrual: accrual.vat.outputCents, style: "line" });
  rows.push({ section: "PVN", label: "PVN к вычету (расходы по дате расхода)", cash: cash.vat.inputCents, accrual: accrual.vat.inputCents, style: "line" });
  rows.push({ section: "PVN", label: "Разница (ориентир для бухгалтера, не декларация)", cash: cash.vat.balanceCents, accrual: accrual.vat.balanceCents, style: "total" });
  rows.push({ section: "Счета", label: `Непогашенные счета на ${cash.receivables.asOf.split("-").reverse().join(".")}`, cash: cash.receivables.totalCents, accrual: accrual.receivables.totalCents, style: "line" });
  rows.push({ section: "Счета", label: "из них просрочено", cash: cash.receivables.overdueCents, accrual: accrual.receivables.overdueCents, style: "info" });
  return rows;
}
