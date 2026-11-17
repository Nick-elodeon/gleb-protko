import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { requireSession, HttpError } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { requestClose } from "@/lib/reports/close";

export const dynamic = "force-dynamic";

const Body = z.object({ period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), force: z.boolean().optional() });

/** POST /api/money/close — owner asks to close a month: the checklist is checked and the approval `month.close` is created («Решения»). */
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  if (!(await loadFeatureFlags())["money.close"]) throw new HttpError(404, "Закрытие месяца выключено владельцем.");
  if (!can(s, "finance.close")) throw new HttpError(403, "Месяц закрывает только владелец.");
  const b = await parseBody(req, Body);
  const r = await requestClose(s, b.period, { force: b.force });
  return json({ ok: true, approvalId: r.approvalId, failing: r.failing.map((c) => c.key), message: "Запрос на закрытие создан: подтвердите его в «Решениях»." });
});
