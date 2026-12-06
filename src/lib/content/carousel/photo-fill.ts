/**
 * «Пост из фото»: the composition of such a post is laid over the person's own photos. Slide N gets photo N as its background
 * (origin `user`: the house layout with a photo); slides beyond the photos stay typographic (no paid pictures are generated for
 * a post that started from the person's own shots). Pure DB read, no imports from build/pipeline (they import this file).
 */
import { eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { CarouselComposition } from "@/lib/content-core";
import { planSources, type SlidePlan } from "./layout-plan";

export const PHOTO_ORIGIN = "photo";
export type Forced = Record<number, { assetId: string | null; origin: "user" }>;

export async function photoFill(postId: string, composition: CarouselComposition, o: { canGenerate?: boolean } = {}): Promise<{ composition: CarouselComposition; forced: Forced; plan?: SlidePlan[] } | null> {
  const [p] = await db().select({ origin: schema.posts.origin, src: schema.posts.sourceAssetIds }).from(schema.posts).where(eq(schema.posts.id, postId));
  if (!p) return null;
  // «Пост из фото» and any carousel made with photos picked in the studio: those photos are the backgrounds (owner, 06.12)
  const picked = ((p.src ?? []) as string[]).filter((id) => /^[0-9a-f-]{36}$/iu.test(id));
  const images = picked.length ? await db().select({ id: schema.assets.id, kind: schema.assets.kind }).from(schema.assets).where(inArray(schema.assets.id, picked)) : [];
  const photos = picked.filter((id) => images.some((a) => a.id === id && a.kind === "image"));
  if (p.origin !== PHOTO_ORIGIN && !photos.length) return null;
  const forced: Forced = {};
  if (p.origin === PHOTO_ORIGIN) {
    // «Пост из фото»: slide N = photo N, no paid pictures beyond the person's shots
    const slides = composition.slides.map((s, i) => {
      if (i < photos.length) { forced[i] = { assetId: photos[i]!, origin: "user" }; return s; }
      return { ...s, visual: { strategy: "typographic" as const, prompt: "Фон бренда без картинки" } };
    });
    return { composition: { ...composition, slides }, forced };
  }
  // A studio carousel: the layout is planned before the render (layout-plan.ts): photos are spread over the slides, the others are
  // a generated picture (when generation is available) or a designed slide without a photo.
  const canGenerate = o.canGenerate ?? false;
  const plan = planSources(composition.slides.map((s) => ({ role: s.role, headline: s.copy.headline, body: s.copy.body })), photos.length, canGenerate);
  const slides = composition.slides.map((s, i) => {
    const pl = plan[i]!;
    if (pl.source === "photo") { forced[i] = { assetId: photos[pl.photo!]!, origin: "user" }; return { ...s, visual: { strategy: "typographic" as const, prompt: "Фото человека на фоне" } }; }
    if (!canGenerate || s.visual.strategy === "catalog-image") return s;
    if (pl.source === "ai") {
      return s.visual.strategy === "typographic"
        ? { ...s, visual: { strategy: "generated-context" as const, depictsExactProduct: false as const, prompt: `${s.copy.headline}. ${s.copy.body}`.trim().slice(0, 400) } } : s;
    }
    return s.visual.strategy === "typographic" ? s : { ...s, visual: { strategy: "typographic" as const, prompt: "Фон бренда без картинки" } };
  });
  return { composition: { ...composition, slides }, forced, plan };
}
