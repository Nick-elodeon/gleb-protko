/**
 * Slide format of a carousel (Social Assist `src/lib/carousel-format.ts`, as is): Лента 4:5 (default), Квадрат 1:1, Stories 9:16.
 * The choice is remembered per business in the browser (like SA per brand), travels with the create request as `format`, is kept on
 * the post (`posts.carousel_options.format`) until the first version exists, and then lives in every layout (`layout.canvas`).
 * Pure: used by the server (build, publish) and the browser (pill, previews, thumbnails).
 */
import { CANVAS_FORMATS, CANVAS_FORMAT_IDS, canvasFormatOf, canvasOf, parseCanvasFormat, type CanvasFormat } from "@/lib/content-core/carousel-layout";

export type { CanvasFormat };
export const FORMAT_IDS = CANVAS_FORMAT_IDS;
export const formatSize = (format: CanvasFormat) => `${CANVAS_FORMATS[format].width}×${CANVAS_FORMATS[format].height}`;
/** CSS `aspect-ratio` of a slide of this format. */
export const formatAspect = (format: CanvasFormat) => `${CANVAS_FORMATS[format].width} / ${CANVAS_FORMATS[format].height}`;
/** Message key suffix of the format name (content.carouselFormat.<key>). */
export const FORMAT_KEY: Record<CanvasFormat, "feed" | "square" | "stories"> = { "4:5": "feed", "1:1": "square", "9:16": "stories" };

export const formatStorageKey = (business: string) => `gp-carousel-format:${business}`;
/** A stored or requested value; anything unknown is the default 4:5 feed slide. */
export const parseStoredFormat = (raw: unknown): CanvasFormat => parseCanvasFormat(raw);
export function readStoredFormat(business: string, storage?: Pick<Storage, "getItem">): CanvasFormat {
  try { return parseStoredFormat((storage ?? localStorage).getItem(formatStorageKey(business))); } catch { return "4:5"; }
}
export function writeStoredFormat(business: string, format: CanvasFormat, storage?: Pick<Storage, "setItem">) {
  try { (storage ?? localStorage).setItem(formatStorageKey(business), format); } catch { /* optional */ }
}

/** The format of a built carousel: from its first layout (a layout without `canvas` is 4:5). */
export function formatOfLayers(layers: ReadonlyArray<{ layout?: { canvas?: { width: number; height: number } } }> | null | undefined): CanvasFormat | null {
  const first = layers?.[0]?.layout;
  return first ? canvasFormatOf(canvasOf(first)) ?? "4:5" : null;
}

/** The format of a post: the built layers win, then what was asked at creation, then 4:5. */
export function postFormat(post: { carouselOptions?: { format?: string } | null }, layers?: ReadonlyArray<{ layout?: { canvas?: { width: number; height: number } } }> | null): CanvasFormat {
  return formatOfLayers(layers) ?? parseCanvasFormat(post.carouselOptions?.format);
}

/** Stories 9:16 slides are published only as stories (SA: «Stories 9:16 публикуются только как сториз»). */
export const isStoriesFormat = (format: CanvasFormat | null | undefined) => format === "9:16";
