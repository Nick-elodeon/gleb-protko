import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { hitRate, RateLimited } from "@/lib/links/rate-limit";
import { classifyPending, setHumanLabel } from "@/lib/ads/search-terms";
import { googleSession, need } from "../_lib";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("label"), business: z.enum(["polar", "homestory"]), term: z.string().min(1).max(200), label: z.enum(["relevant", "irrelevant", "unsure"]).nullable() }),
  z.object({ action: z.literal("classify"), business: z.enum(["polar", "homestory"]) }),
]);

/** Search term marks (M2-4). The human's label always wins; «classify» runs the dictionary and the validated agent. No cabinet write. */
export const POST = route(async (req: Request) => {
  const s = await googleSession("ads.google");
  const b = await parseBody(req, Body);
  need(s, "ads.propose", b.business, "Размечать запросы могут владелец и менеджер этого бизнеса.");
  if (b.action === "label") return json({ ok: true, changed: await setHumanLabel(b.business, b.term, b.label) });
  const r = await hitRate(`terms-classify:${s.userId}`, { max: 6, windowMs: 10 * 60_000 });
  if (!r.ok) throw new RateLimited(r.retryAfterSec);
  return json({ ok: true, ...(await classifyPending(b.business, { limit: 200 })) });
});
