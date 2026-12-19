/**
 * «Видео» → «Выложить»: what the publish window of the one video screen needs, on the existing post flow
 * (createPost → render → approvePost → publishPost, `posts.ts` / `content/publish/deliveries.ts`); nothing is published here:
 *   — `publishInfo`: which networks of the business are really connected (Instagram, Facebook), may this person approve, the nearest slot;
 *   — `suggestCaption`: the caption written by the existing generator from what is said in the video (empty when the AI is off — honest);
 *   — `startPublish`: a Reels post made from the finished video, rendered by the existing render job (the same one every Reels goes through);
 *   — `publishState`: where that post stands (rendering → ready for the decision).
 * The decision itself («Выложить» / «Запланировать») is the person's press: the screen calls the post's own `approve` action.
 */
import { and, eq, inArray, desc } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { HttpError, type Session } from "@/lib/auth";
import { assertCan, can } from "@/lib/auth/can";
import { assertBiz } from "@/lib/auth/biz-guard";
import { createPost, getBrand, nextSlot } from "@/lib/posts";
import { activeConnectionFor, instagramPath } from "@/lib/content/publish/connections";
import { handleOf } from "@/lib/content/publish/deliveries";
import { enqueue, Q } from "@/lib/queue";
import { SCHEDULE_MIN_LEAD_MIN } from "@/lib/content/schedule-min";

type Lang = "lv" | "ru" | "en";
export type PublishNetwork = { id: "instagram" | "facebook"; connected: boolean; handle: string | null };
export type PublishInfo = {
  networks: PublishNetwork[];
  /** may this person press «Выложить» himself (approval.decide); false = the post goes to «Решения» for the owner / a manager */
  canDecide: boolean;
  /** the nearest free slot of the brand for a Reels (ISO), null when the brand rules leave none */
  slot: string | null; slotNote: string | null;
  minLeadMin: number; language: Lang;
};

/** Pure: what the window may offer from the networks — connected ones ticked, not connected ones never active. */
export function defaultPlatforms(networks: readonly PublishNetwork[]): Array<"instagram" | "facebook"> {
  return networks.filter((n) => n.connected).map((n) => n.id);
}

export async function publishInfo(s: Session, business: Business): Promise<PublishInfo> {
  assertBiz(s, business);
  assertCan(s, "content.write", { business }, "Недостаточно прав для публикации видео.");
  const ig = await instagramPath(business).catch(() => ({ kind: "manual" as const }));
  const igConn = ig.kind === "connection" ? ig.connection : null;
  const fb = await activeConnectionFor(business, "facebook").catch(() => null);
  const networks: PublishNetwork[] = [
    { id: "instagram", connected: ig.kind !== "manual", handle: handleOf(igConn?.username ?? (ig.kind === "legacy" ? ig.username : null)) },
    { id: "facebook", connected: !!fb, handle: handleOf(fb?.username) },
  ];
  let slot: string | null = null, slotNote: string | null = null;
  try { slot = (await nextSlot("reel", new Date(), business)).toISOString(); } catch (e) { slotNote = e instanceof Error ? e.message : "Нет свободного слота."; }
  const brand = await getBrand(business);
  const language = (brand.defaultLanguages[0] ?? "ru") as Lang;
  // a post made here is this person's own: the owner decides his own posts, a manager never his own request (the same rule as the post's approve action)
  const canDecide = can(s, "approval.decide", { type: "post", business, authorId: s.role === "owner" ? null : s.userId });
  return { networks, canDecide, slot, slotNote, minLeadMin: SCHEDULE_MIN_LEAD_MIN, language };
}

