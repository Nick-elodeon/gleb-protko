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
import { createCarouselPost, queueGenerate, submitCarousel } from "./carousel/pipeline";
import { buildVersion } from "./carousel/build";
import { getKit } from "./carousel/brand";
import { PHOTO_ORIGIN, photoFill } from "./carousel/photo-fill";
import { instagramPath, type InstagramPath } from "./publish/connections";
import { handleOf } from "./publish/deliveries";
import { PHOTO_TEXT as T } from "./photo-texts";
import { t } from "@/i18n";

export const PHOTO_MAX = T.max;
const DEFAULT_BRIEF_START = "Пост из ";
const isDefaultBrief = (b: string) => b.startsWith(DEFAULT_BRIEF_START) && b.includes("без цен, скидок и обещаний результата");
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

/**
 * Will the post go out by itself after «Да» (an account of THIS business is connected) or is it a package to publish by hand?
 * Same rule as `resolveTargets` (the card), so the label never promises more than the queue does. `handle` is «@name» when known.
 */
export async function instagramState(business: Business): Promise<{ connected: boolean; handle: string | null; label: string; tip: string | null }> {
  const path = await instagramPath(business).catch((): InstagramPath => ({ kind: "manual" }));
  const connected = path.kind !== "manual";
  const handle = path.kind === "connection" ? handleOf(path.connection.username) : path.kind === "legacy" ? handleOf(path.username) : null;
  return { connected, handle, label: connected ? (handle ? T.igOnAs(handle) : T.igOn) : T.igOff, tip: connected ? null : T.igOffTip };
}

export type PhotoPostResult = { postId: string; mode: "ai" | "template"; used: number; skipped: number; instagram: boolean; message: string };

/** Where the photos came from: the phone upload ([+]) or a batch from the bot (`proposePostFromPool`, the proposal is already written). */
export type PhotoSource = { kind: "upload" } | { kind: "pool"; collectionId: string; proposalId: string | null };

export async function createPostFromPhotos(i: { business: Business; assetIds: string[]; note?: string; language?: Lang; userId: string | null; actor: Actor; session: { businesses: readonly Business[] }; source?: PhotoSource }): Promise<PhotoPostResult> {
  const { assetIds, skipped } = await usablePhotos(i.session, i.business, i.assetIds);
  if (!assetIds.length) throw new UserError(T.none, 422);
  const kit = await getKit(i.business);
  const note = i.note?.trim();
  const request = (note || t("content.photoPost.fotoDlyaTemaPo", { defaultbriefstart: DEFAULT_BRIEF_START, length: assetIds.length, name: kit.name })).slice(0, 1000);
  const post = await createCarouselPost({ business: i.business, request, language: i.language, assetIds, origin: PHOTO_ORIGIN, userId: i.userId });
  await recordProposal(post.id, i.business, assetIds, i.source ?? { kind: "upload" });
  const instagram = (await instagramState(i.business)).connected;
  if (await aiReady().catch(() => false)) {
    await queueGenerate(post.id, { actorId: i.actor.id ?? null });
    return { postId: post.id, mode: "ai", used: assetIds.length, skipped, instagram, message: T.building };
  }
  await buildPhotoTemplate(post.id, i.actor.id ?? null);
  return { postId: post.id, mode: "template", used: assetIds.length, skipped, instagram, message: T.noKey };
}

/**
 * Both ways ([+] from the phone and the bot batch) leave ONE `ai_proposals` row for the post, so the card, the journal and the
 * learning loop see them alike. A bot batch has its row already (written before the post): it is pointed at the post. A phone
 * upload is the owner's own request: `visible`, never a shadow. With `ai.loop` off nothing is written and the card works as before.
 */
async function recordProposal(postId: string, business: Business, assetIds: string[], source: PhotoSource): Promise<void> {
  try {
    if (source.kind === "pool") {
      if (!source.proposalId) return;
      const [cur] = await db().select({ payload: schema.aiProposals.payload }).from(schema.aiProposals).where(eq(schema.aiProposals.id, source.proposalId));
      await db().update(schema.aiProposals).set({ subjectType: "post", subjectId: postId, payload: { ...(cur?.payload ?? {}), postId }, updatedAt: new Date() }).where(eq(schema.aiProposals.id, source.proposalId));
      await db().update(schema.materialCollections).set({ postId, proposalId: source.proposalId }).where(eq(schema.materialCollections.id, source.collectionId));
      return;
    }
    const { proposeAction, lessonsFor } = await import("@/lib/ai/loop");
    const { loadSkills } = await import("@/lib/ai/skills");
    let skillVersions: Record<string, string> = {};
    try { skillVersions = loadSkills("carousel_composer", business).versions; } catch { /* optional */ }
    await proposeAction({
      agentKey: "carousel_composer", fn: "post.publish", business, subject: { type: "post", id: postId }, source: "ai", visible: true,
      facts: { photos: assetIds.length, format: "carousel", origin: "upload" }, payload: { kind: "post_from_photos", postId, assetIds, format: "carousel", origin: "upload" },
      why: t("content.photoPost.vyZagruziliFotoS", { length: assetIds.length }), skillVersions,
      rulesApplied: (await lessonsFor("carousel_composer", business, "post.publish").catch(() => [])).map((r) => r.id), risk: "low", reversible: false, dedupeKey: `upload:${postId}`,
    });
  } catch (e) {
    console.error("[photo-post] proposal", (e as Error).message); // the post is more important than its record
  }
}

