import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { handoffToExecutor } from "@/lib/crm/handoff";
import { assertApprovalId, assertBiz } from "@/lib/auth/biz-guard";

const Body = z.object({
  approvalId: z.string().uuid().optional(),
  title: z.string().trim().min(1).max(300).optional(),
  instruction: z.string().max(4000).optional(),
  href: z.string().url().max(500).optional(),
  business: z.enum(["polar", "homestory"]).nullish(),
  key: z.string().max(120).optional(),
}).refine((b) => b.approvalId || b.title, "Выберите решение или напишите, что передать.");

/**
 * POST /api/tasks/handoff — «Передать исполнителю»: карточка «Сделайте сами» (`approvalId`) или сбой/шаг (`title`, `instruction`, `href`)
 * становится задачей исполнителю (`settings.executorUserId`) с инструкцией. Одна задача на решение: повтор возвращает ту же.
 * Нет исполнителя: 409 с понятным текстом и ссылкой на «Команду». Решение при этом уходит исполнителю.
 */
export const POST = route(async (req: Request) => {
  const s = await requireSession("manager");
  const b = await parseBody(req, Body);
  assertBiz(s, b.business);
  await assertApprovalId(s, b.approvalId);
  const r = await handoffToExecutor(s, { approvalId: b.approvalId, title: b.title, instruction: b.instruction, href: b.href, business: b.business ?? null, key: b.key });
  return json({ ok: true, ...r, message: r.already ? `Уже передано: ${r.executorName}, задача T-${r.taskNumber}` : `Передано: ${r.executorName}, задача T-${r.taskNumber}` });
});
