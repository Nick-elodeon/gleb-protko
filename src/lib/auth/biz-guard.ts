/**
 * Проверки «это моё предприятие» для записывающих маршрутов: роль даёт право на действие, а предприятие записи должно входить
 * в доступные человеку. Владелец имеет оба предприятия. Каждый записывающий маршрут `src/app/api/**` либо зовёт одну из этих
 * проверок (или их обёртки в `_lib`/guard), либо стоит в списке исключений `tests/biz-routes-matrix.test.ts` с причиной.
 */
import { eq } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { HttpError, type Session } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { t } from "@/i18n";
import { can } from "./can";

type Biz = "polar" | "homestory";
const BIZ = new Set<string>(["polar", "homestory"]);
const deny = () => t("common.access.bizDeny");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Запись принадлежит предприятию из списка человека (владелец имеет оба). */
type Who = Pick<Session, "businesses"> & { role?: Session["role"] };
/** Владелец видит всё; у остальных — только свои предприятия (нет списка — нет доступа). */
const mine = (s: Who, b: string) => s.role === "owner" || (s.businesses ?? []).includes(b as Biz);
export function assertBiz(s: Who, business: Biz | string | null | undefined, message?: string): void {
  if (business && BIZ.has(business) && !mine(s, business)) throw new HttpError(403, message ?? deny());
}
/** Клиент может быть в обоих предприятиях: достаточно пересечения. */
export function assertAnyBiz(s: Who, businesses: readonly string[] | null | undefined, message?: string): void {
  const list = (businesses ?? []).filter((b) => BIZ.has(b));
  if (list.length && !list.some((b) => mine(s, b))) throw new HttpError(403, message ?? deny());
}
/** Экран записей Polar: админ Polar и владелец; мастер, SMM и менеджер HomeStory — нет. */
export function assertBookings(s: Session): void {
  if (!can(s, "nav.bookings")) throw new HttpError(403, t("common.access.bookingsDeny"));
}
/** Заказы HomeStory: мастер — только свои, SMM — никаких. */
export function assertOrder(s: Session, o: { assigneeId: string | null }): void {
  if (!can(s, "nav.orders")) throw new HttpError(403, t("common.access.ordersDeny"));
  if (s.role === "staff" && o.assigneeId !== s.userId) throw new HttpError(403, t("common.access.notYourOrder"));
}

// ------------------------------------------------------------------ загрузка предприятия записи по id

