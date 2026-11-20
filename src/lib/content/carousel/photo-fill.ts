/**
 * «Пост из фото»: the composition of such a post is laid over the person's own photos. Slide N gets photo N as its background
 * (origin `user`: the house layout with a photo); slides beyond the photos stay typographic (no paid pictures are generated for
 * a post that started from the person's own shots). Pure DB read, no imports from build/pipeline (they import this file).
 */
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { CarouselComposition } from "@/lib/content-core";

export const PHOTO_ORIGIN = "photo";
export type Forced = Record<number, { assetId: string | null; origin: "user" }>;

export async function photoFill(postId: string, composition: CarouselComposition): Promise<{ composition: CarouselComposition; forced: Forced } | null> {
  const [p] = await db().select({ origin: schema.posts.origin, src: schema.posts.sourceAssetIds }).from(schema.posts).where(eq(schema.posts.id, postId));
  if (!p || p.origin !== PHOTO_ORIGIN) return null;
  const photos = (p.src ?? []) as string[];
  const forced: Forced = {};
  const slides = composition.slides.map((s, i) => {
    if (i < photos.length) { forced[i] = { assetId: photos[i]!, origin: "user" }; return s; }
    return { ...s, visual: { strategy: "typographic" as const, prompt: "Фон бренда без картинки" } };
  });
  return { composition: { ...composition, slides }, forced };
}
