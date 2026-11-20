/**
 * «Пост из фото» (D16, путь без бота): files uploaded from the phone are pool materials (people = «без людей» by default) →
 * `createPostFromPhotos` makes a carousel post with those photos, starts the existing `carousel_composer` pipeline with the
 * brand style, and when the draft passes the checks it asks for ONE approval `post.publish` (the card in «Решения»).
 * Without an AI key (or when the gateway refuses) the draft is built from the template on the same photos and no card is asked:
 * there is no text to approve yet. Nothing is published here: publication always follows a «Да» (and a stop switch).
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business, Lang } from "@/lib/db/schema";
import { carouselComposition } from "@/lib/content-core";
import { aiReady } from "@/lib/ai";
import { UserError } from "@/lib/crm/errors";
import type { Actor } from "@/lib/mutate";
import * as ig from "@/lib/instagram";
import { createCarouselPost, queueGenerate, submitCarousel } from "./carousel/pipeline";
import { buildVersion } from "./carousel/build";
import { getKit } from "./carousel/brand";
import { PHOTO_ORIGIN, photoFill } from "./carousel/photo-fill";
import { activeConnectionFor } from "./publish/connections";
import { PHOTO_TEXT as T } from "./photo-texts";

export const PHOTO_MAX = T.max;
const MS = schema.materialItems;

/** Photos of the pool the person may turn into a post: live (not hold/trash/archive/deleted), no «особые данные», no possible minors. */
export async function usablePhotos(s: { businesses: readonly Business[] }, business: Business, assetIds: readonly string[]): Promise<{ assetIds: string[]; skipped: number }> {
  const ids = [...new Set(assetIds)].slice(0, 40);
  if (!ids.length) return { assetIds: [], skipped: 0 };
  const rows = await db().select({ id: schema.assets.id, m: MS }).from(MS).innerJoin(schema.assets, eq(schema.assets.id, MS.assetId))
    .where(and(inArray(schema.assets.id, ids), isNull(MS.deletedAt), isNull(schema.assets.deletedAt), eq(MS.kind, "photo")));
  const byId = new Map(rows.map((r) => [r.id, r.m]));
  const ok: string[] = [];
  for (const id of ids) {
    const m = byId.get(id);
    if (!m) continue;
    if (m.state !== "inbox" && m.state !== "ready") continue;
    if (m.sensitive || m.minorsPossible) continue;
    if (m.business && !s.businesses.includes(m.business)) continue;
    ok.push(id);
  }
  return { assetIds: ok.slice(0, PHOTO_MAX), skipped: ids.length - ok.length };
}

/** Will the post go out by itself after «Да» (account connected) or is it a package to publish by hand? */
export async function instagramState(business: Business): Promise<{ connected: boolean; label: string; tip: string | null }> {
  const conn = await activeConnectionFor(business, "instagram").catch(() => null);
  const legacy = conn ? null : await ig.getConnection().catch(() => null);
  const connected = Boolean(conn || legacy);
  return { connected, label: connected ? T.igOn : T.igOff, tip: connected ? null : T.igOffTip };
}

export type PhotoPostResult = { postId: string; mode: "ai" | "template"; used: number; skipped: number; instagram: boolean; message: string };

export async function createPostFromPhotos(i: { business: Business; assetIds: string[]; note?: string; language?: Lang; userId: string | null; actor: Actor; session: { businesses: readonly Business[] } }): Promise<PhotoPostResult> {
  const { assetIds, skipped } = await usablePhotos(i.session, i.business, i.assetIds);
  if (!assetIds.length) throw new UserError(T.none, 422);
  const kit = await getKit(i.business);
  const note = i.note?.trim();
  const request = (note || `Пост из ${assetIds.length} фото для «${kit.name}». Тема по описанию бренда, без цен, скидок и обещаний результата.`).slice(0, 1000);
  const post = await createCarouselPost({ business: i.business, request, language: i.language, assetIds, origin: PHOTO_ORIGIN, userId: i.userId });
  const instagram = (await instagramState(i.business)).connected;
  if (await aiReady().catch(() => false)) {
    await queueGenerate(post.id, { actorId: i.actor.id ?? null });
    return { postId: post.id, mode: "ai", used: assetIds.length, skipped, instagram, message: T.building };
  }
  await buildPhotoTemplate(post.id, i.actor.id ?? null);
  return { postId: post.id, mode: "template", used: assetIds.length, skipped, instagram, message: T.noKey };
}

