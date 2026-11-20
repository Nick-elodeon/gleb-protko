import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { route, json } from "@/lib/http";
import { FN_SPECS } from "@/lib/ai/loop/autonomy";
import { setFnLevel } from "@/lib/ai/loop/levels";

const Body = z.object({ fn: z.string().refine((f) => f in FN_SPECS, "Неизвестная функция"), business: z.enum(["polar", "homestory"]).nullable(), level: z.union([z.literal(0), z.literal(1), z.literal(3)]) });

/**
 * Уровень функции ИИ: выкл / только тень / спрашивать меня. Уровень 4 («сам») здесь не ставится: только через карточку
 * `rule.level_change` после критериев (03-spec §7.4).
 */
export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  if (!can(s, "rule.level.change")) throw new HttpError(403, "Режим меняет только владелец.");
  const b = Body.parse(await req.json().catch(() => { throw new HttpError(400, "Пустой или повреждённый запрос"); }));
  await setFnLevel(b.fn, b.business, b.level, s.userId, "Владелец изменил режим");
  return json({ ok: true, message: "Сохранено" });
});
