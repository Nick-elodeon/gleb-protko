"use server";
/**
 * Действия карточки заказа (1D): замер с проверкой диапазонов, подзадачи из шаблона `hs.sewing`, «Задача по заказу», подзадача готова.
 * Задачи создаёт сервис 1A (`createTaskForEntity`).
 */
import { revalidatePath } from "next/cache";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/lib/db";
import type { OrderItem } from "@/lib/db/schema";
import { requireSession } from "@/lib/auth";
import { updateOrderFields } from "@/lib/orders";
import { logActivity } from "@/lib/crm/service";
import { emit, mutate, userActor, withTx } from "@/lib/mutate";
import { createTaskForEntity, setTaskStatus, type TaskInput } from "@/lib/crm/tasks";
import { rangeIssues } from "@/components/orders/measure-rules";
import { t as tl } from "@/i18n";
import { withUserLocale } from "@/i18n/server";

export type ActionResult = { ok: true; message?: string; warn?: boolean } | { ok: false; error: string };
const fail = (e: unknown): ActionResult => ({ ok: false, error: e instanceof z.ZodError ? tl("orders.idActions.provertePolya") + e.issues.map((i) => i.message).join("; ") : e instanceof Error ? e.message : tl("orders.idActions.nePoluchilos") });

const Item = z.object({
  room: z.string().max(80), windows: z.number().int().min(0).max(50), kind: z.string().max(80),
  widthCm: z.number().positive().max(10000).optional(), heightCm: z.number().positive().max(10000).optional(),
  fabric: z.string().max(120).optional(), pleat: z.string().max(60).optional(), note: z.string().max(500).optional(),
  price: z.number().min(0).max(10_000_000).optional(),
});

async function order(id: string) {
  const [o] = await db().select().from(schema.orders).where(eq(schema.orders.id, z.string().uuid().parse(id)));
  if (!o) throw new Error(tl("orders.idActions.zakazNeNaydenVozmozhno"));
  return o;
}

/** Сохранить таблицу замера. Значения вне диапазона сохраняются (бывают нестандартные окна), но возвращаются предупреждением. */
async function saveMeasurementImpl(orderId: string, raw: OrderItem[], done = false): Promise<ActionResult> {
  try {
    const s = await requireSession("editor");
    const o = await order(orderId);
    const items = z.array(Item).max(40).parse(raw).filter((i) => i.room.trim() || i.kind.trim() || i.widthCm || i.heightCm).map((i) => ({ ...i, room: i.room.trim(), kind: i.kind.trim() }));
    await updateOrderFields(o.id, { items }, s.name);
    await withTx((tx) => mutate(tx, { entityType: "order", entityId: o.id, actor: userActor(s.userId), changes: { items: [o.items.length, items.length] } }));
    const warn = items.flatMap((it, i) => rangeIssues(it).map((t) => tl("orders.idActions.stroka", { i: i + 1, t })));
    if (done) {
      if (!items.some((i) => i.widthCm && i.heightCm)) return { ok: false, error: tl("orders.idActions.zamerNeGotovNi") };
      await withTx((tx) => emit(tx, "order.measurement_recorded", { data: { orderId: o.id, items: items.length }, entity: { type: "order", id: o.id }, business: "homestory", actor: userActor(s.userId) }));
      await logActivity(o.contactId, "order", tl("orders.idActions.zakazZamerZapisanPoz", { number: o.number, length: items.length }), { business: "homestory", ref: `order:${o.id}`, actor: s.name });
    }
    revalidatePath(`/orders/${o.id}`);
    return { ok: true, warn: warn.length > 0, message: warn.length ? tl("orders.idActions.sohranenoProverteRazmery", { warn: warn.join("; ") }) : done ? tl("orders.idActions.zamerZapisan") : tl("orders.idActions.zamerSohranen") };
  } catch (e) { return fail(e); }
}

/** Задача по заказу через сервис 1A: связь с заказом, клиентом и сделкой, подписки, уведомление исполнителю, аудит и `task.created`. */
async function createOrderLinkedTask(orderId: string, input: TaskInput, actorId: string) {
  const o = await order(orderId);
  return withTx((tx) => createTaskForEntity(tx, { type: "order", id: o.id }, { contactId: o.contactId, dealId: o.dealId, ...input }, userActor(actorId)));
}

