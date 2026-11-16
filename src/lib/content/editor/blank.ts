/**
 * «Конструктор»: a carousel without any model (package C, F11; works with no key). N plain slides on the brand surface with the
 * house layout; the person opens the layer editor and types the text. Costs nothing and writes no `ai_runs`.
 */
import { carouselComposition } from "@/lib/content-core";
import type { Business, Lang } from "@/lib/db/schema";
import { createCarouselPost } from "@/lib/content/carousel/pipeline";
import { buildVersion } from "@/lib/content/carousel/build";
import { UserError } from "@/lib/crm/errors";

export const BLANK_MAX_SLIDES = 10;

export async function createBlankCarousel(o: { business: Business; slides: number; language: Lang; userId: string | null; title?: string }) {
  const n = Math.round(o.slides);
  if (!Number.isFinite(n) || n < 1 || n > BLANK_MAX_SLIDES) throw new UserError(`В карусели от 1 до ${BLANK_MAX_SLIDES} слайдов.`, 400);
  const post = await createCarouselPost({ business: o.business, request: o.title?.trim() || "Карусель вручную", language: o.language, origin: "blank", userId: o.userId });
  const word = o.language === "lv" ? "Virsraksts" : o.language === "en" ? "Headline" : "Заголовок";
  const composition = carouselComposition.parse({
    version: 1, language: o.language, humanReviewRequired: true, artDirection: "Спокойный фон бренда, крупный читаемый текст",
    slides: Array.from({ length: n }, (_, i) => ({
      number: i + 1, role: i === 0 ? "hook" : i === n - 1 && n > 1 ? "cta" : "benefit", copy: { headline: i === 0 ? (o.title?.trim() || word).slice(0, 80) : `${word} ${i + 1}`, body: "" },
      visual: { strategy: "typographic", prompt: "Фон бренда без картинки" }, claimsToReview: [],
    })),
  });
  const r = await buildVersion({ postId: post.id, composition, caption: "", source: "manual", instruction: "Пустая карусель из конструктора", actorId: o.userId });
  return { postId: post.id, version: r.version };
}
