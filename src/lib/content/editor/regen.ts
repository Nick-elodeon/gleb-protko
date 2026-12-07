/**
 * One picture again, text untouched (package C; SOCIAL-ASSIST-PORT F07 «перегенерация картинки только по явной команде для
 * одного слайда»; the item package B left open) and the single automatic retry after a slide lost its picture.
 * The new version keeps every text, every layout and every other picture as they were (their files are reused, not re-rendered);
 * only this slide's background changes. Money: one image through the gateway, shown before the click (`imageAllowance`).
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { imageAllowance } from "@/lib/ai";
import { UserError } from "@/lib/crm/errors";
import type { Actor } from "@/lib/mutate";
import { logEvent } from "@/lib/posts";
import { buildVersion, currentLayers } from "@/lib/content/carousel/build";
import { isRunCancelled, throwIfCancelled } from "@/lib/ai/cancel";
import { editable } from "@/lib/content/carousel/versions";
import { loadBrief } from "@/lib/content/carousel/composer";
import { downloadProductPicture, generateSlidePicture, isGeminiImageReady, AiUnavailable, REFUSAL_TEXT } from "@/lib/content/carousel/images";

const busy = new Set<string>();
const AI_STRATEGIES = new Set(["generated-context", "infographic"]);

export type RegenCheck = { can: boolean; reason?: string; perPostLeft: number | null; todayLeft: number };

/** What the button shows before the click: can this slide's picture be made again, and how many pictures are left. */
export async function regenCheck(postId: string, slide: number): Promise<RegenCheck> {
  const left = await imageAllowance({ type: "post", id: postId }).catch(() => ({ perPostLeft: 0, todayLeft: 0 }));
  const base = { perPostLeft: left.perPostLeft, todayLeft: left.todayLeft };
  const [p] = await db().select({ composition: schema.posts.composition }).from(schema.posts).where(eq(schema.posts.id, postId));
  const s = (p?.composition as { slides?: { visual: { strategy: string } }[] } | null)?.slides?.[slide - 1];
  if (!s) return { ...base, can: false, reason: "Такого слайда нет." };
  if (!AI_STRATEGIES.has(s.visual.strategy)) return { ...base, can: false, reason: "У этого слайда нет картинки от ИИ: фон — типографика, фото товара или ваше фото." };
  if (!(await isGeminiImageReady(postId))) return { ...base, can: false, reason: "Картинки от ИИ сейчас недоступны (нет ключа Gemini, пауза или исчерпан лимит). Можно загрузить своё фото." };
  return { ...base, can: true };
}

/** Make this slide's picture again. Throws `UserError` with the reason when it cannot. */
export async function regenerateSlidePicture(postId: string, slide: number, actor: Actor): Promise<{ version: number; assetId: string }> {
  const { post, composition } = await editable(postId);
  const s = composition.slides[slide - 1];
  if (!s) throw new UserError(`Слайда ${slide} нет в карусели.`, 400);
  if (!AI_STRATEGIES.has(s.visual.strategy)) throw new UserError("У этого слайда нет картинки от ИИ. Замените фон своим фото.", 409);
  const key = `${postId}:${slide}`;
  if (busy.has(key)) throw new UserError("Картинка этого слайда уже создаётся. Подождите минуту.", 409);
  busy.add(key);
  try {
    const brief = await loadBrief({ postId });
    const v = s.visual;
    let reference: string | null = null;
    if (v.strategy === "generated-context" && v.referenceProduct) {
      const r = await downloadProductPicture(v.referenceProduct.imageUrl, actor.id ?? null);
      if ("asset" in r) reference = r.asset.id;
    }
    let asset;
    // inside a carousel run (autoRegenerate after a generation) «Остановить» stops this paid call too (ai/cancel.ts): no call after a cancel
    throwIfCancelled();
    try {
      asset = await generateSlidePicture({ prompt: v.prompt, artDirection: composition.artDirection, referenceAssetId: reference, postId, business: brief.business, createdBy: actor.id ?? null, infographic: v.strategy === "infographic" });
    } catch (e) {
      if (isRunCancelled(e)) throw e;
      if (e instanceof AiUnavailable) throw new UserError(`${REFUSAL_TEXT[e.reason as keyof typeof REFUSAL_TEXT] ?? "Картинку сейчас сделать нельзя."} Текст и макет остались прежними.`, 409);
      throw new UserError("Картинку сделать не удалось, ничего не изменилось. Попробуйте ещё раз позже.", 409);
    }
    const prev = await currentLayers(postId);
    const r = await buildVersion({
      postId, composition, caption: post.caption, source: "edit", instruction: `Слайд ${slide}: новая картинка (текст не менялся)`, actorId: actor.id ?? null,
      prevLayers: prev, forced: { [slide - 1]: { assetId: asset.id, origin: "ai" } }, brief,
    });
    return { version: r.version, assetId: asset.id };
  } finally { busy.delete(key); }
}

/** Slides whose picture the plan wanted from the model but which fell back to typography. */
export function lostPictures(layers: { slide: number; strategy: string; backgroundAssetId: string | null; origin: string | null; note?: string }[]): number[] {
  return layers.filter((l) => AI_STRATEGIES.has(l.strategy) && !l.backgroundAssetId && Boolean(l.note)).map((l) => l.slide);
}

/**
 * After a fresh AI version whose quality check did not pass cleanly (a slide lost its picture): ONE retry per such slide, only
 * while the post and the day still have image allowance. Sequential, never more than the allowance, never loops.
 */
export async function autoRegenerate(postId: string, actor: Actor): Promise<{ tried: number[]; fixed: number[] }> {
  const [post] = await db().select({ v: schema.posts.currentVersion, q: schema.posts.quality }).from(schema.posts).where(eq(schema.posts.id, postId));
  if (!post?.v) return { tried: [], fixed: [] };
  const [ver] = await db().select({ source: schema.postVersions.source }).from(schema.postVersions).where(and(eq(schema.postVersions.postId, postId), eq(schema.postVersions.version, post.v)));
  if (ver?.source !== "ai") return { tried: [], fixed: [] };
  const [done] = await db().select({ id: schema.postEvents.id }).from(schema.postEvents).where(and(eq(schema.postEvents.postId, postId), eq(schema.postEvents.type, `carousel.auto_regen.${post.v}`))).limit(1);
  if (done) return { tried: [], fixed: [] };
  const layers = await currentLayers(postId);
  const lost = lostPictures(layers ?? []);
  if (!lost.length) return { tried: [], fixed: [] };
  await logEvent(postId, `carousel.auto_regen.${post.v}`, `Слайды ${lost.join(", ")}: картинка не получилась, пробую ещё раз`);
  const tried: number[] = [], fixed: number[] = [];
  for (const n of lost) {
    throwIfCancelled();
    const c = await regenCheck(postId, n);
    if (!c.can) break;
    tried.push(n);
    // a stopped run ends the loop (no paid call for the next slides); any other failure leaves the slide typographic with its note
    try { await regenerateSlidePicture(postId, n, actor); fixed.push(n); } catch (e) { if (isRunCancelled(e)) throw e; }
  }
  return { tried, fixed };
}
