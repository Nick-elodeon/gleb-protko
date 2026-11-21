import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { userActor } from "@/lib/mutate";
import { requestAiForStep, submitManualStep, cancelManualStep, assertMayActOnStep } from "@/lib/ai";
import { assertTaskId } from "@/lib/auth/biz-guard";

type Ctx = { params: Promise<{ taskId: string }> };
const Body = z.union([z.object({ ai: z.literal(true) }), z.object({ cancel: z.literal(true) }), z.object({ values: z.unknown() })]);

/** POST /api/lab/steps/:taskId — save the form of a manual step ({values}), ask the model for a draft into it ({ai:true}), or drop it ({cancel:true}). */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("staff");
  const taskId = uuidParam((await params).taskId, "Шаг");
  await assertTaskId(s, taskId);
  await assertMayActOnStep(s, taskId); // the assignee or someone who may edit the task — not any manager of any business
  const b = await parseBody(req, Body);
  const actor = userActor(s.userId);
  if ("ai" in b) return json(await requestAiForStep(taskId, actor));
  if ("cancel" in b) { await cancelManualStep(taskId, actor); return json({ ok: true }); }
  return json(await submitManualStep(taskId, b.values, actor));
});
