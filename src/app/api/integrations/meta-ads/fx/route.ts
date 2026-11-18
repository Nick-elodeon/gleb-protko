import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { hitRate, RateLimited } from "@/lib/links/rate-limit";
import { userActor } from "@/lib/mutate";
import { setManualRate, syncEcbRates } from "@/lib/ads/fx";
import { HttpError } from "@/lib/auth";
import { ownerSession } from "../_lib";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("ecb") }),
  z.object({ action: z.literal("manual"), currency: z.string().length(3), day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), rate: z.number().positive().max(100_000) }),
]);

/** Exchange rate for a cabinet that is not in EUR: load the ECB rates, or type one (units of currency per 1 EUR). */
export const POST = route(async (req: Request) => {
  const s = await ownerSession();
  const b = await parseBody(req, Body);
  const r = await hitRate(`ads-fx:${s.userId}`, { max: 10, windowMs: 10 * 60_000 });
  if (!r.ok) throw new RateLimited(r.retryAfterSec);
  try {
    if (b.action === "ecb") return json({ ok: true, ...(await syncEcbRates({ hist: true })) });
    await setManualRate({ currency: b.currency, day: b.day, rate: b.rate, actor: userActor(s.userId) });
    return json({ ok: true });
  } catch (e) { throw e instanceof Error && !("httpStatus" in e) ? new HttpError(400, e.message) : e; }
});
