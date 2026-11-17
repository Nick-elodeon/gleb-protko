/** Pure checks of expense fields (no DB): shared by the form, the bot, `receipt_reader.validate` and the tests. */
import { PAYMENT_METHODS } from "../crm/payments";

export const MAX_EXPENSE_CENTS = 100_000_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export type ExpenseLike = { spentOn?: string | null; amountCents?: number | null; vatCents?: number | null; category?: string | null; method?: string | null; supplier?: string | null };

/**
 * Russian issues for the given fields. `strict` (confirmation) demands date, amount and category; a proposal of the model
 * (`strict: false`) may leave a field empty, but never an impossible one.
 */
export function expenseIssues(f: ExpenseLike, categories: string[], today: string, strict = true): string[] {
  const out: string[] = [];
  if (f.spentOn != null) {
    if (!DATE.test(f.spentOn) || Number.isNaN(Date.parse(`${f.spentOn}T12:00:00Z`))) out.push("Дата расхода указана неверно.");
    else if (f.spentOn > today) out.push("Дата расхода в будущем.");
    else if (f.spentOn < `${Number(today.slice(0, 4)) - 5}-01-01`) out.push("Дата расхода старше 5 лет: проверьте год.");
  } else if (strict) out.push("Укажите дату расхода.");
  if (f.amountCents != null) {
    if (!Number.isInteger(f.amountCents) || f.amountCents <= 0) out.push("Сумма должна быть больше нуля.");
    else if (f.amountCents > MAX_EXPENSE_CENTS) out.push("Слишком большая сумма: проверьте, нет ли лишних цифр.");
  } else if (strict) out.push("Сумма должна быть больше нуля.");
  if (f.vatCents != null && (!Number.isInteger(f.vatCents) || f.vatCents < 0 || f.vatCents > (f.amountCents ?? Number.MAX_SAFE_INTEGER))) out.push("PVN не может быть больше суммы.");
  if (f.category != null ? !categories.includes(f.category) : strict) out.push("Выберите категорию из списка.");
  if (f.method && !(PAYMENT_METHODS as readonly string[]).includes(f.method)) out.push("Неизвестный способ оплаты.");
  if ((f.supplier ?? "").length > 120) out.push("Поставщик: максимум 120 символов.");
  return out;
}
