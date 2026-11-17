/**
 * An invoice follows the payment journal: after every payment (or its cancellation) the paid sum and the status are
 * recomputed from `payments.invoice_id` — in the same transaction as the payment. Draft and void invoices are left alone.
 */
import { and, eq, sql } from "drizzle-orm";
import { schema } from "../db";
import { toCents } from "../money";
import { emit, mutate, type Tx } from "../mutate";
import { statusFromPaid } from "./totals";

export async function syncInvoicePayment(tx: Tx, invoiceId: string): Promise<void> {
  const [inv] = await tx.select().from(schema.invoices).where(eq(schema.invoices.id, invoiceId)).for("update");
  if (!inv || !inv.number || inv.kind !== "invoice" || (inv.status !== "issued" && inv.status !== "partial" && inv.status !== "paid")) return;
  const [r] = await tx.select({ s: sql<string>`coalesce(sum(${schema.payments.amount}), 0)` }).from(schema.payments)
    .where(and(eq(schema.payments.invoiceId, invoiceId), sql`${schema.payments.voidedAt} is null`));
  const paid = toCents(r.s);
  const status = statusFromPaid(inv.totalCents, paid);
  if (paid === inv.paidCents && status === inv.status) return;
  const now = new Date();
  await tx.update(schema.invoices).set({ paidCents: paid, status, paidAt: status === "paid" ? inv.paidAt ?? now : null, updatedAt: now }).where(eq(schema.invoices.id, invoiceId));
  await mutate(tx, {
    entityType: "invoice", entityId: invoiceId, action: "status", actor: { kind: "system" },
    changes: { status: [inv.status, status], paidCents: [inv.paidCents, paid] },
  });
  if (status === "paid" && inv.status !== "paid") {
    await emit(tx, "invoice.paid", {
      data: { invoiceId, number: inv.number, totalCents: inv.totalCents }, entity: { type: "invoice", id: invoiceId }, business: inv.business,
      actor: { kind: "system" }, dedupeKey: `invoice.paid:${invoiceId}:${now.getTime()}`,
    });
  }
}
