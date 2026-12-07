import { z } from "zod";
import { route, json } from "@/lib/http";
import { guard, BusinessId } from "@/lib/content/carousel/guard";
import { createCarouselPost, queueGenerate, resumeLaunchedPost } from "@/lib/content/carousel/pipeline";
import { extractUrls } from "@/lib/content/carousel/evidence";
import { researchLinks } from "@/lib/content/carousel/research";

const Body = z.object({
  business: BusinessId, request: z.string().max(4000).default(""), language: z.enum(["lv", "ru", "en"]).optional(), preset: z.string().max(40).optional(),
  assetIds: z.array(z.string().uuid()).max(20).default([]), ideaId: z.string().uuid().nullish(), origin: z.string().max(20).optional(),
  manual: z.boolean().optional(), scheduledAt: z.string().datetime({ offset: true }).nullish(), design: z.string().max(40).nullish(), launchKey: z.string().uuid().nullish(),
});

/** Create a carousel post and start composing. Links in the request are researched first (so the composer sees reviewed evidence). */
export const POST = route(async (req: Request) => {
  const b = Body.parse(await req.json());
  const { s, actor } = await guard(b.business);
  const post = await createCarouselPost({ ...b, userId: s.userId, scheduledAt: b.scheduledAt ? new Date(b.scheduledAt) : null });
  // A home request is created once per person and business (unique index, race-safe): the twin gets the same carousel, no second build.
  // A twin whose first call died after the insert (a draft that never started) is resumed here; a running or finished one is not touched.
  const urls = extractUrls(b.request);
  if (post.reused) {
    const dead = post.status === "draft" && post.currentVersion === 0;
    const links = dead && urls.length ? await researchLinks(urls, { business: b.business, userId: s.userId }) : [];
    const resumed = dead ? await resumeLaunchedPost(post, { actorId: actor.id ?? null, forceManual: b.manual }) : false;
    return json({ id: post.id, links, reused: true, resumed });
  }
  const links = urls.length ? await researchLinks(urls, { business: b.business, userId: s.userId }) : [];
  // with a launch key the first call and a parallel twin race for the same draft: the conditional claim lets exactly one of them queue it
  if (b.launchKey) await resumeLaunchedPost(post, { actorId: actor.id ?? null, forceManual: b.manual });
  else await queueGenerate(post.id, { actorId: actor.id ?? null, forceManual: b.manual });
  return json({ id: post.id, links });
});
