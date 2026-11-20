/**
 * Отключение сотрудника: что у него осталось в работе и кому это передать (D15, пакет «Команда»).
 * Передаётся: открытые задачи, открытые сделки, открытые переписки, заказы в работе. Принимающий должен работать в том же бизнесе,
 * иначе строка остаётся и владельцу напоминает карточка в «Решения» (часть дел не передана).
 */
import { and, eq, isNull, like, ne, notInArray, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business, User } from "../db/schema";
import type { Tx } from "../mutate";
import { mutate, userActor } from "../mutate";
import { notify } from "../notify";
import { NotFound, UserError } from "../crm/errors";
import { t } from "@/i18n";

export type Work = { tasks: number; deals: number; conversations: number; orders: number; total: number };
export const EMPTY_WORK: Work = { tasks: 0, deals: 0, conversations: 0, orders: 0, total: 0 };
const sum = (w: Omit<Work, "total">): Work => ({ ...w, total: w.tasks + w.deals + w.conversations + w.orders });

type Db = Pick<ReturnType<typeof db>, "select">;

const openTask = (id: string) => and(eq(schema.tasks.assigneeId, id), notInArray(schema.tasks.status, ["done", "cancelled"]));
const openDeal = (id: string) => and(eq(schema.deals.ownerId, id), eq(schema.deals.status, "open"));
const openConv = (id: string) => and(eq(schema.conversations.assigneeId, id), ne(schema.conversations.status, "closed"));
const openOrder = (id: string) => and(eq(schema.orders.assigneeId, id), notInArray(schema.orders.stage, ["done", "cancelled"]));

/** Сколько дел висит на человеке. */
export async function workOf(userId: string, q: Db = db()): Promise<Work> {
  const cnt = sql<number>`count(*)::int`;
  const [[a], [b], [c], [d]] = await Promise.all([
    q.select({ n: cnt }).from(schema.tasks).where(openTask(userId)),
    q.select({ n: cnt }).from(schema.deals).where(openDeal(userId)),
    q.select({ n: cnt }).from(schema.conversations).where(openConv(userId)),
    q.select({ n: cnt }).from(schema.orders).where(openOrder(userId)),
  ]);
  return sum({ tasks: a?.n ?? 0, deals: b?.n ?? 0, conversations: c?.n ?? 0, orders: d?.n ?? 0 });
}

/** Люди, которым можно передать дела: активные, кроме самого человека. */
export async function handoverCandidates(exceptId: string) {
  const u = schema.users;
  const rows = await db().select({ id: u.id, name: u.name, email: u.email, job: u.job, businesses: u.businesses }).from(u).where(and(eq(u.active, true), ne(u.id, exceptId))).orderBy(u.createdAt);
  return rows.map((r) => ({ id: r.id, name: r.name || r.email, job: r.job, businesses: r.businesses as Business[] }));
}

const covers = (to: User, biz: Business | null) => !biz || to.role === "owner" || to.businesses.includes(biz);

/**
 * Передать открытые дела `from` → `to` в транзакции вызывающего. Возвращает, сколько передано и сколько осталось
 * (не передаётся то, что принимающий по бизнесу вести не может).
 */
export async function transferWork(tx: Tx, from: User, to: User, actorId: string): Promise<{ moved: Work; left: Work }> {
  const label = t("team.handover.label", { name: from.name || from.email });
  const moved = { tasks: 0, deals: 0, conversations: 0, orders: 0 };
  const actor = userActor(actorId);

  const tasks = await tx.select({ id: schema.tasks.id, business: schema.tasks.business }).from(schema.tasks).where(openTask(from.id));
  for (const r of tasks.filter((x) => covers(to, x.business))) {
    await tx.update(schema.tasks).set({ assigneeId: to.id, labels: sql`array_append(array_remove(${schema.tasks.labels}, ${label}), ${label})`, updatedAt: new Date() }).where(eq(schema.tasks.id, r.id));
    await mutate(tx, { entityType: "task", entityId: r.id, actor, changes: { assigneeId: [from.id, to.id], labels: [null, label] }, event: { name: "task.assigned", data: { from: from.id, to: to.id }, business: r.business } });
    moved.tasks++;
  }
  const deals = await tx.select({ id: schema.deals.id, business: schema.deals.business }).from(schema.deals).where(openDeal(from.id));
  for (const r of deals.filter((x) => covers(to, x.business))) {
    await tx.update(schema.deals).set({ ownerId: to.id }).where(eq(schema.deals.id, r.id));
    await mutate(tx, { entityType: "deal", entityId: r.id, actor, changes: { ownerId: [from.id, to.id] } });
    moved.deals++;
  }
  const convs = await tx.select({ id: schema.conversations.id, business: schema.conversations.business }).from(schema.conversations).where(openConv(from.id));
  for (const r of convs.filter((x) => covers(to, x.business))) {
    await tx.update(schema.conversations).set({ assigneeId: to.id }).where(eq(schema.conversations.id, r.id));
    await mutate(tx, { entityType: "conversation", entityId: r.id, actor, changes: { assigneeId: [from.id, to.id] } });
    moved.conversations++;
  }
  const orders = await tx.select({ id: schema.orders.id }).from(schema.orders).where(openOrder(from.id));
  if (covers(to, "homestory")) {
    for (const r of orders) {
      await tx.update(schema.orders).set({ assigneeId: to.id }).where(eq(schema.orders.id, r.id));
      await mutate(tx, { entityType: "order", entityId: r.id, actor, changes: { assigneeId: [from.id, to.id] } });
      moved.orders++;
    }
  }
  const mv = sum(moved);
  const left = await workOf(from.id, tx as unknown as Db);
  return { moved: mv, left };
}

