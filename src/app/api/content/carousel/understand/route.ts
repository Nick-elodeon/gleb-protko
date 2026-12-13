import { z } from "zod";
import { inArray } from "drizzle-orm";
import { route, json } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { guard, BusinessId } from "@/lib/content/carousel/guard";
import { assertAssetsOfBusiness } from "@/lib/posts";
import { understandBrief } from "@/lib/content/carousel/brief-understand";

const Body = z.object({ business: BusinessId, brief: z.string().max(4000), assetIds: z.array(z.string().uuid()).max(20).default([]) });

/** POST /api/content/carousel/understand — «Понял так»: the person's «Что сделать» read into slides / photo per slide / language / tone / CTA. */
export const POST = route(async (req: Request) => {
  const b = Body.parse(await req.json());
  const { s } = await guard(b.business);
  await assertAssetsOfBusiness(b.business, b.assetIds);
  const rows = b.assetIds.length ? await db().select({ id: schema.assets.id, description: schema.assets.description }).from(schema.assets).where(inArray(schema.assets.id, b.assetIds)) : [];
  const photos = b.assetIds.map((id) => ({ assetId: id, description: rows.find((r) => r.id === id)?.description ?? null }));
  const { aiReady } = await import("@/lib/ai");
  return json(await understandBrief({ business: b.business, brief: b.brief, photos, userId: s.userId, ai: await aiReady().catch(() => false) }));
});
