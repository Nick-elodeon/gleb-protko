import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { route, json } from "@/lib/http";
import { clearPause, getPause, setPause } from "@/lib/autopilot/pause";

const Body = z.object({ until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable() });

export const GET = route(async () => { await requireSession("viewer"); return json({ pause: await getPause() }); });

/** «Пауза всех исходящих» до даты (или без даты). */
export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  if (!can(s, "automation.pause")) throw new HttpError(403, "Паузу включает только владелец.");
  const b = Body.parse(await req.json().catch(() => { throw new HttpError(400, "Пустой или повреждённый запрос"); }));
  try { return json({ pause: await setPause({ until: b.until }, { id: s.userId, name: s.name }) }); } catch (e) { throw new HttpError(422, (e as Error).message); }
});

export const DELETE = route(async () => {
  const s = await requireSession("editor");
  if (!can(s, "automation.pause")) throw new HttpError(403, "Паузу снимает только владелец.");
  await clearPause({ id: s.userId });
  return json({ pause: null });
});
