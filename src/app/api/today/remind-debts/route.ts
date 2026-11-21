import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { remindDebts } from "@/lib/today/batch";
import { can } from "@/lib/auth/can";
import { assertBiz } from "@/lib/auth/biz-guard";

const Body = z.object({ orderIds: z.array(z.string().uuid()).max(200).optional() });

/** «Напомнить N» на плитке долгов: готовит напоминания «К отправке» по заказам, где сегодня их ещё нет. */
export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  if (!can(s, "finance.read")) throw new HttpError(403, "Долги видят владелец и менеджер с доступом к деньгам.");
  assertBiz(s, "homestory");
  const b = Body.parse(await req.json().catch(() => ({})));
  return json(await remindDebts({ orderIds: b.orderIds, actor: s.name }));
});