/** The proposal of a post (bot batch or upload) that has no card yet. */
async function openProposalOf(postId: string) {
  const [p] = await db().select().from(schema.aiProposals)
    .where(and(eq(schema.aiProposals.subjectType, "post"), eq(schema.aiProposals.subjectId, postId), eq(schema.aiProposals.fn, "post.publish"))).limit(1);
  return p ?? null;
}

/** Draft from the template: the house layout on the person's photos, placeholder headings, empty caption. No model, no cost, no card. */
export async function buildPhotoTemplate(postId: string, actorId: string | null): Promise<{ version: number }> {
  const [p] = await db().select().from(schema.posts).where(eq(schema.posts.id, postId));
  if (!p) throw new UserError(t("content.photoPost.postNeNayden"), 400);
  const n = Math.max(1, Math.min(PHOTO_MAX, ((p.sourceAssetIds ?? []) as string[]).length));
  const lang = p.language;
  const word = lang === "lv" ? "Virsraksts" : lang === "en" ? "Headline" : t("content.common.zagolovok");
  // Бриф человека (не стандартная фраза) — заголовок первого слайда и подпись: без ИИ он не должен пропадать.
  const brief = p.brief && !isDefaultBrief(p.brief) ? p.brief.trim() : "";
  const { headlineFromBrief } = await import("./editor/blank");
  const title = headlineFromBrief(brief);
  const composition = carouselComposition.parse({
    version: 1, language: lang, humanReviewRequired: true, artDirection: t("content.photoPost.vashiFotoSpokoynyyKrupnyy"),
    slides: Array.from({ length: n }, (_, i) => ({
      number: i + 1, role: i === 0 ? "hook" : i === n - 1 && n > 1 ? "cta" : "benefit", copy: { headline: i === 0 ? (title || word) : `${word} ${i + 1}`, body: "" },
      visual: { strategy: "typographic", prompt: t("content.photoPost.fonBrendaBezKartinki") }, claimsToReview: [],
    })),
  });
  const fill = await photoFill(postId, composition);
  const r = await buildVersion({ postId, composition: fill?.composition ?? composition, caption: brief.slice(0, 2200), source: "manual", instruction: t("content.photoPost.chernovikIzShablonaNa"), actorId, ...(fill ? { forced: fill.forced } : {}) });
  await db().update(schema.posts).set({ status: "draft", updatedAt: new Date() }).where(and(eq(schema.posts.id, postId), eq(schema.posts.status, "ready")));
  return { version: r.version };
}

/** After the composer succeeded on a photo post: ask the ONE approval when the checks pass; otherwise the draft waits for a person. */
export async function finishPhotoPost(postId: string, actor: Actor): Promise<{ asked: boolean; approvalId: string | null }> {
  const [p] = await db().select({ origin: schema.posts.origin, status: schema.posts.status, v: schema.posts.currentVersion }).from(schema.posts).where(eq(schema.posts.id, postId));
  if (!p || p.origin !== PHOTO_ORIGIN || !p.v || p.status !== "ready") return { asked: false, approvalId: null };
  try {
    const prop = await openProposalOf(postId);
    // A proposal that is not waiting for a person (cancelled by a rule, shadow, already decided) never makes a card.
    if (prop && prop.status !== "pending") return { asked: false, approvalId: null };
    const r = await submitCarousel(postId, actor);
    if (r.approvalId) {
      if (prop) await (await import("@/lib/ai/loop")).linkApproval(prop.id, r.approvalId).catch(() => undefined);
      await notifyCard(r.approvalId);
    }
    return { asked: Boolean(r.approvalId), approvalId: r.approvalId };
  } catch {
    return { asked: false, approvalId: null }; // blocking checks: the draft stays «ready», the studio says what to fix
  }
}

