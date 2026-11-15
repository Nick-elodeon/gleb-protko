import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { TASK_STATUSES } from "@/lib/db/schema";
import { setTaskStatus } from "@/lib/crm/tasks";
import { withTx, userActor } from "@/lib/mutate";
import { route, json, parseBody } from "@/lib/http";
import { resolveTaskId, loadForWrite } from "../../_lib";

type Ctx = { params: Promise<{ id: string }> };

/** POST /api/tasks/:id/status {status} — «Готово» blocked by required items → 409 {error, reason, checklistItemId}. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("staff");
  const id = await resolveTaskId((await params).id);
  const { status } = await parseBody(req, z.object({ status: z.enum(TASK_STATUSES, { message: "Неизвестный статус задачи" }) }));
  await loadForWrite(s, id);
  const task = await withTx((tx) => setTaskStatus(tx, id, status, userActor(s.userId)));
  return json({ task });
});
