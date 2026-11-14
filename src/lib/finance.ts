/** Финансы HomeStory: долги по заказам, платежи за период, итоги по способам, CSV. Всё считается в центах из журнала платежей. */
import { and, desc, eq, gte, lt, sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { db, schema } from "./db";
import type { Business } from "./db/schema";
import { sumCents, toCents } from "./money";
import { toCsv } from "./csv";
import { TZ, ymd } from "./time";
import { ORDER_KIND_LABEL, ORDER_STAGE_LABEL } from "./crm/constants";
import { fmtDateTime } from "../components/ui/datetime";

export const METHOD_LABEL: Record<string, string> = { cash: "Наличные", card: "Карта", transfer: "Перевод", other: "Другое" };
export const KIND_LABEL: Record<string, string> = { prepay: "Предоплата", payment: "Оплата", refund: "Возврат", other: "Другое" };

/** Месяц «2026-11» (по умолчанию текущий по Риге) -> границы [from, to) в UTC. */
export function monthBounds(month?: string | null, now = new Date()) {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month ?? "") ? (month as string) : ymd(now).slice(0, 7);
  const [y, mo] = m.split("-").map(Number);
  const ny = mo === 12 ? y + 1 : y, nm = mo === 12 ? 1 : mo + 1;
  const p = (n: number) => String(n).padStart(2, "0");
  return { month: m, from: fromZonedTime(`${y}-${p(mo)}-01T00:00:00`, TZ), to: fromZonedTime(`${ny}-${p(nm)}-01T00:00:00`, TZ) };
}
export function shiftMonth(month: string, delta: number) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export type DebtRow = {
  orderId: string; number: number; kind: "cleaning" | "sewing"; stage: string; stageLabel: string; contactId: string; name: string; phone: string | null; language: string;
  totalCents: number; paidCents: number; debtCents: number; ageDays: number; late: boolean;
};

/** Заказы с остатком к оплате (сумма > оплачено, не отменён). `late` — заказ уже готов/доставлен, а деньги не получены. */
export async function debts(now = new Date()): Promise<DebtRow[]> {
  const o = schema.orders;
  const rows = await db().select({ o, name: schema.contacts.name, phone: schema.contacts.phone, lang: schema.contacts.language }).from(o)
    .innerJoin(schema.contacts, eq(schema.contacts.id, o.contactId))
    .where(and(sql`${o.stage} <> 'cancelled'`, sql`${o.total} > ${o.paid}`));
  return rows.map(({ o: x, name, phone, lang }) => {
    const total = toCents(x.total), paid = toCents(x.paid);
    return {
      orderId: x.id, number: x.number, kind: x.kind, stage: x.stage, stageLabel: ORDER_STAGE_LABEL[x.stage], contactId: x.contactId, name, phone, language: lang,
      totalCents: total, paidCents: paid, debtCents: total - paid, ageDays: Math.floor((now.getTime() - x.createdAt.getTime()) / 86_400_000),
      late: ["ready", "delivery", "done"].includes(x.stage),
    };
  }).filter((r) => r.debtCents > 0).sort((a, b) => Number(b.late) - Number(a.late) || b.debtCents - a.debtCents);
}

export type PaymentRow = {
  id: string; paidAt: Date; business: Business; amountCents: number; method: string; kind: string; note: string; voidedAt: Date | null; voidReason: string | null;
  contactId: string; name: string; orderId: string | null; orderNumber: number | null;
};

export async function paymentsInPeriod(f: { from: Date; to: Date; business?: Business; method?: string; kind?: string; includeVoided?: boolean }): Promise<PaymentRow[]> {
  const p = schema.payments;
  const rows = await db().select({ p, name: schema.contacts.name, num: schema.orders.number }).from(p)
    .leftJoin(schema.contacts, eq(schema.contacts.id, p.contactId)).leftJoin(schema.orders, eq(schema.orders.id, p.orderId))
    .where(and(gte(p.paidAt, f.from), lt(p.paidAt, f.to), f.business ? eq(p.business, f.business) : undefined, f.method ? eq(p.method, f.method) : undefined,
      f.kind ? eq(p.kind, f.kind) : undefined, f.includeVoided ? undefined : sql`${p.voidedAt} is null`))
    .orderBy(desc(p.paidAt));
  return rows.map(({ p: x, name, num }) => ({
    id: x.id, paidAt: x.paidAt, business: x.business, amountCents: toCents(x.amount), method: x.method, kind: x.kind, note: x.note, voidedAt: x.voidedAt, voidReason: x.voidReason,
    contactId: x.contactId, name: name ?? "Клиент удалён", orderId: x.orderId, orderNumber: num ?? null,
  }));
}

/** Итоги по способам оплаты (отменённые платежи уже исключены вызывающим). Возвраты — минус. */
export function totalsByMethod(rows: Pick<PaymentRow, "method" | "amountCents" | "voidedAt">[]) {
  const m = new Map<string, number>();
  for (const r of rows) if (!r.voidedAt) m.set(r.method, (m.get(r.method) ?? 0) + r.amountCents);
  return [...m.entries()].map(([method, cents]) => ({ method, label: METHOD_LABEL[method] ?? method, cents })).sort((a, b) => b.cents - a.cents);
}
export const revenueCents = (rows: Pick<PaymentRow, "amountCents" | "voidedAt">[]) => sumCents(rows.filter((r) => !r.voidedAt).map((r) => r.amountCents));

export function paymentsCsv(rows: PaymentRow[]): string {
  return toCsv(rows.map((r) => [
    fmtDateTime(r.paidAt, { year: true }), r.business === "homestory" ? "HomeStory" : "Polar", r.orderNumber ?? "", r.name, METHOD_LABEL[r.method] ?? r.method, KIND_LABEL[r.kind] ?? r.kind,
    r.amountCents / 100, r.note, r.voidedAt ? `Отменён: ${r.voidReason ?? ""}` : "",
  ]), { headers: ["Дата (Рига)", "Бизнес", "Заказ №", "Клиент", "Способ", "Вид", "Сумма, €", "Комментарий", "Статус"], bom: true });
}

export function debtsCsv(rows: DebtRow[]): string {
  return toCsv(rows.map((r) => [r.number, ORDER_KIND_LABEL[r.kind], r.name, r.phone ?? "", r.stageLabel, r.totalCents / 100, r.paidCents / 100, r.debtCents / 100, r.ageDays]),
    { headers: ["Заказ №", "Вид", "Клиент", "Телефон", "Этап", "Сумма, €", "Оплачено, €", "Остаток, €", "Возраст заказа, дн"], bom: true });
}
