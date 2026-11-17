import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { requireSession, HttpError } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { reopenMonth } from "@/lib/reports/close";

export const dynamic = "force-dynamic";

const Body = z.object({ period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), reason: z.string().max(500) });

/** POST /api/money/close/reopen — «Открыть заново»: owner only, with a reason; audited, written to the month's history. */
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  if (!(await loadFeatureFlags())["money.close"]) throw new HttpError(404, "Закрытие месяца выключено владельцем.");
  if (!can(s, "finance.close")) throw new HttpError(403, "Открыть месяц заново может только владелец.");
  const b = await parseBody(req, Body);
  await reopenMonth(s, b.period, b.reason);
  return json({ ok: true, message: "Месяц открыт заново. Причина записана в журнал." });
});