/** The caption (with the hashtags at its end) from what is said in the video; "" when nothing is said or the AI is not connected. Never throws. */
export async function suggestCaption(s: Session, input: { business: Business; projectId?: string | null; sourceAssetId?: string | null; language?: Lang }): Promise<{ caption: string; why: "ok" | "no_ai" | "no_speech" | "failed" }> {
  assertBiz(s, input.business);
  assertCan(s, "content.write", { business: input.business }, "Недостаточно прав.");
  try {
    const { aiReady, generatePost } = await import("@/lib/ai");
    if (!(await aiReady())) return { caption: "", why: "no_ai" };
    let transcript = "";
    if (input.projectId) {
      const { projectTranscript } = await import("./service");
      transcript = await projectTranscript(s, input.projectId);
    } else if (input.sourceAssetId) {
      const { storedSpeech } = await import("./speech-store");
      const w = (await storedSpeech([input.sourceAssetId])).get(input.sourceAssetId);
      transcript = (w?.words ?? []).map((x) => x.text).join(" ").replace(/\s+/gu, " ").trim().slice(0, 4000);
    }
    if (!transcript) return { caption: "", why: "no_speech" };
    const brand = await getBrand(input.business);
    const language = input.language ?? ((brand.defaultLanguages[0] ?? "ru") as Lang);
    const g = await generatePost({ format: "reel", language, brief: "", assets: [{ index: 0, kind: "video", description: null, transcript }], brand, previous: null, images: [] });
    const tags = g.hashtags.map((h) => (h.startsWith("#") ? h : `#${h}`)).join(" ");
    return { caption: [g.caption.trim(), tags].filter(Boolean).join("\n\n").slice(0, 2200), why: "ok" };
  } catch (e) {
    console.error("[video-publish] caption", e instanceof Error ? e.message : "failed");
    return { caption: "", why: "failed" };
  }
}

/**
 * The Reels post of a finished video, rendered by the existing job (loudness, cover; never cuts: silence stays, length up to 15 min).
 * The same video + person + a post still in work = the same post (a double press makes no second one); the caption is updated.
 */
export async function startPublish(s: Session, input: { business: Business; assetId: string; caption: string; language?: Lang }): Promise<{ postId: string; reused: boolean }> {
  assertBiz(s, input.business);
  assertCan(s, "content.write", { business: input.business }, "Недостаточно прав для публикации видео.");
  const P = schema.posts;
  const [asset] = await db().select({ id: schema.assets.id, kind: schema.assets.kind }).from(schema.assets).where(eq(schema.assets.id, input.assetId));
  if (!asset || asset.kind !== "video") throw new HttpError(404, "Видео не найдено.");
  const caption = input.caption.trim().slice(0, 2200);
  const mine = await db().select().from(P).where(and(eq(P.business, input.business), eq(P.format, "reel"), eq(P.createdBy, s.userId), inArray(P.status, ["draft", "generating", "ready", "pending_approval", "failed"]))).orderBy(desc(P.createdAt)).limit(20);
  const same = mine.find((p) => p.sourceAssetIds.length === 1 && p.sourceAssetIds[0] === input.assetId);
  if (same) {
    if (same.caption !== caption) await db().update(P).set({ caption, hashtags: [], updatedAt: new Date() }).where(eq(P.id, same.id));
    return { postId: same.id, reused: true };
  }
  const brand = await getBrand(input.business);
  const post = await createPost({ format: "reel", business: input.business, brief: "Видео из экрана «Видео».", assetIds: [input.assetId], autoGenerate: false, userId: s.userId,
    language: input.language ?? ((brand.defaultLanguages[0] ?? "ru") as Lang) });
  await db().update(P).set({ caption, hashtags: [], videoOptions: { removeSilence: false, maxDurationSec: 900, captions: false, endCard: false }, status: "generating", updatedAt: new Date() }).where(eq(P.id, post.id));
  await enqueue(Q.renderPost, { postId: post.id });
  return { postId: post.id, reused: false };
}

export type PublishState = { postId: string; status: string; /** the render ended: the post can be decided */ ready: boolean; error: string | null; scheduledAt: string | null };

export async function publishState(s: Session, postId: string): Promise<PublishState> {
  const [p] = await db().select().from(schema.posts).where(eq(schema.posts.id, postId));
  if (!p) throw new HttpError(404, "Пост не найден.");
  assertBiz(s, p.business);
  const ready = p.outputAssetIds.length > 0 && ["ready", "pending_approval", "approved", "scheduled", "publishing", "published"].includes(p.status);
  return { postId, status: p.status, ready, error: p.status === "failed" ? p.error ?? "Не удалось подготовить ролик." : null, scheduledAt: p.scheduledAt ? p.scheduledAt.toISOString() : null };
}