/** Draft from the template: the house layout on the person's photos, placeholder headings, empty caption. No model, no cost, no card. */
export async function buildPhotoTemplate(postId: string, actorId: string | null): Promise<{ version: number }> {
  const [p] = await db().select().from(schema.posts).where(eq(schema.posts.id, postId));
  if (!p) throw new UserError("Пост не найден.", 400);
  const n = Math.max(1, Math.min(PHOTO_MAX, ((p.sourceAssetIds ?? []) as string[]).length));
  const lang = p.language;
  const word = lang === "lv" ? "Virsraksts" : lang === "en" ? "Headline" : "Заголовок";
  const composition = carouselComposition.parse({
    version: 1, language: lang, humanReviewRequired: true, artDirection: "Ваши фото, спокойный крупный текст бренда",
    slides: Array.from({ length: n }, (_, i) => ({
      number: i + 1, role: i === 0 ? "hook" : i === n - 1 && n > 1 ? "cta" : "benefit", copy: { headline: i === 0 ? `${word}` : `${word} ${i + 1}`, body: "" },
      visual: { strategy: "typographic", prompt: "Фон бренда без картинки" }, claimsToReview: [],
    })),
  });
  const fill = await photoFill(postId, composition);
  const r = await buildVersion({ postId, composition: fill?.composition ?? composition, caption: "", source: "manual", instruction: "Черновик из шаблона на фото", actorId, ...(fill ? { forced: fill.forced } : {}) });
  await db().update(schema.posts).set({ status: "draft", updatedAt: new Date() }).where(and(eq(schema.posts.id, postId), eq(schema.posts.status, "ready")));
  return { version: r.version };
}

/** After the composer succeeded on a photo post: ask the ONE approval when the checks pass; otherwise the draft waits for a person. */
export async function finishPhotoPost(postId: string, actor: Actor): Promise<{ asked: boolean; approvalId: string | null }> {
  const [p] = await db().select({ origin: schema.posts.origin, status: schema.posts.status, v: schema.posts.currentVersion }).from(schema.posts).where(eq(schema.posts.id, postId));
  if (!p || p.origin !== PHOTO_ORIGIN || !p.v || p.status !== "ready") return { asked: false, approvalId: null };
  try {
    const r = await submitCarousel(postId, actor);
    return { asked: Boolean(r.approvalId), approvalId: r.approvalId };
  } catch {
    return { asked: false, approvalId: null }; // blocking checks: the draft stays «ready», the studio says what to fix
  }
}

export type PhotoPostStatus = {
  postId: string; state: "building" | "asked" | "draft" | "needs_fix" | "failed"; mode: "ai" | "template" | null;
  approvalId: string | null; error: string | null; instagram: boolean; message: string;
};

export async function photoPostStatus(postId: string): Promise<PhotoPostStatus | null> {
  const [p] = await db().select().from(schema.posts).where(eq(schema.posts.id, postId));
  if (!p) return null;
  const [ap] = await db().select({ id: schema.approvals.id }).from(schema.approvals)
    .where(and(eq(schema.approvals.kind, "post.publish"), eq(schema.approvals.entityType, "post"), eq(schema.approvals.entityId, postId), eq(schema.approvals.status, "pending"))).limit(1);
  const [v] = p.currentVersion ? await db().select({ source: schema.postVersions.source }).from(schema.postVersions)
    .where(and(eq(schema.postVersions.postId, postId), eq(schema.postVersions.version, p.currentVersion))) : [];
  const mode: PhotoPostStatus["mode"] = v ? (v.source === "ai" ? "ai" : "template") : null;
  const instagram = (await instagramState(p.business)).connected;
  const base = { postId, mode, approvalId: ap?.id ?? null, instagram, error: p.error };
  if (ap || ["pending_approval", "approved", "scheduled", "publishing", "published"].includes(p.status)) return { ...base, state: "asked", message: T.readyAsk };
  if (p.status === "generating") return { ...base, state: "building", message: T.building };
  if (p.status === "failed") return { ...base, state: "failed", message: p.error ?? T.failed };
  if (mode === "template") return { ...base, state: "draft", message: T.noKey };
  if (p.currentVersion > 0) return { ...base, state: "needs_fix", message: T.needFix };
  return { ...base, state: "building", message: T.building };
}
