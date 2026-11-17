/**
 * «Пришёл» одной транзакцией (SPEC §3.11, 2C): статус визита + списание с абонемента (оно считается из визитов) + оплата + запись в историю клиента.
 * Либо всё, либо ничего: ошибка оплаты не оставляет отметку «пришёл» без денег.
 *
 *   - абонемент или уже оплачено: один тап, платёж не создаётся;
 *   - «оплатит на месте»: платёж на ожидаемую сумму (или `amountCents`) тем же способом, что в прошлый раз; суммы нет → `needs_payment`.
 * Идемпотентно: повторный тап не создаёт второй платёж (ключ `booking:<id>:attend`).
 */
import { and, desc, eq, gte, ne, sql } from "drizzle-orm";
import { schema } from "../db";
import { mutate, withTx, userActor, type Tx } from "../mutate";
import { assertVisitAllowed, type HealthOverride } from "../health/guard";
import { assertPassUsable } from "../crm/passes";
import { recomputeContactStats } from "../crm/stats";
import { BookingError, type BookingMeta } from "../crm/bookings";
import { PAYMENT_METHODS, type PaymentMethod } from "../crm/payments";
import { centsToDecimal, fmtMoney, toCents } from "../money";
import { fmt } from "../format";
import { assertPeriodOpen } from "../reports/freeze";
import { ymd } from "../time";

export type ArriveActor = { id?: string | null; name?: string };
export type ArriveResult =
  | { status: "attended"; paymentCents: number; method: PaymentMethod | null; notes: string[]; suggestPass: boolean }
  | { status: "needs_payment"; suggestedCents: number | null; method: PaymentMethod };

/** Отдельная транзакция на один тап «Пришёл». */
export function arrive(bookingId: string, actor: ArriveActor = {}, opts: ArriveOpts = {}): Promise<ArriveResult> {
  return withTx((tx) => arriveTx(tx, bookingId, actor, opts));
}

export type ArriveOpts = { amountCents?: number; method?: PaymentMethod; healthOverride?: HealthOverride | null };

