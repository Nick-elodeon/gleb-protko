import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { route, json } from "@/lib/http";
import { generateInsights } from "@/lib/marketing/insights/generate";

const Body = z.object({ scope: z.enum(["polar", "homestory", "all"]), days: z.number().int().min(7).max(30).default(14) });

/** M7: «Обновить анализ» — builds the AI analysis (or the rule-based one without a key) for a brand or both. Read-only; spends only the marketing AI budget. */
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const b = Body.parse(await req.json());
  const ok = b.scope === "all" ? can(s, "marketing.view_all") && s.businesses.every((x) => can(s, "ads.analyze", { business: x })) : can(s, "ads.analyze", { business: b.scope });
  if (!ok) throw new HttpError(403, "Анализ запускает владелец или менеджер этого бизнеса.");
  const r = await generateInsights(b.scope, { days: b.days, trigger: "manual" });
  return json({ ok: true, mode: r.mode, note: r.note, throttled: r.throttled, analysisId: r.analysis.id });
});