/** Клиент: его предприятия должны пересекаться с доступными. Нет клиента — молчим (маршрут сам ответит 404). */
export async function assertContactBiz(s: Session, contactId: string | null | undefined, business?: Biz | null): Promise<void> {
  if (business) assertBiz(s, business);
  if (!contactId || !UUID.test(contactId)) return;
  const [c] = await db().select({ businesses: schema.contacts.businesses }).from(schema.contacts).where(eq(schema.contacts.id, contactId));
  if (c) assertAnyBiz(s, c.businesses);
}
/** Заказ (только HomeStory): предприятие + «мастер — только свои». */
export async function assertOrderId(s: Session, orderId: string | null | undefined): Promise<void> {
  if (!orderId || !UUID.test(orderId)) return;
  const [o] = await db().select({ assigneeId: schema.orders.assigneeId }).from(schema.orders).where(eq(schema.orders.id, orderId));
  if (o) assertOrder(s, o);
}
export async function assertDealId(s: Session, dealId: string | null | undefined): Promise<void> {
  if (!dealId || !UUID.test(dealId)) return;
  const [d] = await db().select({ business: schema.deals.business }).from(schema.deals).where(eq(schema.deals.id, dealId));
  if (d) assertBiz(s, d.business);
}
export async function assertConversationId(s: Session, conversationId: string | null | undefined): Promise<void> {
  if (!conversationId || !UUID.test(conversationId)) return;
  const [c] = await db().select({ business: schema.conversations.business }).from(schema.conversations).where(eq(schema.conversations.id, conversationId));
  if (c) assertBiz(s, c.business);
}
/** Сообщение: предприятие его разговора. */
export async function assertMessageId(s: Session, messageId: string): Promise<void> {
  if (!UUID.test(messageId)) return;
  const [m] = await db().select({ business: schema.conversations.business }).from(schema.messages)
    .innerJoin(schema.conversations, eq(schema.conversations.id, schema.messages.conversationId)).where(eq(schema.messages.id, messageId));
  if (m) assertBiz(s, m.business);
}
/** Платёж: его предприятие; платёж заказа — ещё и права на заказ. */
export async function assertPaymentId(s: Session, paymentId: string): Promise<void> {
  if (!UUID.test(paymentId)) return;
  const [p] = await db().select({ business: schema.payments.business, orderId: schema.payments.orderId, contactId: schema.payments.contactId }).from(schema.payments).where(eq(schema.payments.id, paymentId));
  if (!p) return;
  assertBiz(s, p.business);
  if (p.orderId) await assertOrderId(s, p.orderId);
}
/** КП — всегда HomeStory (заказ или сделка HomeStory). */
export async function assertQuoteId(s: Session, quoteId: string): Promise<void> {
  if (!UUID.test(quoteId)) return;
  const [q] = await db().select({ orderId: schema.quotes.orderId, dealId: schema.quotes.dealId }).from(schema.quotes).where(eq(schema.quotes.id, quoteId));
  if (!q) return;
  assertBiz(s, "homestory");
  if (q.orderId) await assertOrderId(s, q.orderId);
  if (q.dealId) await assertDealId(s, q.dealId);
}
/** Абонемент — всегда Polar; плюс клиент абонемента. */
export async function assertPassId(s: Session, passId: string): Promise<void> {
  if (!UUID.test(passId)) return;
  const [p] = await db().select({ contactId: schema.passes.contactId }).from(schema.passes).where(eq(schema.passes.id, passId));
  if (!p) return;
  assertBiz(s, "polar");
  await assertContactBiz(s, p.contactId);
}
/** Задача: её предприятие (задачи без предприятия — общие). */
export async function assertTaskId(s: Session, taskId: string): Promise<void> {
  if (!UUID.test(taskId)) return;
  const [r] = await db().select({ business: schema.tasks.business }).from(schema.tasks).where(eq(schema.tasks.id, taskId));
  if (r) assertBiz(s, r.business);
}

/** Создание и правка записи со ссылками: предприятие из тела и предприятия связанных клиента, сделки, заказа, разговора. */
export async function assertLinks(s: Session, l: { business?: Biz | string | null; contactId?: string | null; dealId?: string | null; orderId?: string | null; conversationId?: string | null }): Promise<void> {
  assertBiz(s, l.business);
  await assertContactBiz(s, l.contactId);
  await assertDealId(s, l.dealId);
  await assertOrderId(s, l.orderId);
  await assertConversationId(s, l.conversationId);
}
/** Решение (карточка): его предприятие. */
export async function assertApprovalId(s: Session, approvalId: string | null | undefined): Promise<void> {
  if (!approvalId || !UUID.test(approvalId)) return;
  const [a] = await db().select({ business: schema.approvals.business }).from(schema.approvals).where(eq(schema.approvals.id, approvalId));
  if (a) assertBiz(s, a.business);
}
/** Любая таблица с колонками `id` и `business`: предприятие строки. Нет строки — молчим (маршрут сам ответит 404). */
export async function assertRowBiz(s: Session, table: { id: AnyPgColumn; business: AnyPgColumn }, id: string | null | undefined): Promise<void> {
  if (!id || !UUID.test(id)) return;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [r] = (await db().select({ business: table.business }).from(table as any).where(eq(table.id, id))) as { business: string | null }[];
  if (r) assertBiz(s, r.business);
}
/** Объект из реестра `@/lib/entities` (задача, клиент, сделка, заказ, пост, рассылка…): его предприятие. */
export async function assertEntityBiz(s: Session, type: string, id: string): Promise<void> {
  const { isEntityType, entityDef } = await import("@/lib/entities");
  if (!isEntityType(type)) return;
  const d = entityDef(type);
  const row = await d.load(id).catch(() => null);
  if (!row) return;
  if (type === "contact") return assertAnyBiz(s, (row as { businesses?: string[] }).businesses);
  assertBiz(s, d.business(row));
}
/** Шаблон задачи по ключу: его предприятие (общие шаблоны — для всех). */
export async function assertTaskTemplateBiz(s: Session, key: string): Promise<void> {
  const [r] = await db().select({ business: schema.taskTemplates.business }).from(schema.taskTemplates).where(eq(schema.taskTemplates.key, key));
  if (r) assertBiz(s, r.business);
}
