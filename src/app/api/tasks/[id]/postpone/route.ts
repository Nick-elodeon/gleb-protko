import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { postponeTask } from "@/lib/crm/tasks";
import { withTx, userActor } from "@/lib/mutate";
import { route, json, parseBody } from "@/lib/http";
import { resolveTaskId, loadForWrite } from "../../_lib";

type Ctx = { params: Promise<{ id: string }> };
const Body = z.object({ preset: z.enum(["tomorrow", "week"]).optional(), until: z.string().datetime({ offset: true }).optional() })
  .refine((b) => b.preset || b.until, { message: "Укажите, на сколько отложить" });

/** POST /api/tasks/:id/postpone {preset: tomorrow|week} | {until} */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("staff");
  const id = await resolveTaskId((await params).id);
  const b = await parseBody(req, Body);
  await loadForWrite(s, id);
  const task = await withTx((tx) => postponeTask(tx, id, b.until ? { until: new Date(b.until) } : b.preset!, userActor(s.userId)));
  return json({ task });
});
