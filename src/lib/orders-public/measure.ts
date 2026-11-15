/**
 * `/measure/<token>`: клиент отмечает удобные окна для замера, оставляет адрес и комментарий → задача менеджеру.
 * Окна — «утро / день / вечер» на ближайшие 14 дней (без воскресений), время по Риге. Ничего не бронируется само:
 * менеджер связывается с клиентом и подтверждает время.
 */
import { and, eq, notInArray } from "drizzle-orm";
import { z } from "zod";
import { formOptional } from "../links";
import { schema } from "../db";
import { createTask, CLOSED_STATUSES } from "../crm/tasks";
import { emit, mutate, type Actor, type Tx } from "../mutate";
import { addRigaDays, ymd } from "../time";
import { PublicError } from "../quote-public";

export const MEASURE_WINDOWS = [
  { key: "morning", label: "утро", range: "9:00–12:00" },
  { key: "day", label: "день", range: "12:00–15:00" },
  { key: "evening", label: "вечер", range: "15:00–18:00" },
] as const;
export type WindowKey = (typeof MEASURE_WINDOWS)[number]["key"];
export const MEASURE_DAYS = 14;

export type SlotDay = { date: string; weekday: string; label: string };
const WD = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
const MONTH = ["янв", "фев", "мар", "апр", "мая", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];

const dayOf = (date: string): SlotDay => {
  const d = new Date(`${date}T12:00:00Z`);
  return { date, weekday: WD[d.getUTCDay()], label: `${d.getUTCDate()} ${MONTH[d.getUTCMonth()]}` };
};

/** Дни для выбора: со следующего по Риге, без воскресений. */
export function slotDays(now = new Date()): SlotDay[] {
  const out: SlotDay[] = [];
  for (let i = 1; out.length < 12 && i <= MEASURE_DAYS; i++) {
    const date = ymd(addRigaDays(now, i));
    if (new Date(`${date}T12:00:00Z`).getUTCDay() !== 0) out.push(dayOf(date));
  }
  return out;
}

const SLOT_RE = /^(\d{4}-\d{2}-\d{2}):(morning|day|evening)$/;
export const slotValue = (date: string, w: WindowKey) => `${date}:${w}`;

/** Проверенные слоты (только из предложенных дней), отсортированные. Чужое/выдуманное значение — ошибка 422. */
export function parseSlots(raw: unknown, now = new Date()): string[] {
  const list = (Array.isArray(raw) ? raw : raw === undefined || raw === "" ? [] : [raw]).map(String);
  const allowed = new Set(slotDays(now).map((d) => d.date));
  const out = new Set<string>();
  for (const v of list) {
    const m = SLOT_RE.exec(v);
    if (!m || !allowed.has(m[1])) throw new PublicError(422, "Выберите окна из списка: страница устарела, обновите её.");
    out.add(v);
  }
  return [...out].sort();
}

export function describeSlots(slots: string[]): string {
  const byDay = new Map<string, string[]>();
  for (const s of slots) {
    const m = SLOT_RE.exec(s);
    if (!m) continue;
    const w = MEASURE_WINDOWS.find((x) => x.key === m[2])!;
    byDay.set(m[1], [...(byDay.get(m[1]) ?? []), `${w.label} ${w.range}`]);
  }
  return [...byDay].map(([date, ws]) => { const d = dayOf(date); return `${d.weekday} ${d.label}: ${ws.join(", ")}`; }).join("\n");
}

export const MeasureForm = z.object({
  slot: z.preprocess((v) => (v === undefined || v === "" ? [] : v), z.union([z.string(), z.array(z.string())]).transform((v) => (Array.isArray(v) ? v : [v]))),
  address: z.string().trim().min(5, "Укажите адрес: улица, дом, квартира, город.").max(300),
  comment: formOptional(z.string().trim().max(1000)),
});
export type MeasureData = z.infer<typeof MeasureForm>;

/**
 * Одна транзакция: задача менеджеру («Согласовать замер»), комментарий в заказе, событие `measure.request_submitted`.
 * Повторная отправка той же ссылкой обновляет открытую задачу, а не плодит новые. Пустой адрес в заказе заполняется.
 */
