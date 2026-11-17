/**
 * Frozen periods. When the owner closes a month, documents dated in it (payments by Riga date of payment, issued invoices by issue
 * date, confirmed expenses by expense date) may not be edited or deleted: every billing service calls `assertPeriodOpen` in its
 * transaction. The way out is a correction in the CURRENT period (a credit note, a refund) or «Открыть заново» by the owner.
 * `for share` on the month row: a close that is being written waits for the transaction that checks, and vice versa.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { Tx } from "../mutate";
import type { MonthClose } from "../db/schema";
import { UserError } from "../crm/errors";
import { monthLabel } from "./period";

export class PeriodClosedError extends UserError {
  constructor(readonly period: string, what: string) {
    super(`Месяц ${monthLabel(period)} закрыт: ${what} нельзя менять. Внесите корректировку текущим периодом (сторно счёта, возврат платежа) или попросите владельца открыть месяц заново.`, 409, { code: "period_closed", period });
  }
}

type Ex = Pick<Tx, "select"> | Pick<ReturnType<typeof db>, "select">;

/** The closed month the date falls into, or null. `ymd` is a Riga calendar day. */
export async function closedPeriodOf(exec: Ex, ymd: string | null | undefined): Promise<MonthClose | null> {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}/.test(ymd)) return null;
  const q = exec.select().from(schema.monthCloses).where(eq(schema.monthCloses.period, ymd.slice(0, 7)));
  // inside a transaction the row is read `for share`: the close (which takes it `for update`) and a document write exclude each other
  const rows = await q.for("share");
  const row = rows[0];
  return row && row.status === "closed" ? row : null;
}

/** Throws `PeriodClosedError` when the date falls into a closed month. */
export async function assertPeriodOpen(exec: Ex, ymd: string | null | undefined, what: string): Promise<void> {
  const c = await closedPeriodOf(exec, ymd);
  if (c) throw new PeriodClosedError(c.period, what);
}
