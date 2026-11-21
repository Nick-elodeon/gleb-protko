import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { extendPass, cancelPass, PassError } from "@/lib/crm/passes";
import { assertPassId } from "@/lib/auth/biz-guard";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("extend"), validUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), addSessions: z.number().int().min(1).max(500).optional() }),
  z.object({ action: z.literal("cancel") }),
]);

export const POST = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const s = await requireSession("editor");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(404, "Абонемент не найден");
  await assertPassId(s, id);
  let raw: unknown;
  try { raw = await req.json(); } catch { throw new HttpError(400, "Пустой или повреждённый запрос"); }
  const b = Body.parse(raw);
  const actor = { id: s.userId, name: s.name };
  try {
    return json({ pass: b.action === "extend" ? await extendPass({ id, validUntil: b.validUntil, addSessions: b.addSessions, actor }) : await cancelPass(id, actor) });
  } catch (e) {
    if (e instanceof PassError) throw new HttpError(e.status, e.message);
    throw e;
  }
});
