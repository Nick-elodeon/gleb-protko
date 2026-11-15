import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { route, json } from "@/lib/http";
import { setProcessEnabled, ProcessError } from "@/lib/autopilot/registry";

const Body = z.object({ key: z.string().min(1).max(80), enabled: z.boolean() });

export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  if (!can(s, "rule.level.change")) throw new HttpError(403, "Процессы включает и выключает только владелец.");
  const b = Body.parse(await req.json().catch(() => { throw new HttpError(400, "Пустой или повреждённый запрос"); }));
  try { await setProcessEnabled(b.key, b.enabled, { id: s.userId }); return json({ ok: true }); } catch (e) { if (e instanceof ProcessError) throw new HttpError(422, e.message); throw e; }
});
