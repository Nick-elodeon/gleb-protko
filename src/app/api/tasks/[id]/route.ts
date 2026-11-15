import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { TASK_STATUSES } from "@/lib/db/schema";
import { setTaskStatus } from "@/lib/crm/tasks";
import { withTx, mutate, diff, userActor } from "@/lib/mutate";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { NotFound } from "@/lib/crm/errors";
import { getSetting } from "@/lib/settings";
import { tomorrowInWindow } from "@/lib/time";

const Body = z.object({
  /** Legacy checkbox: true → done, false → todo. */
  done: z.boolean().optional(),
  status: z.enum(TASK_STATUSES, { message: "Неизвестный статус задачи" }).optional(), title: z.string().trim().min(1).max(300).optional(), dueAt: z.string().datetime({ offset: true }).nullable().optional(),
  assigneeId: z.string().uuid().nullable().optional(), draft: z.string().max(4000).nullable().optional(),
  /** «Отложить на завтра»: the server picks tomorrow inside the sending window. */
  postpone: z.literal("tomorrow").optional(),
});
type Ctx = { params: Promise<{ id: string }> };

/** Status / done / edit title / move the due date / change assignee / edit the draft text of a «К отправке» task. */
export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("staff");
  const id = uuidParam((await params).id, "Задача");
  const b = await parseBody(req, Body);
  const [cur] = await db().select().from(schema.tasks).where(eq(schema.tasks.id, id));
  if (!cur) throw new NotFound("Задача не найдена: возможно, её уже удалили. Обновите страницу.");
  assertCan(s, "entity.write", { type: "task", business: cur.business, ownerIds: { assigneeId: cur.assigneeId, createdBy: cur.createdBy } }, "Эту задачу может менять только исполнитель, постановщик или менеджер.");
  const status = b.status ?? (b.done === undefined ? undefined : b.done ? "done" : "todo");
  const set = {
    ...(b.title ? { title: b.title } : {}),
    ...(b.postpone === "tomorrow" ? { dueAt: tomorrowInWindow(new Date(), await getSetting("sendingWindow")) } : b.dueAt !== undefined ? { dueAt: b.dueAt ? new Date(b.dueAt) : null } : {}),
    ...(b.assigneeId !== undefined ? { assigneeId: b.assigneeId } : {}),
    ...(b.draft !== undefined ? { draft: b.draft?.trim() || null } : {}),
  };
  if (!Object.keys(set).length && !status) return json({ ok: true });
  const actor = userActor(s.userId);
  const t = await withTx(async (tx) => {
    let row = cur;
    if (Object.keys(set).length) {
      [row] = await tx.update(schema.tasks).set({ ...set, updatedAt: new Date() }).where(eq(schema.tasks.id, id)).returning();
      if (!row) return null;
      await mutate(tx, { entityType: "task", entityId: id, actor, changes: diff(cur, row, Object.keys(set)) });
    }
    if (status) row = (await setTaskStatus(tx, id, status, actor)) ?? row;
    return row;
  });
  if (!t) throw new NotFound("Задача не найдена: возможно, её уже удалили. Обновите страницу.");
  return json({ task: t });
});

export const DELETE = route(async (_req: Request, { params }: Ctx) => {
  await requireSession("editor");
  const id = uuidParam((await params).id, "Задача");
  const rows = await db().delete(schema.tasks).where(eq(schema.tasks.id, id)).returning({ id: schema.tasks.id });
  if (!rows.length) throw new NotFound("Задача не найдена: возможно, её уже удалили.");
  return json({ ok: true });
});
