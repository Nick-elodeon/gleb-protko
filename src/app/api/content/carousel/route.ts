import { z } from "zod";
import { route, json } from "@/lib/http";
import { guard, BusinessId } from "@/lib/content/carousel/guard";
import { createCarouselPost, queueGenerate, resumeLaunchedPost } from "@/lib/content/carousel/pipeline";
import { extractUrls } from "@/lib/content/carousel/evidence";
import { researchLinks } from "@/lib/content/carousel/research";

const Body = z.object({
  business: BusinessId, request: z.string().max(4000).default(""), language: z.enum(["lv", "ru", "en"]).optional(), preset: z.string().max(40).optional(),
  assetIds: z.array(z.string().uuid()).max(20).default([]), ideaId: z.string().uuid().nullish(), origin: z.string().max(20).optional(),
  manual: z.boolean().optional(), scheduledAt: z.string().datetime({ offset: true }).nullish(),
  /** SA «Формат»: slide canvas. */
  format: z.enum(["4:5", "1:1", "9:16"]).optional(),
  /** SA «Дизайн»: auto | style | a template id | saved:<hash> (the gallery choice). */
  design: z.string().max(60).optional(),
  /** One id per request (home composer, library «Сделать ещё одну такую»): one person + business + key = at most one carousel. */
  launchKey: z.string().uuid().nullish(),
  /** «Понял так» (owner 13.12): the reading of the request the person saw and maybe changed; the request itself goes verbatim. */
  plan: z.object({ slides: z.number().int().min(1).max(10).nullable(), photoBySlide: z.array(z.string().uuid().nullable()).max(10), language: z.enum(["lv", "ru", "en"]).nullable(), tone: z.string().max(80).nullable(), cta: z.string().max(160).nullable() }).nullish(),
});

/** Create a carousel post and start composing. Links in the request are researched first (so the composer sees reviewed evidence). */
export const POST = route(async (req: Request) => {
  const b = Body.parse(await req.json());
  const { s, actor } = await guard(b.business);
  const post = await createCarouselPost({ ...b, userId: s.userId, scheduledAt: b.scheduledAt ? new Date(b.scheduledAt) : null });
  // a carousel FOR a plan idea: the idea ↔ post link both ways and the idea «в работе» (the plan card and the Library show it; it was one-way)
  if (b.ideaId && !post.reused) {
    const { getIdea, linkIdeaToPost } = await import("@/lib/content/d/ideas");
    const idea = await getIdea(s, b.ideaId).catch(() => null);
    if (idea && idea.business === b.business) await linkIdeaToPost(idea.id, post.id, s.userId);
  }
  const urls = extractUrls(b.request);
  // A twin of a keyed request (unique index, race-safe) gets the same carousel; one whose first call died after the insert
  // (a draft that never started) is resumed here; a running or finished one is not touched.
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
