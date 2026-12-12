import { route, json, uuidParam } from "@/lib/http";
import { guard, postBusiness } from "@/lib/content/carousel/guard";
import { currentLayers } from "@/lib/content/carousel/build";
import { businessPhotoRows, toMaterialPhoto } from "@/lib/pool/business-photos";

type Ctx = { params: Promise<{ id: string }> };

/**
 * «Фото из материалов» of a slide: ALL photos of this post's business (plus «Общее», never the other brand's), newest first, and which photo each slide of the
 * current version has now (`slides[i]`), so the picker marks «на этом слайде» / «уже в карусели».
 */
export const GET = route(async (_req: Request, ctx: Ctx) => {
  const id = uuidParam((await ctx.params).id);
  const business = await postBusiness(id);
  await guard(business);
  const [rows, layers] = await Promise.all([businessPhotoRows(business), currentLayers(id)]);
  return json({ photos: rows.map(toMaterialPhoto), slides: (layers ?? []).map((l) => l.backgroundAssetId ?? null) });
});