/** The card reaches the owner in Telegram too (the bot batch has nobody at the screen). Once per card: same key as the approval's own. */
async function notifyCard(approvalId: string): Promise<void> {
  try {
    const [a] = await db().select().from(schema.approvals).where(eq(schema.approvals.id, approvalId));
    if (!a || a.status !== "pending") return;
    const owners = await db().select({ id: schema.users.id, businesses: schema.users.businesses }).from(schema.users).where(and(eq(schema.users.active, true), eq(schema.users.role, "owner")));
    const to = owners.filter((u) => !a.business || (u.businesses as string[] | null)?.includes(a.business) || !(u.businesses as string[] | null)?.length).map((u) => u.id);
    if (!to.length) return;
    const { notify, deliverMany } = await import("@/lib/notify");
    const { withTx } = await import("@/lib/mutate");
    const ids = await withTx((tx) => notify(tx, {
      to, kind: "approval_requested", entity: { type: "approval", id: approvalId }, title: t("content.photoPost.nuzhnoReshenie", { title: a.title }), body: a.summary,
      actorId: null, actions: [{ key: "open", label: t("content.common.otkryt") }], dedupeKey: `approval:${approvalId}:requested`,
    }));
    await deliverMany(ids);
  } catch (e) {
    console.error("[photo-post] notify", (e as Error).message);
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

// ------------------------------------------------------------------ studio: `?proposal=<id>`

export type StudioProposal = { id: string; business: Business; assetIds: string[]; postId: string | null; note: string; origin: "bot" | "upload"; status: string };

/** The proposal behind `/content/studio?proposal=<id>`: its photos, business and draft. Null when it is not found or not the person's. */
export async function studioProposal(id: string, s: { businesses: readonly Business[] }): Promise<StudioProposal | null> {
  if (!/^[0-9a-f-]{36}$/iu.test(id)) return null;
  const [p] = await db().select().from(schema.aiProposals).where(and(eq(schema.aiProposals.id, id), eq(schema.aiProposals.fn, "post.publish")));
  if (!p || !p.business || !s.businesses.includes(p.business)) return null;
  const pay = p.payload as { assetIds?: string[]; postId?: string; collectionId?: string; origin?: string };
  let postId = p.subjectType === "post" ? p.subjectId : pay.postId ?? null;
  if (!postId && pay.collectionId) {
    const [c] = await db().select({ postId: schema.materialCollections.postId }).from(schema.materialCollections).where(eq(schema.materialCollections.id, pay.collectionId));
    postId = c?.postId ?? null;
  }
  const [post] = postId ? await db().select({ ids: schema.posts.sourceAssetIds, brief: schema.posts.brief }).from(schema.posts).where(eq(schema.posts.id, postId)) : [];
  const assetIds = (post?.ids as string[] | undefined)?.length ? (post!.ids as string[]) : Array.isArray(pay.assetIds) ? pay.assetIds : [];
  if (!assetIds.length) return null;
  const note = pay.collectionId
    ? (await db().select({ n: schema.materialCollections.note }).from(schema.materialCollections).where(eq(schema.materialCollections.id, pay.collectionId)))[0]?.n ?? ""
    : "";
  return { id: p.id, business: p.business, assetIds, postId, note, origin: pay.origin === "upload" ? "upload" : "bot", status: p.status };
}

/**
 * «Другой формат»: the owner built another post from the same photos in the studio. The card of the carousel draft is withdrawn
 * (it would offer the same photos twice) and the proposal is marked as replaced. Nothing was published: only a pending card is closed.
 */
export async function switchPhotoProposal(proposalId: string, s: { businesses: readonly Business[]; userId: string }): Promise<{ closed: boolean }> {
  const p = await studioProposal(proposalId, s);
  if (!p || !p.postId) return { closed: false };
  const [ap] = await db().select({ id: schema.approvals.id }).from(schema.approvals)
    .where(and(eq(schema.approvals.kind, "post.publish"), eq(schema.approvals.entityType, "post"), eq(schema.approvals.entityId, p.postId), eq(schema.approvals.status, "pending"))).limit(1);
  if (!ap) return { closed: false };
  const { cancelApproval } = await import("@/lib/approvals/service");
  const { withTx, userActor } = await import("@/lib/mutate");
  await withTx((tx) => cancelApproval(tx, ap.id, userActor(s.userId), t("content.photoPost.vybranDrugoyFormatIz")));
  await db().update(schema.posts).set({ status: "draft", updatedAt: new Date() }).where(and(eq(schema.posts.id, p.postId), eq(schema.posts.status, "pending_approval")));
  await db().update(schema.aiProposals).set({ status: "superseded", updatedAt: new Date() }).where(and(eq(schema.aiProposals.id, proposalId), eq(schema.aiProposals.status, "pending")));
  return { closed: true };
}
