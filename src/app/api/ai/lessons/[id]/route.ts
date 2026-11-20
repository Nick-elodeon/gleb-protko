import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { route, json } from "@/lib/http";
import { activateLesson, archiveLesson } from "@/lib/ai/loop/lessons";

const Body = z.object({ action: z.enum(["activate", "archive"]) });

/** «Чему научился ИИ»: ✕ (в архив, перестаёт действовать сразу) и «Запомнить» для правила-кандидата. Только владелец. */
export const POST = route(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const s = await requireSession("editor");
  if (!can(s, "ai.settings")) throw new HttpError(403, "Правила ИИ меняет только владелец.");
  const { id } = await ctx.params;
  if (!z.string().uuid().safeParse(id).success) throw new HttpError(400, "Неверный номер правила.");
  const b = Body.parse(await req.json().catch(() => { throw new HttpError(400, "Пустой или повреждённый запрос"); }));
  const ok = b.action === "archive" ? await archiveLesson(id, s.userId) : await activateLesson(id);
  if (!ok) throw new HttpError(409, b.action === "archive" ? "Правило уже убрано." : "Правило уже включено или убрано.");
  return json({ ok: true, message: b.action === "archive" ? "Правило убрано" : "Правило включено" });
});
