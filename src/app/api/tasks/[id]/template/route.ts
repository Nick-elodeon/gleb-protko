import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { applyTemplate, templateFromTask } from "@/lib/crm/tasks";
import { withTx, userActor } from "@/lib/mutate";
import { route, json, parseBody } from "@/lib/http";
import { resolveTaskId, loadForWrite } from "../../_lib";

type Ctx = { params: Promise<{ id: string }> };
const Body = z.object({ key: z.string().trim().min(2).max(80).regex(/^[a-z0-9_.-]+$/i, "Ключ шаблона: латиница, цифры, точка"), action: z.enum(["apply", "save"]).default("apply") });

/** POST /api/tasks/:id/template {key, action: apply|save} — «Создать из шаблона» в задаче / «Сделать шаблоном». */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("staff");
  const id = await resolveTaskId((await params).id);
  const b = await parseBody(req, Body);
  const task = await loadForWrite(s, id);
  const actor = userActor(s.userId);
  if (b.action === "save") {
    await requireSession("editor");
    return json({ template: await withTx((tx) => templateFromTask(tx, id, b.key, actor)) });
  }
  return json(await withTx((tx) => applyTemplate(tx, task, b.key, actor)));
});
