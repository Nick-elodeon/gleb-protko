import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { backfillLeads, subscribePages } from "@/lib/integrations/meta/leads";
import { ownerStepUp } from "../_lib";

export const maxDuration = 300;

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("subscribe"), stepUpCode: z.string().max(20).optional() }),
  z.object({ action: z.literal("backfill"), days: z.number().int().min(1).max(90).default(90), stepUpCode: z.string().max(20).optional() }),
]);

/** Lead Ads → CRM: subscribe the bound Pages to `leadgen`, load past leads. Owner only. */
export const POST = route(async (req: Request) => {
  const b = await parseBody(req, Body);
  await ownerStepUp(b.stepUpCode);
  if (b.action === "subscribe") return json({ ok: true, pages: await subscribePages() });
  return json({ ok: true, ...(await backfillLeads(b.days)) });
});
