import { route, json } from "@/lib/http";
import { guard, BusinessId } from "@/lib/content/carousel/guard";
import { estimateCarousel } from "@/lib/content/carousel/estimate";
import { extractUrls } from "@/lib/content/carousel/evidence";

export const GET = route(async (req: Request) => {
  const u = new URL(req.url);
  await guard(BusinessId.parse(u.searchParams.get("business") ?? "polar"));
  return json(await estimateCarousel({ preset: u.searchParams.get("preset") ?? undefined, links: extractUrls(u.searchParams.get("request") ?? "").length }));
});
