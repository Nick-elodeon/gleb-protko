/**
 * Pictures of slides (rows 8–11; SA F04): the five strategies.
 *  catalog-image      the product photo from the researched page (downloaded through safeFetch)
 *  generated-context  Gemini scene through the gateway (`slide_image`); a product photo goes as a reference only if it is public C1
 *  infographic        Gemini, the same way
 *  typographic        no picture: the background is drawn locally
 *  user-image         the person's own photo «как есть» (local, nothing goes to a provider) — `setSlideBackground`
 * Without a Gemini key, over a limit or for a C2/C3 reference the slide falls back to typography and says why.
 */
import sharp from "sharp";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Asset, Business } from "@/lib/db/schema";
import { aiStatus, generateImage, imageAllowance, AiUnavailable, REFUSAL_TEXT } from "@/lib/ai";
import { noCreditNow } from "@/lib/ai/gateway";
import { newKey, putObject } from "@/lib/storage";
import { fetchWeb, IMAGE_ACCEPT, fetchErrorText } from "./net";

export const MAX_PICTURE_BYTES = 8_000_000;

/**
 * Why no picture can be drawn right now, in words for the person; null when Gemini is connected, has money and the post has allowance.
 * One answer for «can we draw» and «what do we say when we cannot»: a provider account without money (402) is remembered by the gateway for
 * 10 minutes, so the next carousel does not try slide by slide and does not fall back silently.
 */
export async function imageUnavailableReason(postId?: string): Promise<string | null> {
  const st = await aiStatus();
  if (st.paused) return REFUSAL_TEXT.paused;
  if (!st.gemini?.connected) return "Генератор картинок не подключён.";
  const broke = noCreditNow("gemini");
  if (broke) return REFUSAL_TEXT[broke];
  const left = await imageAllowance(postId ? { type: "post", id: postId } : null);
  return left.todayLeft > 0 && (left.perPostLeft === null || left.perPostLeft > 0) ? null : REFUSAL_TEXT.image_limit;
}

/** Gemini is connected, has money and the post still has image allowance. */
export const isGeminiImageReady = async (postId?: string): Promise<boolean> => (await imageUnavailableReason(postId)) === null;

export type StoredPicture = { assetId: string; asset: Asset };

/** Normalise and store a picture (≤ 2160 px JPEG). Product / AI pictures are C1 and public (reference-able); nothing here is a photo of a person from the library. */
export async function storePicture(buf: Buffer, o: { source: "web" | "system" | "render"; name: string; dataClass?: "C1" | "C2"; createdBy?: string | null; width?: number; height?: number; keepPng?: boolean }): Promise<Asset> {
  const jpeg = o.keepPng ? buf : await sharp(buf).rotate().resize(2160, 2160, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 90 }).toBuffer();
  const meta = await sharp(jpeg).metadata();
  const key = newKey(o.source === "render" ? "out" : "img", o.keepPng ? "png" : "jpg");
  await putObject(key, jpeg, o.keepPng ? "image/png" : "image/jpeg");
  const [row] = await db().insert(schema.assets).values({
    kind: "image", storageKey: key, mime: o.keepPng ? "image/png" : "image/jpeg", bytes: jpeg.length, width: o.width ?? meta.width ?? null, height: o.height ?? meta.height ?? null,
    source: o.source, originalName: o.name.slice(0, 120), dataClass: o.dataClass ?? "C1", visibility: "public", createdBy: o.createdBy ?? null,
  }).returning();
  return row;
}

/** Download the product photo of a reviewed page. Returns null with a reason when it cannot be used. */
export async function downloadProductPicture(imageUrl: string, createdBy: string | null): Promise<{ asset: Asset } | { error: string }> {
  try {
    const r = await fetchWeb(imageUrl, { accept: IMAGE_ACCEPT, maxBytes: MAX_PICTURE_BYTES, timeoutMs: 15_000 });
    if (!r.ok) return { error: `Фото товара не открылось (ответ ${r.status}).` };
    const meta = await sharp(r.body).metadata().catch(() => null);
    if (!meta?.width || !meta.height) return { error: "Файл по ссылке не похож на картинку." };
    if (meta.width < 300 || meta.height < 300) return { error: "Фото товара слишком маленькое для слайда." };
    return { asset: await storePicture(r.body, { source: "web", name: new URL(imageUrl).pathname.split("/").pop() || "product.jpg", createdBy }) };
  } catch (e) { return { error: fetchErrorText(e) }; }
}

const SCENE_RULES = "Вертикальный кадр 4:5, сцена заполняет весь кадр. Без читаемого текста, букв, логотипов, водяных знаков и рамок: текст рисует система. Не показывай крупным планом лица людей.";

/** One Gemini picture for a slide; throws `AiUnavailable` (caller falls back) or a model error. */
export async function generateSlidePicture(o: { prompt: string; artDirection?: string; referenceAssetId?: string | null; postId: string; business: Business; createdBy: string | null; infographic?: boolean }): Promise<Asset> {
  const prompt = [
    o.infographic ? "Нарисуй чистую инфографику-фон: простые крупные формы и значки по смыслу, место под текст сверху." : "Нарисуй фон слайда.", o.prompt,
    o.artDirection ? `Общий стиль всей карусели: ${o.artDirection}. Держи эту среду, свет, цвет и степень реализма.` : "", SCENE_RULES,
  ].filter(Boolean).join("\n");
  const r = await generateImage({
    agentKey: "slide_image", feature: "image", prompt, referenceAssetIds: o.referenceAssetId ? [o.referenceAssetId] : [], aspect: "4:5", count: 1,
    entity: { type: "post", id: o.postId }, business: o.business, createdBy: o.createdBy,
  });
  const img = r.images[0]!;
  const stored = await storePicture(img.data, { source: "system", name: "slide-ai.jpg", createdBy: o.createdBy });
  const [row] = await db().update(schema.assets).set({ source: "ai", sha256: img.sha256 }).where(eq(schema.assets.id, stored.id)).returning();
  return row;
}

export { AiUnavailable, REFUSAL_TEXT };
