import { route, json } from "@/lib/http";
import { similarTo } from "@/lib/lab";
import { labSession } from "../_lib";

/** GET /api/lab/similar?text= — «Похоже на E-3 «…» (не сработал, 2 месяца назад)»: by words, no model. */
export const GET = route(async (req: Request) => {
  const s = await labSession();
  const q = new URL(req.url).searchParams;
  return json({ items: await similarTo(s, q.get("text") ?? "", { excludeId: q.get("exclude") ?? undefined }) });
});
