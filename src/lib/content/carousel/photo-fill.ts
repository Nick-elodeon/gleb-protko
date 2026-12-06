/**
 * «Пост из фото»: the composition of such a post is laid over the person's own photos. Slide N gets photo N as its background
 * (origin `user`: the house layout with a photo); slides beyond the photos stay typographic (no paid pictures are generated for
 * a post that started from the person's own shots). Pure DB read, no imports from build/pipeline (they import this file).
 */
import { eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { CarouselComposition } from "@/lib/content-core";

export const PHOTO_ORIGIN = "photo";
export type Forced = Record<number, { assetId: string | null; origin: "user" }>;

export async function photoFill(postId: string, composition: CarouselComposition): Promise<{ composition: CarouselComposition; forced: Forced } | null> {
  const [p] = await db().select({ origin: schema.posts.origin, src: schema.posts.sourceAssetIds }).from(schema.posts).where(eq(schema.posts.id, postId));
  if (!p) return null;
  // «Пост из фото» and any carousel made with photos picked in the studio: those photos are the backgrounds (owner, 06.12)
  const picked = ((p.src ?? []) as string[]).filter((id) => /^[0-9a-f-]{36}$/iu.test(id));
  const images = picked.length ? await db().select({ id: schema.assets.id, kind: schema.assets.kind }).from(schema.assets).where(inArray(schema.assets.id, picked)) : [];
  const photos = picked.filter((id) => images.some((a) => a.id === id && a.kind === "image"));
  if (p.origin !== PHOTO_ORIGIN && !photos.length) return null;
  const forced: Forced = {};
  const slides = composition.slides.map((s, i) => {
    if (i < photos.length) { forced[i] = { assetId: photos[i]!, origin: "user" }; return s; }
    // «Пост из фото»: no paid pictures beyond the person's shots; a studio carousel keeps its own plan for the other slides
    return p.origin === PHOTO_ORIGIN ? { ...s, visual: { strategy: "typographic" as const, prompt: "Фон бренда без картинки" } } : s;
  });
  return { composition: { ...composition, slides }, forced };
}