/** Этапы «Пошив: полный цикл»: главная задача + подзадачи шаблона `hs.sewing` (исполнители по должности — в `applyTemplate`). Повторно не создаёт. */
async function applySewingTemplateImpl(orderId: string): Promise<ActionResult> {
  try {
    const s = await requireSession("editor");
    const o = await order(orderId);
    const [tpl] = await db().select().from(schema.taskTemplates).where(eq(schema.taskTemplates.key, "hs.sewing"));
    if (!tpl || !tpl.active) return { ok: false, error: tl("orders.idActions.shablonPoshivPolnyyCikl") };
    const [exists] = await db().select({ id: schema.tasks.id }).from(schema.tasks).where(and(eq(schema.tasks.orderId, o.id), eq(schema.tasks.templateKey, "hs.sewing"), isNull(schema.tasks.parentId)));
    if (exists) return { ok: false, error: tl("orders.idActions.etapyPoshivaDlyaEtogo") };
    await createOrderLinkedTask(o.id, { title: tl("orders.idActions.zakaz", { title: tpl.title, number: o.number }), dueAt: o.dueAt, assigneeId: o.assigneeId ?? undefined, templateKey: "hs.sewing" }, s.userId);
    await logActivity(o.contactId, "order", tl("orders.idActions.zakazSozdanyEtapyPoshiva", { number: o.number, length: tpl.subtasks.length }), { business: "homestory", ref: `order:${o.id}`, actor: s.name });
    revalidatePath(`/orders/${o.id}`);
    return { ok: true, message: tl("orders.idActions.sozdanoEtapov", { length: tpl.subtasks.length }) };
  } catch (e) { return fail(e); }
}

/** «Задача по заказу»: название, исполнитель, срок — связь с заказом, клиентом и сделкой проставляется сама. */
async function createOrderTaskImpl(orderId: string, input: { title: string; assigneeId: string | null; dueAt: string | null }): Promise<ActionResult> {
  try {
    const s = await requireSession("staff");
    const p = z.object({ title: z.string().trim().min(1, tl("orders.idActions.napishiteChtoSdelat")).max(300), assigneeId: z.string().uuid().nullable(), dueAt: z.string().datetime({ offset: true }).nullable() }).parse(input);
    await createOrderLinkedTask(orderId, { title: p.title, assigneeId: p.assigneeId ?? s.userId, dueAt: p.dueAt ? new Date(p.dueAt) : null }, s.userId);
    revalidatePath(`/orders/${orderId}`);
    return { ok: true, message: tl("common.common.zadachaSozdana") };
  } catch (e) { return fail(e); }
}

/** Отметить подзадачу / задачу заказа выполненной или вернуть в работу. */
async function setOrderTaskDoneImpl(orderId: string, taskId: string, done: boolean): Promise<ActionResult> {
  try {
    const s = await requireSession("staff");
    const [t] = await db().select().from(schema.tasks).where(and(eq(schema.tasks.id, z.string().uuid().parse(taskId)), eq(schema.tasks.orderId, z.string().uuid().parse(orderId))));
    if (!t) return { ok: false, error: tl("orders.idActions.zadachaNeNaydena") };
    if (s.role === "staff" && t.assigneeId !== s.userId) return { ok: false, error: tl("orders.idActions.otmechatMozhnoTolkoSvoi") };
    await withTx((tx) => setTaskStatus(tx, t.id, done ? "done" : "todo", userActor(s.userId)));
    revalidatePath(`/orders/${orderId}`);
    return { ok: true };
  } catch (e) { return fail(e); }
}

export async function saveMeasurement(...a: Parameters<typeof saveMeasurementImpl>): ReturnType<typeof saveMeasurementImpl> { return withUserLocale(() => saveMeasurementImpl(...a)); }
export async function applySewingTemplate(...a: Parameters<typeof applySewingTemplateImpl>): ReturnType<typeof applySewingTemplateImpl> { return withUserLocale(() => applySewingTemplateImpl(...a)); }
export async function createOrderTask(...a: Parameters<typeof createOrderTaskImpl>): ReturnType<typeof createOrderTaskImpl> { return withUserLocale(() => createOrderTaskImpl(...a)); }
export async function setOrderTaskDone(...a: Parameters<typeof setOrderTaskDoneImpl>): ReturnType<typeof setOrderTaskDoneImpl> { return withUserLocale(() => setOrderTaskDoneImpl(...a)); }
