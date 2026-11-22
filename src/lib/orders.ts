/** Заказы HomeStory: проверки этапов, предупреждения, правки полей. Деньги в центах, платежи только через recordPayment. */
import { and, eq } from "drizzle-orm";
import { db, schema } from "./db";
import type { Order, OrderItem } from "./db/schema";
import { HttpError } from "./auth";
import { ORDER_KIND_LABEL, ORDER_STAGES, ORDER_STAGE_LABEL } from "./crm/constants";
import { centsToDecimal, fmtMoney, toCents } from "./money";
import { logActivity } from "./crm/service";

export const FABRIC_STATUSES = [
  { key: "none", label: "Не заказана" }, { key: "ordered", label: "Заказана" }, { key: "arrived", label: "Пришла" }, { key: "cut", label: "Раскроена" },
] as const;

/** Остаток к оплате, центы (может быть отрицательным при переплате). */
export const debtCents = (o: Pick<Order, "total" | "paid">) => toCents(o.total) - toCents(o.paid);

/** Этап должен существовать для вида заказа: химчистка не бывает на «Замере», пошив — на «Заборе». «Отменён» годится всем. */
export function assertStageForKind(kind: Order["kind"], stage: Order["stage"]) {
  if (stage === "cancelled") return;
  const s = ORDER_STAGES.find((x) => x.key === stage);
  if (!s || !s.kinds.includes(kind)) {
    throw new HttpError(422, `Для заказа «${ORDER_KIND_LABEL[kind]}» нет этапа «${ORDER_STAGE_LABEL[stage] ?? stage}». Выберите этап из списка этого заказа.`);
  }
}

/** Предупреждения перед сменой этапа (не блокируют). */
export function stageWarnings(o: Pick<Order, "total" | "paid" | "kind">, stage: Order["stage"]): string[] {
  const out: string[] = [];
  const debt = debtCents(o);
  if (stage === "done" && debt > 0) out.push(`Заказ закрывается с остатком ${fmtMoney(debt, { decimals: "always" })}: оплата ещё не получена полностью.`);
  if (stage === "prepaid" && toCents(o.paid) <= 0) out.push("Предоплата ещё не внесена: добавьте платёж в блоке «Оплата».");
  if (stage === "cancelled" && toCents(o.paid) > 0) out.push(`По заказу уже оплачено ${fmtMoney(toCents(o.paid), { decimals: "always" })}: при отмене оформите возврат в блоке «Оплата».`);
  return out;
}

export async function hasAcceptedQuote(orderId: string) {
  const [q] = await db().select({ id: schema.quotes.id }).from(schema.quotes).where(and(eq(schema.quotes.orderId, orderId), eq(schema.quotes.status, "accepted"))).limit(1);
  return !!q;
}

export type OrderPatch = {
  address?: string; note?: string; total?: number; items?: OrderItem[]; assigneeId?: string | null; fabricStatus?: string | null;
  measureAt?: Date | null; pickupAt?: Date | null; dueAt?: Date | null; deliveryAt?: Date | null;
};

/** Правка полей заказа. paid/prepaid здесь недоступны (только журнал платежей). Изменение суммы и позиций пишется в историю. */
export async function updateOrderFields(id: string, patch: OrderPatch, actor?: string): Promise<Order> {
  const [cur] = await db().select().from(schema.orders).where(eq(schema.orders.id, id));
  if (!cur) throw new HttpError(404, "Заказ не найден");
  const set: Partial<typeof schema.orders.$inferInsert> = {};
  if (patch.address !== undefined) set.address = patch.address;
  if (patch.note !== undefined) set.note = patch.note;
  if (patch.items !== undefined) set.items = patch.items;
  if (patch.measureAt !== undefined) set.measureAt = patch.measureAt;
  if (patch.pickupAt !== undefined) set.pickupAt = patch.pickupAt;
  if (patch.dueAt !== undefined) set.dueAt = patch.dueAt;
  if (patch.deliveryAt !== undefined) set.deliveryAt = patch.deliveryAt;
  if (patch.fabricStatus !== undefined) {
    if (patch.fabricStatus !== null && !FABRIC_STATUSES.some((f) => f.key === patch.fabricStatus)) throw new HttpError(422, "Неизвестный статус ткани");
    set.fabricStatus = patch.fabricStatus;
  }
  if (patch.assigneeId !== undefined) {
    if (patch.assigneeId) {
      const [u] = await db().select({ id: schema.users.id, active: schema.users.active }).from(schema.users).where(eq(schema.users.id, patch.assigneeId));
      if (!u || !u.active) throw new HttpError(422, "Исполнитель не найден или отключён");
    }
    set.assigneeId = patch.assigneeId;
  }
  let totalChanged = false;
  if (patch.total !== undefined) {
    const next = toCents(patch.total);
    if (next !== toCents(cur.total)) {
      if (await hasAcceptedQuote(id)) throw new HttpError(409, "Сумма заказа берётся из принятого КП и здесь не меняется. Измените цену через новую версию КП.");
      set.total = centsToDecimal(next);
      totalChanged = true;
    }
  }
  if (!Object.keys(set).length) return cur;
  const [o] = await db().update(schema.orders).set(set).where(eq(schema.orders.id, id)).returning();
  if (totalChanged) await logActivity(o.contactId, "order", `Заказ №${o.number}: сумма ${fmtMoney(toCents(cur.total), { decimals: "always" })} → ${fmtMoney(toCents(o.total), { decimals: "always" })}`, { business: "homestory", ref: `order:${o.id}`, actor });
  if (patch.items !== undefined) await logActivity(o.contactId, "order", `Заказ №${o.number}: позиции замера обновлены (${o.items.length})`, { business: "homestory", ref: `order:${o.id}`, actor });
  if (o.dealId && (patch.items !== undefined || patch.measureAt !== undefined || patch.pickupAt !== undefined)) await (await import("./orders/deal-sync")).syncDealWithOrder(o.id, actor);
  return o;
}
