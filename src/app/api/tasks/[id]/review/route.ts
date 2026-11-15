import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { requestReview, reviewTask } from "@/lib/crm/tasks";
import { withTx, userActor } from "@/lib/mutate";
import { route, json, parseBody } from "@/lib/http";
import { resolveTaskId, loadForWrite, loadForRead } from "../../_lib";

type Ctx = { params: Promise<{ id: string }> };
const Body = z.object({ action: z.enum(["request", "accept", "return"]), comment: z.string().max(4000).optional() });

/** POST /api/tasks/:id/review — «Отправить на проверку» (assignee) / «Принять» / «Вернуть с комментарием» (creator). */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("staff");
  const id = await resolveTaskId((await params).id);
  const b = await parseBody(req, Body);
  const actor = userActor(s.userId);
  if (b.action === "request") {
    await loadForWrite(s, id);
    return json({ task: await withTx((tx) => requestReview(tx, id, actor)) });
  }
  await loadForRead(s, id);
  await loadForWrite(s, id);
  return json({ task: await withTx((tx) => reviewTask(tx, id, b.action as "accept" | "return", actor, b.comment)) });
});
