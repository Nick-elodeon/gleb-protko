import { and, eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { Payment } from "../db/schema";
import { centsToDecimal, fmtMoney, toCents } from "../money";
import { emit } from "./events";
import { kickEngine } from "../engine/kick";
import { recomputeContactStats, recomputeOrderPaid } from "./stats";
import { syncInvoicePayment } from "../billing/sync";
import { assertPeriodOpen } from "../reports/freeze";
import { ymd as rigaDay } from "../time";

export class PaymentError extends Error {}

export const PAYMENT_METHODS = ["cash", "card", "transfer", "other"] as const;
export const PAYMENT_KINDS = ["prepay", "payment", "refund", "other"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export type PaymentKind = (typeof PAYMENT_KINDS)[number];

export type RecordPaymentInput = {
  /** Required unless orderId is given (then taken from the order). */
  contactId?: string;
  business?: "polar" | "homestory";
  orderId?: string | null;
  dealId?: string | null;
  bookingId?: string | null;
  passId?: string | null;
  /** Wave 5C: the invoice this payment settles (its paid sum and status follow the journal). */
  invoiceId?: string | null;
  /** Integer cents, always positive: a refund is `kind: "refund"` and is stored negative. */
  amountCents: number;
  method?: PaymentMethod;
  kind?: PaymentKind;
  /** Exact instant; build it from user input with parseRigaLocal(). Default: now. */
  paidAt?: Date;
  note?: string;
  /** Idempotency key created by the form: the same key never creates a second row. */
  clientKey?: string;
  actor?: { id?: string | null; name?: string };
};

/**
 * Record a payment: one transaction inserts the row, recomputes orders.paid/prepaid and contacts.ltv and writes the activity.
 * Calling again with the same clientKey returns the existing payment (`duplicate: true`).
 */
export async function recordPayment(input: RecordPaymentInput): Promise<{ payment: Payment; duplicate: boolean }> {
  const kind = input.kind ?? "payment";
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) throw new PaymentError("Сумма должна быть больше нуля");
  if (input.amountCents > 100_000_000) throw new PaymentError("Слишком большая сумма: проверьте, нет ли лишних цифр");
  if (input.method && !PAYMENT_METHODS.includes(input.method)) throw new PaymentError("Неизвестный способ оплаты");
  if (!PAYMENT_KINDS.includes(kind)) throw new PaymentError("Неизвестный тип платежа");
  const signed = kind === "refund" ? -input.amountCents : input.amountCents;

  const result = await db().transaction(async (tx) => {
    if (input.clientKey) {
      const [dup] = await tx.select().from(schema.payments).where(eq(schema.payments.clientKey, input.clientKey));
      if (dup) return { payment: dup, duplicate: true as const };
    }
    // Wave 6B: a payment dated in a closed month is refused (the way out is a payment of the current period).
    await assertPeriodOpen(tx, rigaDay(input.paidAt ?? new Date()), "платёж с такой датой");
    let contactId = input.contactId;
    let business = input.business;
    let order: typeof schema.orders.$inferSelect | undefined;
    if (input.orderId) {
      [order] = await tx.select().from(schema.orders).where(eq(schema.orders.id, input.orderId));
      if (!order) throw new PaymentError("Заказ не найден");
      if (contactId && contactId !== order.contactId) throw new PaymentError("Заказ принадлежит другому клиенту");
      contactId = order.contactId;
      business = "homestory";
    }
    if (!contactId) throw new PaymentError("Не указан клиент");
    if (!business) {
      const [c] = await tx.select({ b: schema.contacts.businesses }).from(schema.contacts).where(eq(schema.contacts.id, contactId));
      if (!c) throw new PaymentError("Клиент не найден");
      business = c.b.length === 1 ? c.b[0] : "polar";
    }
    const [payment] = await tx.insert(schema.payments).values({
      business, contactId, orderId: input.orderId ?? null, dealId: input.dealId ?? null, bookingId: input.bookingId ?? null, passId: input.passId ?? null, invoiceId: input.invoiceId ?? null,
      amount: centsToDecimal(signed), method: input.method ?? "cash", kind, paidAt: input.paidAt ?? new Date(), note: input.note?.trim() ?? "",
      clientKey: input.clientKey ?? null, createdBy: input.actor?.id ?? null,
    }).onConflictDoNothing({ target: schema.payments.clientKey }).returning();
    if (!payment) {
      // lost a race against the same clientKey
      const [existing] = await tx.select().from(schema.payments).where(eq(schema.payments.clientKey, input.clientKey!));
      return { payment: existing, duplicate: true as const };
    }
    if (input.orderId) await recomputeOrderPaid(input.orderId, tx);
    if (input.invoiceId) await syncInvoicePayment(tx, input.invoiceId);
    await recomputeContactStats(contactId, tx);
    await tx.insert(schema.activities).values({
      contactId, business, kind: "payment", ref: `payment:${payment.id}`, actor: input.actor?.name ?? "system",
      text: `${kind === "refund" ? "Возврат" : "Оплата"} ${fmtMoney(input.amountCents, { decimals: "always" })}${order ? ` по заказу №${order.number}` : ""}${payment.note ? `: ${payment.note}` : ""}`,
    });
    await tx.update(schema.contacts).set({ lastActivityAt: new Date() }).where(eq(schema.contacts.id, contactId));
    await emit(tx, "payment.recorded", {
      data: { amountCents: signed, orderId: payment.orderId, bookingId: payment.bookingId }, entity: { type: "payment", id: payment.id }, business,
      actor: input.actor?.id ? { kind: "user", id: input.actor.id } : { kind: "system" }, dedupeKey: `payment.recorded:${payment.id}`,
    });
    return { payment, duplicate: false as const };
  });

  if (!result.duplicate) {
    await emit("payment_recorded", {
      paymentId: result.payment.id, contactId: result.payment.contactId, orderId: result.payment.orderId,
      amountCents: signed, kind, actor: input.actor?.name,
    });
    await kickEngine();
    if (result.payment.orderId && signed > 0) await (await import("../orders/deal-sync")).syncDealWithOrder(result.payment.orderId, input.actor?.name);
  }
  return result;
}

/**
 * Void a mistaken payment (typo 6200 instead of 620). The row stays for the audit trail but is excluded from every sum.
 * A reason is required. Who may call it (owner/editor) is decided by the API route. Voiding twice is a no-op.
 */
export async function voidPayment(id: string, opts: { reason: string; actor?: { id?: string | null; name?: string } }): Promise<Payment> {
  const reason = opts.reason?.trim();
  if (!reason) throw new PaymentError("Укажите причину отмены платежа");
  return db().transaction(async (tx) => {
    const [cur] = await tx.select().from(schema.payments).where(eq(schema.payments.id, id));
    if (!cur) throw new PaymentError("Платёж не найден");
    if (cur.voidedAt) return cur;
    // Wave 6B: a payment of a closed month is not cancelled; the correction is a refund (kind «refund») dated now.
    await assertPeriodOpen(tx, rigaDay(cur.paidAt), "платёж");
    const [p] = await tx.update(schema.payments).set({ voidedAt: new Date(), voidReason: reason, voidedBy: opts.actor?.id ?? null })
      .where(and(eq(schema.payments.id, id))).returning();
    if (p.orderId) await recomputeOrderPaid(p.orderId, tx);
    if (p.invoiceId) await syncInvoicePayment(tx, p.invoiceId);
    await recomputeContactStats(p.contactId, tx);
    await tx.insert(schema.activities).values({
      contactId: p.contactId, business: p.business, kind: "payment", ref: `payment:${p.id}`, actor: opts.actor?.name ?? "system",
      text: `Платёж ${fmtMoney(toCents(p.amount), { decimals: "always" })} отменён: ${reason}`,
    });
    return p;
  });
}
