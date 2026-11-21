import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { openShift } from "@/lib/today/close-day";
import { assertBiz } from "@/lib/auth/biz-guard";

/** «Открыть смену»: задача из шаблона `polar.shift_open` на сегодня (одна на человека и день). */
export const POST = route(async () => {
  const s = await requireSession("staff");
  if (!(s.role === "owner" || s.role === "manager" || s.job === "admin")) throw new HttpError(403, "Смену открывает администратор.");
  assertBiz(s, "polar");
  return json(await openShift(s));
});
