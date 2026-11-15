import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { route, json } from "@/lib/http";
import { setProcessLevel, ProcessError } from "@/lib/autopilot/registry";

const Body = z.object({ key: z.string().min(1).max(80), level: z.number().int().min(0).max(4) });

/** Режим процесса словами → уровень 0–4. Только владелец; выше потолка нельзя. */
export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  if (!can(s, "rule.level.change")) throw new HttpError(403, "Режим процессов меняет только владелец.");
  const b = Body.parse(await req.json().catch(() => { throw new HttpError(400, "Пустой или повреждённый запрос"); }));
  try { return json(await setProcessLevel(b.key, b.level, { id: s.userId })); } catch (e) { if (e instanceof ProcessError) throw new HttpError(422, e.message); throw e; }
});
