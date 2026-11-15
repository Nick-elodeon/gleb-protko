import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { advanceTripTx } from "@/lib/today/staff";

const Body = z.object({ taskId: z.string().uuid(), step: z.enum(["left", "arrived", "done"]) });

/** «Я выехал» → «Я на месте» → «Готово». «Готово» не пройдёт без обязательных пунктов чек-листа (фото «после»). */
export const POST = route(async (req: Request) => {
  const s = await requireSession("staff");
  const b = Body.parse(await req.json().catch(() => { throw new HttpError(400, "Пустой или повреждённый запрос"); }));
  return json({ state: await advanceTripTx(s, b.taskId, b.step) });
});
