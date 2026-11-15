import { NextRequest } from "next/server";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { can } from "@/lib/auth/can";
import { METRICS, metricDef, metricPeriod, labBaseline } from "@/lib/metrics/index";
import { addRigaDays, ymd } from "@/lib/time";

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** `GET /api/metrics?keys=a,b&from=YYYY-MM-DD&to=YYYY-MM-DD&business=polar` — период и ряд по дням (та же функция, что у «Сегодня»). */
export const GET = route(async (req: NextRequest) => {
  const s = await requireSession("viewer");
  const q = req.nextUrl.searchParams;
  const money = can(s, "finance.read");
  const business = q.get("business");
  const keys = (q.get("keys")?.split(",").filter(Boolean) ?? METRICS.map((m) => m.key))
    .filter((k) => { const d = metricDef(k); return d && (!business || d.business === business || d.business === "all") && (money || d.unit !== "eur") && (d.business === "all" || s.businesses.includes(d.business)); });
  // Days are Riga days (as everywhere in metricPeriod): after midnight in Riga but before midnight UTC «today» is already the new day.
  const now = new Date();
  const to = q.get("to") ?? ymd(now), from = q.get("from") ?? ymd(addRigaDays(now, -27));
  if (!DAY.test(from) || !DAY.test(to) || from > to) throw new HttpError(400, "Период: from и to в формате ГГГГ-ММ-ДД, from не позже to.");
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > 366) throw new HttpError(400, "Период не длиннее года.");
  const withBaseline = q.get("baseline") === "1";
  const out = await Promise.all(keys.map(async (k) => ({ ...(await metricPeriod(k, { from, to })), def: metricDef(k), ...(withBaseline ? { baseline: await labBaseline(k) } : {}) })));
  return json({ metrics: out });
});
