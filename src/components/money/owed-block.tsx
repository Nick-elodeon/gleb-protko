import Link from "next/link";
import { fmtMoney } from "@/lib/money";
import { fillTemplate } from "@/lib/crm/constants";
import { DebtReminder } from "@/components/finance/debt-reminder";
import { numCaption } from "@/lib/numbers/types";
import type { Owed, OwedItem } from "@/lib/numbers/debt";
import { InfoTip } from "@/components/ui/info-tip";
import { t as tl } from "@/i18n";

const eur = (c: number) => fmtMoney(c, { decimals: "always" });
const DAY = 86_400_000;
const daysLate = (due: string, today: string) => Math.max(0, Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${due}T00:00:00Z`)) / DAY));

/** One line under a debtor: what is owed for and how long it has been waiting. Only facts from the data. */
export function owedNote(it: OwedItem, today: string): string {
  if (it.kind === "invoice") {
    if (it.overdue && it.dueDate) return tl("numbers.owedBlock.invoiceLate", { n: daysLate(it.dueDate, today) });
    return it.dueDate ? tl("numbers.owedBlock.invoiceDue", { date: it.dueDate.split("-").reverse().join(".") }) : tl("numbers.owedBlock.invoiceNoDue");
  }
  const base = it.ready ? (it.paidCents > 0 ? tl("numbers.owedBlock.readyPartly") : tl("numbers.owedBlock.readyNoPay")) : tl("numbers.owedBlock.inWork");
  return `${base} · ${tl("numbers.owedBlock.age", { n: it.ageDays })}`;
}

/** «Нам должны» on the report: the number is a block that opens in place (`<details>`, no navigation) into the debtors with a reminder per order. */
export function OwedBlock({ owed, today, debtText }: { owed: Owed & { items?: OwedItem[] }; today: string; debtText?: string }) {
  const items = owed.items ?? [];
  return (
    <>
      <h2 id="ar-h" className="mb-2 text-lg font-semibold">{tl("numbers.owedBlock.title")} <InfoTip id="num.owed" /></h2>
      <details className="card group overflow-hidden" data-owed>
        <summary className={"list-none px-4 py-3 " + (items.length ? "min-h-[48px] cursor-pointer hover:bg-stone/50" : "")}>
          <div className="num text-display" data-total>{eur(owed.value ?? 0)}{owed.lateCents > 0 && <span className="ml-2 block text-small font-normal text-muted sm:inline">{tl("numbers.owedBlock.late", { sum: eur(owed.lateCents) })}</span>}</div>
          <div className="text-small text-muted">{numCaption(owed)}</div>
          {items.length > 0 && <div className="mt-1 text-small font-semibold text-primary"><span className="mr-1 inline-block transition-transform group-open:rotate-90" aria-hidden>›</span><span className="group-open:hidden">{tl("numbers.owedBlock.show")}</span><span className="hidden group-open:inline">{tl("numbers.owedBlock.hide")}</span></div>}
        </summary>
        {items.length > 0 && (
          <>
            <ul className="divide-y divide-line border-t border-line bg-stone/40" data-owed-list>
              {items.map((it) => (
                <li key={`${it.kind}:${it.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5">
                  <Link href={it.href} className="min-w-0 flex-1 basis-44 hover:text-primary">
                    <span className="block truncate text-sm font-semibold">{it.name} <span className="font-normal text-muted">{it.kind === "invoice" ? tl("numbers.owedBlock.invoice", { number: it.number }) : it.number}</span></span>
                    <span className={"block text-xs " + (it.overdue || it.ready ? "text-bad-text" : "text-muted")}>{owedNote(it, today)}</span>
                  </Link>
                  <span className="num w-24 text-right text-body font-bold text-warn-text">{eur(it.debtCents)}</span>
                  {it.kind === "order" && debtText && (
                    <DebtReminder orderId={it.id} name={it.name} phone={it.phone} number={Number(it.number.replace(/\D/g, ""))}
                      text={fillTemplate(debtText, { имя: it.name.split(" ")[0], номер: Number(it.number.replace(/\D/g, "")), сумма: eur(it.debtCents) })} />
                  )}
                </li>
              ))}
            </ul>
            <p className="border-t border-line px-4 py-2.5 text-sm"><Link className="font-semibold text-muted hover:text-primary" href="/finance">{tl("numbers.owedBlock.allPayments")}</Link></p>
          </>
        )}
      </details>
    </>
  );
}
