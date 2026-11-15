import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { can } from "@/lib/auth/can";
import { goalLights, setGoal, clearGoal, listGoals, metricDef } from "@/lib/metrics/index";

const Body = z.object({
  business: z.enum(["polar", "homestory", "all"]),
  key: z.string().min(1).max(60),
  period: z.enum(["week", "month"]).default("week"),
  target: z.number().min(0).max(1e9),
});

/** Светофоры целей и список заданных целей. Деньги — только тем, кто видит финансы. */
export const GET = route(async () => {
  const s = await requireSession("viewer");
  const money = can(s, "finance.read");
  const [lights, goals] = await Promise.all([goalLights(s.businesses, new Date(), { money }), listGoals()]);
  return json({ lights, goals: goals.filter((g) => (money || metricDef(g.metricKey)?.unit !== "eur") && (g.business === "all" || (s.businesses as string[]).includes(g.business))) });
});

/** Задать цель на текущий период (владелец). */
export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  if (s.role !== "owner") throw new HttpError(403, "Цели задаёт владелец.");
  const b = Body.parse(await req.json());
  if (!metricDef(b.key)) throw new HttpError(400, "Неизвестная метрика.");
  try { return json({ goal: await setGoal({ business: b.business, key: b.key, period: b.period, target: b.target, actorId: s.userId }) }); }
  catch (e) { if (e instanceof RangeError) throw new HttpError(400, e.message); throw e; }
});

export const DELETE = route(async (req: Request) => {
  const s = await requireSession("editor");
  if (s.role !== "owner") throw new HttpError(403, "Цели задаёт владелец.");
  const b = Body.pick({ business: true, key: true, period: true }).parse(await req.json());
  return json({ removed: await clearGoal(b.business, b.key, b.period) });
});
