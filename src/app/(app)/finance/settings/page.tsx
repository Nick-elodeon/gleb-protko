import { notFound } from "next/navigation";
import { getSession } from "@/lib/auth";
import { getSetting } from "@/lib/settings";
import { PageHeader } from "@/components/ui";
import { MoneySettingsForm } from "@/components/money/settings-form";

export const dynamic = "force-dynamic";

/** Реквизиты продавца, PVN, серии счетов и категории расходов: только владелец. */
export default async function MoneySettings() {
  const session = await getSession();
  if (!session || session.role !== "owner") notFound();
  const [seller, vat, invoice, categories] = await Promise.all([getSetting("money.seller"), getSetting("money.vat"), getSetting("money.invoice"), getSetting("money.expenseCategories")]);
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader back={{ href: "/finance", label: "Деньги" }} title="Настройки денег" sub="Реквизиты попадают в счета и PDF. Платёжный провайдер владелец выберет позже." />
      <MoneySettingsForm initial={{ seller, vat, invoice, categories }} />
    </div>
  );
}