export async function submitMeasureRequest(tx: Tx, link: { id: string; refType: string; refId: string }, data: MeasureData, actor: Actor, now = new Date()) {
  const slots = parseSlots(data.slot, now);
  if (!slots.length) throw new PublicError(422, "Отметьте хотя бы одно удобное окно.");
  let order: typeof schema.orders.$inferSelect | undefined, dealId: string | null = null, contactId: string | null = null;
  if (link.refType === "order") {
    [order] = await tx.select().from(schema.orders).where(eq(schema.orders.id, link.refId));
    if (!order) throw new PublicError(410, "gone");
    dealId = order.dealId; contactId = order.contactId;
  } else if (link.refType === "deal") {
    const [d] = await tx.select().from(schema.deals).where(eq(schema.deals.id, link.refId));
    if (!d) throw new PublicError(410, "gone");
    dealId = d.id; contactId = d.contactId;
  } else throw new PublicError(410, "gone");
  const [contact] = contactId ? await tx.select({ name: schema.contacts.name }).from(schema.contacts).where(eq(schema.contacts.id, contactId)) : [];

  let assigneeId = order?.assigneeId ?? null;
  if (!assigneeId && dealId) {
    const [d] = await tx.select({ owner: schema.deals.ownerId }).from(schema.deals).where(eq(schema.deals.id, dealId));
    assigneeId = d?.owner ?? null;
  }
  if (!assigneeId) {
    const [o] = await tx.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.role, "owner"), eq(schema.users.active, true))).limit(1);
    assigneeId = o?.id ?? null;
  }
  const text = describeSlots(slots);
  const description = [`Клиент отметил удобные окна для замера (время по Риге):`, text, `Адрес: ${data.address}`, data.comment ? `Комментарий клиента: ${data.comment}` : null,
    `Свяжитесь с клиентом и подтвердите время.`].filter(Boolean).join("\n");
  const refKey = `measure_req:${link.id}`;
  const [open] = await tx.select().from(schema.tasks).where(and(eq(schema.tasks.refKey, refKey), notInArray(schema.tasks.status, CLOSED_STATUSES)));
  let taskId: string;
  if (open) {
    await tx.update(schema.tasks).set({ description }).where(eq(schema.tasks.id, open.id));
    await mutate(tx, { entityType: "task", entityId: open.id, actor, changes: { description: [open.description, description] } });
    taskId = open.id;
  } else {
    // Закрытая задача с тем же refKey (замер уже согласовали, клиент пишет снова): новая получает свой ключ.
    const [any] = await tx.select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.refKey, refKey));
    const t = await createTask(tx, {
      title: `Согласовать замер${contact?.name ? `: ${contact.name}` : ""}`.slice(0, 300), description, business: "homestory", assigneeId, contactId, dealId, orderId: order?.id ?? null,
      dueAt: new Date(now.getTime() + 4 * 3_600_000), priority: "high", refKey: any ? `${refKey}:${now.getTime()}` : refKey,
    }, actor);
    taskId = t.id;
  }
  await tx.insert(schema.comments).values({
    entityType: order ? "order" : "deal", entityId: order?.id ?? dealId!, authorKind: "system", authorId: null,
    body: `Клиент выбрал окна для замера по ссылке:\n${text}\nАдрес: ${data.address}${data.comment ? `\nКомментарий: ${data.comment}` : ""}`.slice(0, 4000),
  });
  if (order && !order.address.trim()) {
    await tx.update(schema.orders).set({ address: data.address }).where(and(eq(schema.orders.id, order.id), eq(schema.orders.address, "")));
    await mutate(tx, { entityType: "order", entityId: order.id, actor, changes: { address: ["", data.address] } });
  }
  await emit(tx, "measure.request_submitted", {
    data: { orderId: order?.id ?? null, dealId, taskId, slots: slots.length }, entity: order ? { type: "order", id: order.id } : { type: "deal", id: dealId! }, business: "homestory", actor,
  });
  return { taskId };
}
