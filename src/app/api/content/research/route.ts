import { z } from "zod";
import { route, json } from "@/lib/http";
import { guard, BusinessId } from "@/lib/content/carousel/guard";
import { researchLinks, reviewResearch } from "@/lib/content/carousel/research";

export const POST = route(async (req: Request) => {
  const b = z.object({ business: BusinessId, urls: z.array(z.string().max(2000)).min(1).max(6), fresh: z.boolean().optional() }).parse(await req.json());
  const { s } = await guard(b.business);
  return json({ links: await researchLinks(b.urls, { business: b.business, userId: s.userId, fresh: b.fresh }) });
});

export const PATCH = route(async (req: Request) => {
  const b = z.object({ business: BusinessId, id: z.string().uuid(), review: z.enum(["accepted", "rejected", "pending"]) }).parse(await req.json());
  await guard(b.business);
  await reviewResearch(b.id, b.review);
  return json({ ok: true });
});
