import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { NotFound } from "@/lib/crm/errors";
import { getSetting } from "@/lib/settings";
import { tomorrowInWindow } from "@/lib/time";

const Body = z.object({
  done: z.boolean().optional(), title: z.string().trim().min(1).max(300).optional(), dueAt: z.string().datetime({ offset: true }).nullable().optional(),
  assigneeId: z.string().uuid().nullable().optional(), draft: z.string().max(4000).nullable().optional(),
  /** «Отложить на завтра»: the server picks tomorrow inside the sending window. */
  postpone: z.literal("tomorrow").optional(),
});
type Ctx = { params: Promise<{ id: string }> };

/** Done / edit title / move the due date / change assignee / edit the draft text of a «К отправке» task. */
export const PATCH = route(async (req: Request, { params }: Ctx) => {
  await requireSession("editor");
  const id = uuidParam((await params).id, "Задача");
  const b = await parseBody(req, Body);
  const set = {
    ...(b.done !== undefined ? { done: b.done, doneAt: b.done ? new Date() : null } : {}),
    ...(b.title ? { title: b.title } : {}),
    ...(b.postpone === "tomorrow" ? { dueAt: tomorrowInWindow(new Date(), await getSetting("sendingWindow")) } : b.dueAt !== undefined ? { dueAt: b.dueAt ? new Date(b.dueAt) : null } : {}),
    ...(b.assigneeId !== undefined ? { assigneeId: b.assigneeId } : {}),
    ...(b.draft !== undefined ? { draft: b.draft?.trim() || null } : {}),
  };
  if (!Object.keys(set).length) return json({ ok: true });
  const [t] = await db().update(schema.tasks).set(set).where(eq(schema.tasks.id, id)).returning();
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
