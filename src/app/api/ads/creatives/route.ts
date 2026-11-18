import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { marketingScope } from "@/lib/marketing/scope";
import { creativeView } from "@/lib/marketing/creative/analytics";

/** GET /api/ads/creatives?biz= — tag slices, fatigue, gaps (M3-8). SMM gets it without money fields. One business at a time. */
export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  if (s.features?.["ads.creatives"] !== true) throw new HttpError(404, "Раздел выключен");
  const ms = await marketingScope(s, new URL(req.url).searchParams.get("biz"));
  const today = new Date().toISOString().slice(0, 10);
  return json({ items: await Promise.all(ms.biz.map((b) => creativeView(s, b, today))) });
});
