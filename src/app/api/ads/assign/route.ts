import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { assignCampaign } from "@/lib/ads";
import { adsSession } from "../_lib";

/** POST /api/ads/assign — привязать кампанию к бренду (только владелец и менеджер с обоими брендами). */
export const POST = route(async (req: Request) => {
  const s = await adsSession("ads.analyze");
  const b = await parseBody(req, z.object({ campaignId: z.string().min(1).max(200), business: z.enum(["polar", "homestory"]).nullable() }));
  return json({ updated: await assignCampaign(s, b.campaignId, b.business) });
});
