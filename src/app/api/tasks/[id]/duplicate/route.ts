import { requireSession } from "@/lib/auth";
import { addChecklistItem, createTask, loadChecklist } from "@/lib/crm/tasks";
import { withTx, userActor } from "@/lib/mutate";
import { route, json } from "@/lib/http";
import { db } from "@/lib/db";
import { resolveTaskId, loadForWrite } from "../../_lib";

type Ctx = { params: Promise<{ id: string }> };

/** POST /api/tasks/:id/duplicate — «Дублировать»: same fields and checklist (values cleared). */
export const POST = route(async (_req: Request, { params }: Ctx) => {
  const s = await requireSession("staff");
  const id = await resolveTaskId((await params).id);
  const t = await loadForWrite(s, id);
  const items = await loadChecklist(db(), id);
  const actor = userActor(s.userId);
  const task = await withTx(async (tx) => {
    const n = await createTask(tx, {
      title: `${t.title} (копия)`.slice(0, 300), description: t.description, business: t.business, dueAt: t.dueAt, priority: t.priority,
      assigneeId: t.assigneeId, contactId: t.contactId, dealId: t.dealId, orderId: t.orderId, parentId: t.parentId, needsReview: t.needsReview,
      labels: t.labels, kind: t.kind === "outbox" ? "outbox" : "normal", draft: t.draft, channel: t.channel,
    }, actor);
    for (const i of items) await addChecklistItem(tx, n.id, { text: i.text, valueType: i.valueType, required: i.required, metricKey: i.metricKey, min: i.min == null ? null : Number(i.min), max: i.max == null ? null : Number(i.max), assigneeId: i.assigneeId }, actor);
    return n;
  });
  return json({ task });
});
