import { route, json, uuidParam } from "@/lib/http";
import { guard, postBusiness } from "@/lib/content/carousel/guard";
import { publishTargets } from "@/lib/content/publish/targets";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Where the carousel can go (SA carousel-publish-action). Round 7: the same answer as `/api/posts/:id/targets` (publish/targets.ts) —
 * the carousel and the photo / story / Reels share one «Когда выпустить?» window.
 */
export const GET = route(async (req: Request, ctx: Ctx) => {
  const id = uuidParam((await ctx.params).id);
  await guard(await postBusiness(id));
  const { business: _b, ...out } = await publishTargets(id, new URL(req.url).searchParams.get("format"));
  void _b;
  return json(out);
});
