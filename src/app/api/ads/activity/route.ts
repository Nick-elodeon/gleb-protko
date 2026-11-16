import { z } from "zod";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { addActivity, ActivityInput, listActivity, runBacktest } from "@/lib/ads";
import { adsSession } from "../_lib";

export const GET = route(async () => { const s = await adsSession("ads.read", true); return json({ items: await listActivity(s, 100) }); });

/** POST /api/ads/activity — записать действие `{…ActivityInput}`; `{backtest: id}` — сравнить 7 дней до и после. */
export const POST = route(async (req: Request) => {
  const s = await adsSession("ads.analyze", true);
  const raw = await req.clone().json().catch(() => ({}));
  if (raw && typeof raw === "object" && "backtest" in raw) return json({ backtest: await runBacktest(s, uuidParam(String((raw as { backtest: unknown }).backtest))) });
  const b = await parseBody(req, ActivityInput);
  return json({ item: await addActivity(s, b) }, 201);
});
