import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { setRule } from "@/lib/marketing/cards/store";

/** M1-5: thresholds and the on/off switch of a rule (owner only); key `_engine` carries the card limit (3–5). */
export const PUT = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const b = z.object({ business: z.enum(["polar", "homestory"]), key: z.string().min(1).max(40), enabled: z.boolean().optional(), params: z.record(z.string(), z.number()).optional() }).parse(await req.json());
  await setRule(s, b.business, b.key, { enabled: b.enabled, params: b.params });
  return json({ ok: true });
});
