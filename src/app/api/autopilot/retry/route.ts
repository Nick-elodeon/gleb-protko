import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { route, json } from "@/lib/http";
import { retryRun } from "@/lib/engine/dispatcher";

const Body = z.object({ runId: z.string().uuid() });

/** «Повторить» упавший запуск (движок 2A). */
export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  if (!can(s, "rule.level.change")) throw new HttpError(403, "Повторяет запуски только владелец.");
  const b = Body.parse(await req.json().catch(() => { throw new HttpError(400, "Пустой или повреждённый запрос"); }));
  return json({ retried: await retryRun(b.runId) });
});
