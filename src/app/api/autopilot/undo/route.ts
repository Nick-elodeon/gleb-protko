import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireSession, HttpError } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { route, json } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { assertRowBiz, assertTaskId } from "@/lib/auth/biz-guard";

const Body = z.union([z.object({ runId: z.string().uuid() }), z.object({ taskId: z.string().uuid() }), z.object({ proposalId: z.string().uuid() })]);

/**
 * «Отменить» в окне уровня 4 (S4): автосообщение не уходит, задача остаётся в «Отправить вручную»; предложение ИИ — отменено.
 * После окна отмены — 409 «Уже ушло».
 */
export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  if (!can(s, "approval.decide") && !can(s, "rule.level.change")) throw new HttpError(403, "Отменить может владелец или тот, кто утверждает решения.");
  const b = Body.parse(await req.json().catch(() => { throw new HttpError(400, "Пустой или повреждённый запрос"); }));
  if ("proposalId" in b) await assertRowBiz(s, schema.aiProposals, b.proposalId);
  if ("runId" in b) await assertRowBiz(s, schema.automationRuns, b.runId);
  if ("proposalId" in b) {
    const { cancelProposal } = await import("@/lib/ai/loop/proposals");
    if (!(await cancelProposal(b.proposalId, s.userId))) throw new HttpError(409, "Уже выполнено: отменить нельзя.");
    return json({ ok: true, message: "Отменено" });
  }
  const { cancelScheduledSend } = await import("@/lib/engine/actions");
  let taskIds: string[] = [];
  if ("taskId" in b) taskIds = [b.taskId];
  else {
    const [run] = await db().select({ steps: schema.automationRuns.steps, entityType: schema.automationRuns.entityType, entityId: schema.automationRuns.entityId })
      .from(schema.automationRuns).where(eq(schema.automationRuns.id, b.runId));
    if (!run) throw new HttpError(404, "Запуск не найден.");
    for (const st of run.steps) { const o = st.output as { taskId?: unknown } | undefined; if (o && typeof o.taskId === "string") taskIds.push(o.taskId); }
    if (run.entityType === "task" && run.entityId) taskIds.push(run.entityId);
  }
  let n = 0;
  for (const id of new Set(taskIds)) await assertTaskId(s, id);
  for (const id of [...new Set(taskIds)]) if (await cancelScheduledSend(id, s.userId)) n++;
  if (!n) throw new HttpError(409, "Уже ушло: отменить нельзя.");
  return json({ ok: true, message: "Не отправлено" });
});
