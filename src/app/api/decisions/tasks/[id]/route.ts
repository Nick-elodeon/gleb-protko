import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { runTaskAction } from "@/lib/decisions/actions";
import { assertTaskId } from "@/lib/auth/biz-guard";

const Body = z.object({ action: z.enum(["done", "tomorrow", "accept", "return"]), comment: z.string().max(4000).optional() });
type Ctx = { params: Promise<{ id: string }> };

/** Кнопки задачи в «Решениях»: Готово · Завтра · Принять · Вернуть (с комментарием). Права — can() на задаче. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("staff");
  const id = uuidParam((await params).id, "Задача");
  await assertTaskId(s, id);
  const b = await parseBody(req, Body);
  return json({ ok: true, message: await runTaskAction(s, id, b.action, { comment: b.comment ?? null, via: "web" }) });
});
