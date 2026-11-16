import { z } from "zod";
import { route, json } from "@/lib/http";
import { guard, BusinessId } from "@/lib/content/carousel/guard";
import { getKit, saveKit, brandReadinessOf, TONE_PRESETS } from "@/lib/content/carousel/brand";
import { fetchBrandProfile } from "@/lib/content/carousel/site-profile";

const q = (req: Request) => BusinessId.parse(new URL(req.url).searchParams.get("business") ?? "polar");

export const GET = route(async (req: Request) => {
  const business = q(req);
  await guard(business, "content.knowledge");
  return json({ kit: await getKit(business), readiness: await brandReadinessOf(business), tones: TONE_PRESETS });
});

export const PUT = route(async (req: Request) => {
  const business = q(req);
  const { actor } = await guard(business, "content.knowledge");
  const kit = await saveKit(business, await req.json(), actor);
  return json({ kit, readiness: await brandReadinessOf(business) });
});

/** Suggestions from the brand's own site (nothing is saved until the person confirms). */
export const POST = route(async (req: Request) => {
  const b = z.object({ business: BusinessId, url: z.string().max(500) }).parse(await req.json());
  await guard(b.business, "content.knowledge");
  return json({ profile: await fetchBrandProfile(b.url) });
});
