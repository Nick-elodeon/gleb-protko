import { z } from "zod";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { startAnalysis, cancelAnalysis, listRuns } from "@/lib/ads";
import { adsSession } from "../_lib";

export const GET = route(async () => { const s = await adsSession("ads.read", true); return json({ runs: await listRuns(s, 10) }); });

const Start = z.object({ days: z.number().int().optional(), business: z.enum(["polar", "homestory", "all"]).optional(), forceManual: z.boolean().optional() });
/** POST /api/ads/analysis — запустить (повторный клик возвращает идущий запуск). `{cancel: id}` — отменить. */
export const POST = route(async (req: Request) => {
  const s = await adsSession("ads.analyze", true);
  const raw = await req.clone().json().catch(() => ({}));
  if (raw && typeof raw === "object" && "cancel" in raw) return json({ run: await cancelAnalysis(s, uuidParam(String((raw as { cancel: unknown }).cancel))) });
  const b = await parseBody(req, Start);
  const r = await startAnalysis(s, b);
  return json({ run: r.run, reused: r.reused }, r.reused ? 200 : 201);
});
