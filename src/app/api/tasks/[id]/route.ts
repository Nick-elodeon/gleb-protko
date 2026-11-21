import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireSession } from "@/lib/auth";
import { TASK_STATUSES, TASK_PRIORITIES } from "@/lib/db/schema";
import { setTaskStatus, updateTask, postponeTask, type TaskPatch } from "@/lib/crm/tasks";
import { withTx, mutate, userActor } from "@/lib/mutate";
import { route, json, parseBody } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { resolveTaskId, loadForWrite, taskCard } from "../_lib";
import { assertLinks } from "@/lib/auth/biz-guard";

type Ctx = { params: Promise<{ id: string }> };
const When = z.string().datetime({ offset: true });

/** GET /api/tasks/:id (uuid, number or T-N) — everything the card shows. */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  return json(await taskCard(s, await resolveTaskId((await params).id)));
});

const Body = z.object({
  /** Legacy checkbox: true → done, false → todo. */
  done: z.boolean().optional(),
  status: z.enum(TASK_STATUSES, { message: "Неизвестный статус задачи" }).optional(),
  title: z.string().trim().min(1).max(300).optional(), description: z.string().max(20000).nullable().optional(),
  dueAt: When.nullable().optional(), remindAt: When.nullable().optional(),
  priority: z.enum(TASK_PRIORITIES).optional(), business: z.enum(["polar", "homestory"]).nullable().optional(),
  assigneeId: z.string().uuid().nullable().optional(), contactId: z.string().uuid().nullable().optional(),
  dealId: z.string().uuid().nullable().optional(), orderId: z.string().uuid().nullable().optional(), parentId: z.string().uuid().nullable().optional(),
  needsReview: z.boolean().optional(), labels: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  blockedReason: z.string().max(300).nullable().optional(),
  draft: z.string().max(4000).nullable().optional(),
  /** «Отложить на завтра»: the server picks tomorrow inside the sending window. */
  postpone: z.literal("tomorrow").optional(),
});

/** PATCH /api/tasks/:id — in-place edit of any field (one audit row per request), status through setTaskStatus. */
export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("staff");
  const id = await resolveTaskId((await params).id);
  const b = await parseBody(req, Body);
  await loadForWrite(s, id);
  await assertLinks(s, { business: b.business, contactId: b.contactId, dealId: b.dealId, orderId: b.orderId });
  const actor = userActor(s.userId);
  const status = b.status ?? (b.done === undefined ? undefined : b.done ? "done" : "todo");
  const { done: _d, status: _s, postpone, dueAt, remindAt, draft, ...rest } = b;
  const patch: TaskPatch = {
    ...rest,
    ...(dueAt !== undefined ? { dueAt: dueAt ? new Date(dueAt) : null } : {}),
    ...(remindAt !== undefined ? { remindAt: remindAt ? new Date(remindAt) : null } : {}),
    ...(draft !== undefined ? { draft: draft?.trim() || null } : {}),
  };
  const task = await withTx(async (tx) => {
    let row = Object.keys(patch).length ? await updateTask(tx, id, patch, actor) : null;
    if (postpone) row = await postponeTask(tx, id, postpone, actor);
    if (status) row = (await setTaskStatus(tx, id, status, actor)) ?? row;
    return row;
  });
  return json({ task: task ?? (await db().select().from(schema.tasks).where(eq(schema.tasks.id, id)))[0] });
});

/** DELETE — managers only («Не нужно отправлять» for outbox, «Удалить» in ⋯). Audited. */
export const DELETE = route(async (_req: Request, { params }: Ctx) => {
  const s = await requireSession("editor");
  const id = await resolveTaskId((await params).id);
  await loadForWrite(s, id);
  await withTx(async (tx) => {
    const [row] = await tx.delete(schema.tasks).where(eq(schema.tasks.id, id)).returning();
    if (row) {
      await tx.delete(schema.taskChecklistItems).where(eq(schema.taskChecklistItems.taskId, id));
      await tx.update(schema.tasks).set({ parentId: null }).where(eq(schema.tasks.parentId, id));
      await mutate(tx, { entityType: "task", entityId: id, action: "delete", actor: userActor(s.userId), changes: { title: [row.title, null] } });
    }
  });
  return json({ ok: true });
});
