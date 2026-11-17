import { notFound } from "next/navigation";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { getScope } from "@/lib/scope";
import { getSetting } from "@/lib/settings";
import { ymd } from "@/lib/time";
import { PageHeader } from "@/components/ui";
import { ExpenseForm } from "@/components/money/expense-form";
import { loadFeatureFlags } from "@/lib/auth/flags";
import type { Business } from "@/lib/db/schema";

export const dynamic = "force-dynamic";

export default async function NewExpense() {
  const [session, scope] = await Promise.all([getSession(), getScope()]);
  if (!session || !can(session, "finance.write", { type: "expense" }) || !(await loadFeatureFlags())["money.expenses"]) notFound();
  const cats = await getSetting("money.expenseCategories");
  const businesses = session.businesses.filter((b) => scope === "all" || b === scope) as Business[];
  return (
    <div className="page-wide">
      <PageHeader back={{ href: "/finance/expenses", label: "Расходы" }} title="Новый расход" />
      <ExpenseForm categories={cats} businesses={businesses} aiReady={false}
        initial={{ business: scope === "all" ? null : scope, spentOn: ymd(new Date()), amount: "", vat: "", supplier: "", category: cats.find((c) => c.key === "other")?.key ?? cats[0].key, method: "card", note: "" }} />
    </div>
  );
}