/** То же в чужой транзакции («Закрыть день» отмечает пачку визитов вместе с остальным). */
export async function arriveTx(tx: Tx, bookingId: string, actor: ArriveActor = {}, opts: ArriveOpts = {}): Promise<ArriveResult> {
  if (opts.method && !PAYMENT_METHODS.includes(opts.method)) throw new BookingError("Неизвестный способ оплаты");
  if (opts.amountCents !== undefined && (!Number.isInteger(opts.amountCents) || opts.amountCents < 0)) throw new BookingError("Сумма должна быть целым числом центов, не меньше нуля");
  {
    const bk = schema.bookings;
    const [b] = await tx.select().from(bk).where(eq(bk.id, bookingId)).for("update");
    if (!b) throw new BookingError("Запись не найдена: возможно, её уже удалили. Обновите страницу.", 404);
    if (b.origin !== "manual") throw new BookingError("Эта запись пришла из Altegio: статус меняется там и подтянется при синхронизации.", 409);
    if (b.status === "attended") throw new BookingError("Визит уже отмечен как состоявшийся", 409);
    if (b.status === "cancelled") throw new BookingError("Запись отменена: сначала верните её в «Записан»", 409);
    const cid = b.contactId;
    // Red questionnaire (D-46): no «Пришёл» without a deliberate, logged confirmation.
    await assertVisitAllowed(tx, { contactId: cid, bookingId, visitAt: b.startsAt, override: opts.healthOverride, actor: userActor(actor.id) });
    const meta = (b.raw ?? {}) as BookingMeta;
    const [paidRow] = await tx.select({ s: sql<string>`coalesce(sum(${schema.payments.amount}), 0)::text` }).from(schema.payments)
      .where(and(eq(schema.payments.bookingId, bookingId), sql`${schema.payments.voidedAt} is null`));
    const paid = toCents(paidRow.s);
    const expect = meta.expectCents ?? toCents(b.amount);
    const [last] = cid ? await tx.select({ m: schema.payments.method }).from(schema.payments).where(and(eq(schema.payments.contactId, cid), sql`${schema.payments.voidedAt} is null`)).orderBy(desc(schema.payments.paidAt)).limit(1) : [];
    const method = opts.method ?? ((PAYMENT_METHODS as readonly string[]).includes(last?.m ?? "") ? (last!.m as PaymentMethod) : "cash");

    let pay = 0;
    if (!b.passId && paid <= 0 && meta.payMode !== "paid") {
      pay = opts.amountCents ?? Math.max(0, expect - paid);
      if (pay <= 0) return { status: "needs_payment" as const, suggestedCents: expect > 0 ? expect : null, method };
    } else if (b.passId && b.status !== "booked") {
      await assertPassUsable(b.passId, cid, b.startsAt, bookingId, tx).catch((e) => { throw new BookingError(e.message); });
    }
    if (pay > 0 && !cid) throw new BookingError("У записи нет клиента: оплату некуда записать");

    let first = false;
    if (cid) {
      const [prior] = await tx.select({ n: sql<number>`count(*)::int` }).from(bk).where(and(eq(bk.contactId, cid), eq(bk.status, "attended"), ne(bk.id, bookingId)));
      first = prior.n === 0;
    }
    await tx.update(bk).set({ status: "attended", isFirstVisit: first }).where(eq(bk.id, bookingId));
    const label = `${b.serviceTitle}, ${fmt(b.startsAt, "dd.MM.yyyy HH:mm")}`;
    const notes: string[] = [];
    if (pay > 0 && cid) {
      await assertPeriodOpen(tx, ymd(new Date()), "платёж с такой датой");
      const [row] = await tx.insert(schema.payments).values({
        business: "polar", contactId: cid, bookingId, passId: null, amount: centsToDecimal(pay), method, kind: "payment", paidAt: new Date(),
        note: label, clientKey: `booking:${bookingId}:attend`, createdBy: actor.id ?? null,
      }).onConflictDoNothing({ target: schema.payments.clientKey }).returning({ id: schema.payments.id });
      if (row) {
        await tx.insert(schema.activities).values({ contactId: cid, business: "polar", kind: "payment", ref: `payment:${row.id}`, actor: actor.name ?? "system", text: `Оплата ${fmtMoney(pay, { decimals: "always" })}: ${label}` });
        notes.push(`Оплата ${fmtMoney(pay, { decimals: "always" })} записана`);
      } else { pay = 0; notes.push("Оплата по этому визиту уже записана, второй платёж не создан"); }
    }
    if (cid) {
      await recomputeContactStats(cid, tx);
      await tx.insert(schema.activities).values({ contactId: cid, business: "polar", kind: "visit", ref: `booking:${bookingId}`, actor: actor.name ?? "system", text: `Пришёл: ${label}` });
      await tx.update(schema.contacts).set({ lastActivityAt: new Date() }).where(eq(schema.contacts.id, cid));
    }
    await mutate(tx, {
      entityType: "booking", entityId: bookingId, actor: actor.id ? { kind: "user", id: actor.id } : { kind: "system" },
      changes: { status: [b.status, "attended"] }, event: { name: "booking.attended", data: { passId: b.passId }, business: "polar" },
    });

    // «2-й визит за 30 дней без абонемента — предложить абонемент»
    let suggestPass = false;
    if (cid && !b.passId) {
      const since = new Date(b.startsAt.getTime() - 30 * 86_400_000);
      const [c] = await tx.select({ n: sql<number>`count(*)::int` }).from(bk).where(and(eq(bk.contactId, cid), eq(bk.status, "attended"), gte(bk.startsAt, since)));
      const [hasPass] = await tx.select({ n: sql<number>`count(*)::int` }).from(schema.passes).where(and(eq(schema.passes.contactId, cid), eq(schema.passes.status, "active")));
      suggestPass = c.n >= 2 && hasPass.n === 0;
    }
    return { status: "attended" as const, paymentCents: pay, method: pay > 0 ? method : null, notes, suggestPass };
  }
}
