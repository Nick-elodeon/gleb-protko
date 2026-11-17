/**
 * Entity registry (SPEC §4.1). Everything polymorphic — comments, attachments, history, subscriptions, notifications,
 * approvals — resolves `{type, id}` only through here: label, link, loader, business, title, human field labels, access.
 *
 *   entityHref("order", id)          → "/orders/<id>"
 *   await loadEntity("task", id)     → row | null
 *   await entityRef("deal", id)      → { type, id, label, title, href, business } | null
 */
import { eq } from "drizzle-orm";
import { db, schema } from "./db";
import type { Business } from "./db/schema";
import { can, type CanSession, type Resource } from "./auth/can";
import { fmtMoney, toCents } from "./money";
import { dm } from "./time";

export type DataClass = "C0" | "C1" | "C2" | "C3" | "C4";
export type FieldMeta = { label: string; editable?: boolean; class?: DataClass; kind?: "money" | "date" | "text" | "user" | "status" };

export type EntityDef<Row = Record<string, unknown>> = {
  type: string;
  /** Russian name of the type: «Задача», «Заказ»… */
  label: string;
  /** Link to the card. `row` lets types whose page depends on a parent (quote → order) build a precise link. */
  href: (id: string, row?: Row) => string;
  load: (id: string) => Promise<Row | null>;
  business: (row: Row) => Business | null;
  title: (row: Row) => string;
  /** Field labels for the history («было → стало»), editability and data class. */
  fields: Record<string, FieldMeta>;
  /** People the row belongs to — staff may act only on their own (can()). */
  owners?: (row: Row) => Resource["ownerIds"];
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REGISTRY = new Map<string, EntityDef>();

export function registerEntity<Row>(def: EntityDef<Row>): void {
  REGISTRY.set(def.type, def as unknown as EntityDef);
}

export class UnknownEntityType extends Error {
  constructor(public type: string) {
    super(`Неизвестный тип объекта: ${type}`);
  }
}

export function entityDef(type: string): EntityDef {
  const d = REGISTRY.get(type);
  if (!d) throw new UnknownEntityType(type);
  return d;
}

export const entityTypes = () => [...REGISTRY.keys()];
export const isEntityType = (type: string) => REGISTRY.has(type);

export function entityHref(type: string, id: string, row?: unknown): string {
  return entityDef(type).href(id, row as Record<string, unknown> | undefined);
}

export async function loadEntity(type: string, id: string): Promise<Record<string, unknown> | null> {
  return entityDef(type).load(id);
}

export type EntityRef = { type: string; id: string; label: string; title: string; href: string; business: Business | null };

/** Everything a chip / notification / feed item needs. Null when the object no longer exists. */
export async function entityRef(type: string, id: string): Promise<EntityRef | null> {
  const d = entityDef(type);
  const row = await d.load(id);
  if (!row) return null;
  return { type, id, label: d.label, title: d.title(row), href: d.href(id, row), business: d.business(row) };
}

/** Access check on a loaded row through can(). */
export function canOnEntity(session: CanSession, action: "entity.read" | "entity.write" | "comment.create" | "attachment.read", type: string, row: Record<string, unknown>): boolean {
  const d = entityDef(type);
  return can(session, action, { type, business: d.business(row), ownerIds: d.owners?.(row) });
}

// ------------------------------------------------------------------ loaders

type Tbl = typeof schema.tasks | typeof schema.contacts | typeof schema.deals | typeof schema.orders | typeof schema.quotes
  | typeof schema.passes | typeof schema.payments | typeof schema.conversations | typeof schema.posts | typeof schema.campaigns | typeof schema.assets;

function byUuid<T extends Tbl>(table: T) {
  return async (id: string) => {
    if (!UUID.test(id)) return null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const [row] = await db().select().from(table as any).where(eq((table as any).id, id));
    return (row ?? null) as T["$inferSelect"] | null;
  };
}

const COMMON_DATES: Record<string, FieldMeta> = { createdAt: { label: "Создано", kind: "date" } };
const short = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

registerEntity<typeof schema.tasks.$inferSelect>({
  type: "task", label: "Задача",
  href: (id, row) => (typeof row?.number === "number" ? `/tasks/${row.number}` : `/tasks?task=${id}`),
  load: byUuid(schema.tasks),
  business: (r) => r.business,
  title: (r) => r.title,
  owners: (r) => ({ assigneeId: r.assigneeId, createdBy: r.createdBy }),
  fields: {
    title: { label: "Название", editable: true, class: "C1" }, status: { label: "Статус", editable: true, kind: "status" },
    priority: { label: "Приоритет", editable: true }, dueAt: { label: "Срок", editable: true, kind: "date" },
    assigneeId: { label: "Исполнитель", editable: true, kind: "user" }, description: { label: "Описание", editable: true, class: "C2" },
    draft: { label: "Текст сообщения", editable: true, class: "C2" }, labels: { label: "Метки", editable: true },
    remindAt: { label: "Напоминание", editable: true, kind: "date" }, business: { label: "Бизнес", editable: true },
    blockedReason: { label: "Что мешает", editable: true }, ...COMMON_DATES,
  },
});

registerEntity<typeof schema.contacts.$inferSelect>({
  type: "contact", label: "Клиент",
  href: (id) => `/crm/contacts/${id}`,
  load: byUuid(schema.contacts),
  // A client may belong to both businesses: only a single-business client is restricted by business.
  business: (r) => (r.businesses.length === 1 ? r.businesses[0] : null),
  title: (r) => r.name || r.phone || r.email || "Без имени",
  fields: {
    name: { label: "Имя", editable: true, class: "C2" }, phone: { label: "Телефон", editable: true, class: "C2" },
    email: { label: "E-mail", editable: true, class: "C2" }, address: { label: "Адрес", editable: true, class: "C2" },
    language: { label: "Язык", editable: true }, tags: { label: "Метки", editable: true }, note: { label: "Заметка", editable: true, class: "C2" },
    ...COMMON_DATES,
  },
});

registerEntity<typeof schema.deals.$inferSelect>({
  type: "deal", label: "Сделка",
  href: (id) => `/crm/deals/${id}`,
  load: byUuid(schema.deals),
  business: (r) => r.business,
  title: (r) => r.title,
  owners: (r) => ({ managerId: r.ownerId }),
  fields: {
    title: { label: "Название", editable: true }, stage: { label: "Этап", editable: true, kind: "status" },
    status: { label: "Статус", editable: true, kind: "status" }, value: { label: "Сумма", editable: true, kind: "money" },
    ownerId: { label: "Ответственный", editable: true, kind: "user" }, lostReason: { label: "Причина проигрыша", editable: true },
    expectedAt: { label: "Ожидаемая дата", editable: true, kind: "date" }, ...COMMON_DATES,
  },
});

registerEntity<typeof schema.orders.$inferSelect>({
  type: "order", label: "Заказ",
  href: (id) => `/orders/${id}`,
  load: byUuid(schema.orders),
  business: () => "homestory",
  title: (r) => `Заказ №${r.number}`,
  owners: (r) => ({ assigneeId: r.assigneeId }),
  fields: {
    stage: { label: "Этап", editable: true, kind: "status" }, address: { label: "Адрес", editable: true, class: "C2" },
    total: { label: "Сумма", kind: "money" }, prepaid: { label: "Предоплата", kind: "money" }, paid: { label: "Оплачено", kind: "money" },
    measureAt: { label: "Замер", editable: true, kind: "date" }, pickupAt: { label: "Забор", editable: true, kind: "date" },
    dueAt: { label: "Срок", editable: true, kind: "date" }, deliveryAt: { label: "Доставка", editable: true, kind: "date" },
    assigneeId: { label: "Ответственный", editable: true, kind: "user" }, note: { label: "Заметка", editable: true, class: "C2" },
    fabricStatus: { label: "Ткань", editable: true }, ...COMMON_DATES,
  },
});

registerEntity<typeof schema.quotes.$inferSelect>({
  type: "quote", label: "КП",
  href: (id, r) => (r?.orderId ? `/orders/${r.orderId}/quote` : r?.dealId ? `/crm/deals/${r.dealId}` : `/orders?quote=${id}`),
  load: byUuid(schema.quotes),
  business: () => "homestory",
  title: (r) => `КП ${r.number}${r.version > 1 ? ` v${r.version}` : ""}`,
  owners: (r) => ({ createdBy: r.createdBy }),
  fields: {
    lines: { label: "Позиции", editable: true }, discountPercent: { label: "Скидка, %", editable: true },
    prepayPercent: { label: "Предоплата, %", editable: true }, status: { label: "Статус", kind: "status" },
    validUntil: { label: "Действует до", editable: true, kind: "date" }, terms: { label: "Условия", editable: true }, ...COMMON_DATES,
  },
});

registerEntity<typeof schema.bookings.$inferSelect>({
  type: "booking", label: "Запись",
  href: (id) => `/bookings?booking=${encodeURIComponent(id)}`,
  load: async (id) => {
    if (!id || id.length > 200) return null;
    const [row] = await db().select().from(schema.bookings).where(eq(schema.bookings.id, id));
    return row ?? null;
  },
  business: () => "polar",
  title: (r) => `${r.serviceTitle || "Запись"}, ${dm(r.startsAt, true)}`,
  owners: (r) => ({ createdBy: r.createdBy }),
  fields: {
    startsAt: { label: "Начало", editable: true, kind: "date" }, endsAt: { label: "Конец", editable: true, kind: "date" },
    status: { label: "Статус", editable: true, kind: "status" }, guests: { label: "Гостей", editable: true },
    resourceKey: { label: "Ресурс", editable: true }, serviceKey: { label: "Услуга", editable: true },
    amount: { label: "Сумма", kind: "money" }, passId: { label: "Абонемент" },
  },
});

registerEntity<typeof schema.passes.$inferSelect>({
  type: "pass", label: "Абонемент",
  href: (id) => `/bookings/passes?pass=${id}`,
  load: byUuid(schema.passes),
  business: () => "polar",
  title: (r) => r.title,
  fields: {
    title: { label: "Название", editable: true }, sessionsTotal: { label: "Сеансов", editable: true },
    validUntil: { label: "Действует до", editable: true, kind: "date" }, price: { label: "Цена", kind: "money" },
    status: { label: "Статус", editable: true, kind: "status" }, ...COMMON_DATES,
  },
});

registerEntity<typeof schema.payments.$inferSelect>({
  type: "payment", label: "Платёж",
  href: (id) => `/finance?pay=${id}`,
  load: byUuid(schema.payments),
  business: (r) => r.business,
  title: (r) => `Платёж ${fmtMoney(toCents(r.amount))}`,
  owners: (r) => ({ createdBy: r.createdBy }),
  fields: {
    amount: { label: "Сумма", kind: "money" }, method: { label: "Способ" }, kind: { label: "Тип" },
    paidAt: { label: "Дата оплаты", kind: "date" }, note: { label: "Комментарий" }, voidedAt: { label: "Аннулирован", kind: "date" },
  },
});

registerEntity<typeof schema.conversations.$inferSelect>({
  type: "conversation", label: "Диалог",
  href: (id) => `/inbox/${id}`,
  load: byUuid(schema.conversations),
  business: (r) => r.business,
  title: (r) => short(r.lastPreview || "Диалог"),
  owners: (r) => ({ assigneeId: r.assigneeId }),
  fields: { status: { label: "Статус", editable: true, kind: "status" }, assigneeId: { label: "Ответственный", editable: true, kind: "user" } },
});

registerEntity<typeof schema.posts.$inferSelect>({
  type: "post", label: "Пост",
  href: (id) => `/content/posts/${id}`,
  load: byUuid(schema.posts),
  business: (r) => r.business,
  title: (r) => short(r.caption || r.brief || "Пост без текста"),
  owners: (r) => ({ createdBy: r.createdBy }),
  fields: {
    caption: { label: "Текст", editable: true, class: "C0" }, status: { label: "Статус", kind: "status" },
    scheduledAt: { label: "Публикация", editable: true, kind: "date" }, format: { label: "Формат", editable: true }, ...COMMON_DATES,
  },
});

registerEntity<typeof schema.campaigns.$inferSelect>({
  type: "campaign", label: "Рассылка",
  href: (id) => `/campaigns/${id}`,
  load: byUuid(schema.campaigns),
  business: (r) => r.business,
  title: (r) => r.name,
  fields: {
    name: { label: "Название", editable: true }, text: { label: "Текст", editable: true }, status: { label: "Статус", kind: "status" },
    scheduledAt: { label: "Отправка", editable: true, kind: "date" }, ...COMMON_DATES,
  },
});

registerEntity<typeof schema.assets.$inferSelect>({
  type: "asset", label: "Файл",
  href: (id) => `/content/studio?asset=${id}`,
  load: byUuid(schema.assets),
  business: () => null,
  title: (r) => r.originalName || ({ image: "Фото", video: "Видео", audio: "Аудио", document: "Документ", other: "Файл" } as const)[r.kind],
  owners: (r) => ({ createdBy: r.createdBy }),
  fields: { originalName: { label: "Имя файла" }, tags: { label: "Метки", editable: true }, description: { label: "Описание" }, ...COMMON_DATES },
});

// Wave 2B: the `approval` type (SPEC §4.1). Registered here, not via an import of @/lib/approvals/entity, to avoid a
// circular import (that file used to call registerEntity from entities.ts).
registerEntity<typeof schema.approvals.$inferSelect>({
  type: "approval", label: "Решение",
  href: (id) => `/decisions?open=${id}`,
  load: async (id) => (UUID.test(id) ? ((await db().select().from(schema.approvals).where(eq(schema.approvals.id, id)))[0] ?? null) : null),
  business: (r) => r.business,
  title: (r) => r.title,
  fields: {
    status: { label: "Статус", kind: "status" }, comment: { label: "Комментарий" }, rejectReason: { label: "Причина отказа" },
    snoozedUntil: { label: "Отложено до", kind: "date" }, assigneeUserId: { label: "Передано", kind: "user" },
  },
});

// Wave 3 (3B): the lab card, in every process (history, comments, files, search). entity-def.ts does not import this file.
import { labItemEntityDef } from "@/lib/lab/entity-def";
registerEntity(labItemEntityDef);

// Wave 4 (4B): the feedback card (history, comments, chips). entity-def.ts does not import this file.
import { feedbackEntityDef } from "@/lib/feedback/entity-def";
registerEntity(feedbackEntityDef);

// Wave 5 (package A): content cards (idea, version, lesson, trend, plan run, delivery, connection, ads analysis, SEO run,
// brand knowledge). entity-defs.ts does not import this file.
import { CONTENT_ENTITY_DEFS } from "@/lib/content/entity-defs";
for (const d of CONTENT_ENTITY_DEFS) registerEntity(d);

// Wave 5 (package 5C): invoice and expense cards. billing/entity-defs.ts does not import this file.
import { invoiceEntityDef, expenseEntityDef, monthCloseEntityDef } from "@/lib/billing/entity-defs";
registerEntity(invoiceEntityDef);
registerEntity(expenseEntityDef);
// Wave 6A: bank statement and line cards.
import { bankStatementEntityDef, bankLineEntityDef } from "@/lib/billing/entity-defs";
registerEntity(bankStatementEntityDef);
registerEntity(bankLineEntityDef);
// Wave 6 (6B): the month close card.
registerEntity(monthCloseEntityDef);
// Wave 5 (package E): the client request and the retention report (history of the audit rows, approval chips).
import { DATA_ENTITY_DEFS } from "@/lib/data/entity-defs";
for (const d of DATA_ENTITY_DEFS) registerEntity(d);
