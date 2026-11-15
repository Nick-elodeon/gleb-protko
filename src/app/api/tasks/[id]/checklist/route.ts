import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { requireSession } from "@/lib/auth";
import { CHECKLIST_VALUE_TYPES } from "@/lib/db/schema";
import { addChecklistItem, updateChecklistItem, deleteChecklistItem, loadChecklist } from "@/lib/crm/tasks";
import { withTx, userActor } from "@/lib/mutate";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { NotFound } from "@/lib/crm/errors";
import { resolveTaskId, loadForWrite, loadForRead } from "../../_lib";

type Ctx = { params: Promise<{ id: string }> };
const Item = z.object({
  text: z.string().trim().min(1).max(300), valueType: z.enum(CHECKLIST_VALUE_TYPES).optional(), required: z.boolean().optional(),
  metricKey: z.string().max(80).nullish(), min: z.number().nullish(), max: z.number().nullish(),
  assigneeId: z.string().uuid().nullish(), dueAt: z.string().datetime({ offset: true }).nullish(), idx: z.number().int().min(0).max(999).optional(),
});
const Patch = Item.partial().extend({ itemId: z.string().uuid(), done: z.boolean().optional(), value: z.union([z.number(), z.string(), z.null()]).optional() });

export const GET = route(async (_req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  const id = await resolveTaskId((await params).id);
  await loadForRead(s, id);
  return json({ items: await loadChecklist(db(), id) });
});

export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("staff");
  const id = await resolveTaskId((await params).id);
  const b = await parseBody(req, Item);
  await loadForWrite(s, id);
  const item = await withTx((tx) => addChecklistItem(tx, id, { ...b, dueAt: b.dueAt ? new Date(b.dueAt) : null }, userActor(s.userId)));
  return json({ item });
});

async function own(taskId: string, itemId: string) {
  const ci = schema.taskChecklistItems;
  const [row] = await db().select({ id: ci.id }).from(ci).where(and(eq(ci.id, itemId), eq(ci.taskId, taskId)));
  if (!row) throw new NotFound("Пункт чек-листа не найден.");
}

export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("staff");
  const id = await resolveTaskId((await params).id);
  const { itemId, dueAt, ...b } = await parseBody(req, Patch);
  await loadForWrite(s, id);
  await own(id, itemId);
  const item = await withTx((tx) => updateChecklistItem(tx, itemId, { ...b, ...(dueAt !== undefined ? { dueAt: dueAt ? new Date(dueAt) : null } : {}) }, userActor(s.userId)));
  return json({ item });
});

export const DELETE = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("staff");
  const id = await resolveTaskId((await params).id);
  const itemId = uuidParam(new URL(req.url).searchParams.get("item"), "Пункт");
  await loadForWrite(s, id);
  await own(id, itemId);
  await withTx((tx) => deleteChecklistItem(tx, itemId, userActor(s.userId)));
  return json({ ok: true });
});
