import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { route, json } from "@/lib/http";
import { saveTextRu } from "@/lib/autopilot/preview";

const Body = z.object({ key: z.string().min(1).max(80), text: z.string().min(1).max(2000) });

export const PUT = route(async (req: Request) => {
  const s = await requireSession("editor");
  if (!can(s, "rule.level.change")) throw new HttpError(403, "Тексты процессов правит только владелец.");
  const b = Body.parse(await req.json().catch(() => { throw new HttpError(400, "Пустой или повреждённый запрос"); }));
  try { await saveTextRu(b.key, b.text); return json({ ok: true }); } catch (e) { throw new HttpError(422, (e as Error).message); }
});
