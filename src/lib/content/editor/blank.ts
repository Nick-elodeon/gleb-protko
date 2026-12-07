/**
 * «Конструктор»: a carousel without any model (package C, F11; works with no key). N plain slides on the brand surface with the
 * house layout; the person opens the layer editor and types the text. Costs nothing and writes no `ai_runs`.
 */
import { carouselComposition } from "@/lib/content-core";
import type { Business, Lang } from "@/lib/db/schema";
import { createCarouselPost } from "@/lib/content/carousel/pipeline";
import { buildVersion } from "@/lib/content/carousel/build";
import { UserError } from "@/lib/crm/errors";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { usablePhotos } from "@/lib/content/photo-post";

export const BLANK_MAX_SLIDES = 10;

/** Первая фраза брифа — заголовок первого слайда (до 80 знаков, по границе слова). */
export function headlineFromBrief(brief: string): string {
  const one = brief.replace(/\s+/gu, " ").trim();
  if (!one) return "";
  const first = one.split(/(?<=[.!?])\s/u)[0]!.replace(/[.!?]+$/u, "");
  if (first.length <= 80) return first;
  const cut = first.slice(0, 80);
  return cut.slice(0, Math.max(cut.lastIndexOf(" "), 40)).trim();
}

/**
 * Карусель без ИИ. Если выбраны фото — слайд N получает фото N в порядке выбора (слайдов столько же, сколько фото), бриф становится
 * заголовком первого слайда и подписью. Пока в ней нет ни одного своего слова, пост остаётся черновиком (не «Готов» и не «На проверке»).
 */
export async function createBlankCarousel(o: { business: Business; slides: number; language: Lang; userId: string | null; title?: string; brief?: string; assetIds?: string[]; session?: { businesses: readonly Business[] }; format?: "4:5" | "1:1" | "9:16" }) {
  const brief = (o.brief ?? "").trim();
  const photos = o.assetIds?.length && o.session ? (await usablePhotos(o.session, o.business, o.assetIds)).assetIds.slice(0, BLANK_MAX_SLIDES) : [];
  const n = photos.length || Math.round(o.slides);
  if (!Number.isFinite(n) || n < 1 || n > BLANK_MAX_SLIDES) throw new UserError(`В карусели от 1 до ${BLANK_MAX_SLIDES} слайдов.`, 400);
  const title = o.title?.trim() || headlineFromBrief(brief);
  const post = await createCarouselPost({ business: o.business, request: brief || o.title?.trim() || "Карусель вручную", language: o.language, origin: "blank", userId: o.userId, assetIds: photos, ...(o.format ? { format: o.format } : {}) });
  const word = o.language === "lv" ? "Virsraksts" : o.language === "en" ? "Headline" : "Заголовок";
  const composition = carouselComposition.parse({
    version: 1, language: o.language, humanReviewRequired: true, artDirection: "Спокойный фон бренда, крупный читаемый текст",
    slides: Array.from({ length: n }, (_, i) => ({
      number: i + 1, role: i === 0 ? "hook" : i === n - 1 && n > 1 ? "cta" : "benefit", copy: { headline: i === 0 ? (title || word).slice(0, 80) : `${word} ${i + 1}`, body: "" },
      visual: { strategy: "typographic", prompt: "Фон бренда без картинки" }, claimsToReview: [],
    })),
  });
  const forced = Object.fromEntries(photos.map((id, i) => [i, { assetId: id, origin: "user" as const }]));
  const r = await buildVersion({ postId: post.id, composition, caption: brief.slice(0, 2200), source: "manual", instruction: "Пустая карусель из конструктора", actorId: o.userId, ...(photos.length ? { forced } : {}) });
  // «Готов» значит «текст есть, можно проверять»; у заготовки текста ещё нет.
  await db().update(schema.posts).set({ status: "draft", updatedAt: new Date() }).where(and(eq(schema.posts.id, post.id), eq(schema.posts.status, "ready")));
  return { postId: post.id, version: r.version };
}
