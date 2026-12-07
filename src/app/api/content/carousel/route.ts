import { z } from "zod";
import { route, json } from "@/lib/http";
import { guard, BusinessId } from "@/lib/content/carousel/guard";
import { createCarouselPost, queueGenerate } from "@/lib/content/carousel/pipeline";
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
});

/** Create a carousel post and start composing. Links in the request are researched first (so the composer sees reviewed evidence). */
export const POST = route(async (req: Request) => {
  const b = Body.parse(await req.json());
  const { s, actor } = await guard(b.business);
  const post = await createCarouselPost({ ...b, userId: s.userId, scheduledAt: b.scheduledAt ? new Date(b.scheduledAt) : null });
  const urls = extractUrls(b.request);
  const links = urls.length ? await researchLinks(urls, { business: b.business, userId: s.userId }) : [];
  await queueGenerate(post.id, { actorId: actor.id ?? null, forceManual: b.manual });
  return json({ id: post.id, links });
});
