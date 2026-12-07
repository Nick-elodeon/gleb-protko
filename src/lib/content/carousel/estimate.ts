/** Cost of a carousel before and after (row 17: «стоимость видна на карточке»). Worst-case estimate from the gateway price tables; actual from `ai_runs`. */
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { estimateAnthropicCents, IMAGE_RESERVE_CENTS } from "@/lib/ai/pricing";
import { presetSlideRange, type StylePresetId } from "@/lib/content-core";
import { imageUnavailableReason } from "./images";

export type Estimate = { slides: number; images: number; textCents: number; imageCents: number; totalCents: number; imagesAvailable: boolean; /** why pictures will not be drawn (no money, no key, a limit); null when they will */ imagesNote: string | null };

export async function estimateCarousel(o: { preset?: string; postId?: string; links?: number }): Promise<Estimate> {
  const range = presetSlideRange((o.preset ?? "auto") as StylePresetId);
  const slides = Math.round((range.min + range.max) / 2);
  const imagesNote = await imageUnavailableReason(o.postId);
  const imagesAvailable = imagesNote === null;
  const images = imagesAvailable ? Math.max(1, Math.round(slides * 0.6)) : 0;
  const textCents = Math.round(estimateAnthropicCents(6_000 + (o.links ?? 0) * 1_500, 6_000) * 100) / 100;
  const imageCents = images * IMAGE_RESERVE_CENTS;
  return { slides, images, textCents, imageCents, totalCents: Math.round((textCents + imageCents) * 100) / 100, imagesAvailable, imagesNote };
}

/** Real money spent on one post (all its ai_runs), in cents. */
export async function postSpentCents(postId: string): Promise<{ cents: number; runs: number }> {
  const [r] = await db().select({ c: sql<number>`coalesce(sum(${schema.aiRuns.costCents}), 0)::float`, n: sql<number>`count(*)::int` }).from(schema.aiRuns)
    .where(and(eq(schema.aiRuns.entityType, "post"), eq(schema.aiRuns.entityId, postId)));
  return { cents: r?.c ?? 0, runs: r?.n ?? 0 };
}