/** Текст «3 задачи, 2 заявки…» без нулей. */
export function workLine(w: Work): string {
  const parts: string[] = [];
  if (w.tasks) parts.push(t("team.work.tasks", { n: w.tasks }));
  if (w.deals) parts.push(t("team.work.deals", { n: w.deals }));
  if (w.conversations) parts.push(t("team.work.conversations", { n: w.conversations }));
  if (w.orders) parts.push(t("team.work.orders", { n: w.orders }));
  return parts.join(", ");
}

/** Карточка владельцам: «Передайте дела Ивана». Одна на человека, пока дела не переданы. */
export async function raiseHandoverCard(tx: Tx, from: User, work: Work): Promise<string[]> {
  if (!work.total) return [];
  const owners = await tx.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.role, "owner"), eq(schema.users.active, true), ne(schema.users.id, from.id)));
  if (!owners.length) return [];
  return notify(tx, {
    to: owners.map((o) => o.id), kind: "team_handover", entity: null, actorId: null,
    title: t("team.handover.cardTitle", { name: from.name || from.email }),
    body: t("team.handover.cardBody", { work: workLine(work) }),
    actions: [{ key: "open", label: t("team.handover.cardAction") }],
    dedupeKey: `handover:${from.id}:${from.disabledAt?.getTime() ?? Date.now()}`,
  });
}

/** Дела переданы целиком: карточка закрывается у всех владельцев. */
export async function resolveHandoverCard(tx: Tx, fromId: string): Promise<void> {
  const n = schema.notifications;
  await tx.update(n).set({ resolvedAt: new Date(), readAt: sql`coalesce(${n.readAt}, now())` })
    .where(and(eq(n.kind, "team_handover"), like(n.dedupeKey, `handover:${fromId}:%`), isNull(n.resolvedAt)));
}

/** Передача по просьбе владельца (кнопка на карточке): человек уже отключён или ещё работает. */
export async function handOver(fromId: string, toId: string, actorId: string): Promise<{ moved: Work; left: Work; notificationIds: string[] }> {
  if (fromId === toId) throw new UserError(t("team.err.sameUser"), 422);
  const [from] = await db().select().from(schema.users).where(eq(schema.users.id, fromId));
  if (!from) throw new NotFound(t("team.err.notFound"));
  const [to] = await db().select().from(schema.users).where(eq(schema.users.id, toId));
  if (!to || !to.active) throw new UserError(t("team.err.handoverTarget"), 422);
  return db().transaction(async (tx) => {
    const r = await transferWork(tx as unknown as Tx, from, to, actorId);
    const ids = await notifyReceiver(tx as unknown as Tx, from, to, r.moved, actorId);
    if (!r.left.total) await resolveHandoverCard(tx as unknown as Tx, fromId);
    return { ...r, notificationIds: ids };
  });
}

/** Тому, кто принял дела: одно сообщение «Вам переданы…» (не пункт «Ждут меня»). */
export async function notifyReceiver(tx: Tx, from: User, to: User, moved: Work, actorId: string): Promise<string[]> {
  if (!moved.total) return [];
  return notify(tx, {
    to: to.id, kind: "watcher_update", actorId, entity: null,
    title: t("team.handover.receivedTitle", { name: from.name || from.email, work: workLine(moved) }),
    body: t("team.handover.receivedBody", { name: from.name || from.email }),
    actions: [], dedupeKey: `handover:${from.id}:${to.id}:${Math.floor(Date.now() / 60_000)}`,
  });
}

