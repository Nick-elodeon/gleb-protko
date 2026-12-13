/**
 * The carousel cycle (rows 8–15, 17): request → post → composition (AI via the gateway, or a task for a human) → pictures → checks
 * → version → approval. Phases are written to `post_events` so the studio shows where it is; cancel stops before the next phase.
 */
import { and, eq, like, ne } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business, Lang, Post } from "@/lib/db/schema";
import { runAgent, REFUSAL_TEXT, type ManualReason } from "@/lib/ai";
import { assertAssetsOfBusiness, createPost, logEvent, isLocked } from "@/lib/posts";
import { ensurePostApproval } from "@/lib/approvals";
import { UserError } from "@/lib/crm/errors";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { withTx, type Actor } from "@/lib/mutate";
import { enqueue, Q } from "@/lib/queue";
import "./build";
import { randomUUID } from "node:crypto";
import { isRunCancelled } from "@/lib/ai/cancel";
import { assertRunAlive, carouselRun, currentRun, jobStillWanted, queuedSince, runSuperseded, QUEUED_EVENT } from "./run";
import { carouselComposer, carouselRevision } from "./composer";
import type { PostQuality } from "./checks";
import { normalizePlan, orderedPhotos, type BriefPlan } from "./brief-plan";

export type CreateCarouselInput = {
  business: Business; request: string; language?: Lang; preset?: string; assetIds?: string[]; ideaId?: string | null; origin?: string; userId: string | null; scheduledAt?: Date | null;
  /** Slide canvas and look asked in the studio (SA «Формат» / «Дизайн»): kept until the first version is built. */
  format?: "4:5" | "1:1" | "9:16"; design?: string;
  /** One id per request (home composer, library «Сделать ещё одну такую»): idempotency by the unique index posts (created_by, business, launch_key), 0041. */
  launchKey?: string | null;
  /** «Понял так» (owner 13.12): what the person's text decided (slides, photo per slide, language, tone, CTA); the brief stays verbatim. */
  plan?: BriefPlan | null;
  /** owner 13.12: a single «Пост» / «Сторис» is made in the same editor as ONE slide, the post keeps its own format (feed photo / story) */
  postFormat?: "carousel" | "post" | "story";
};

/** Log only: the idempotency itself is the unique index posts (created_by, business, launch_key), 0041. */
export const LAUNCH_EVENT = "launch.key";

export async function createCarouselPost(i: CreateCarouselInput): Promise<Post & { reused?: true }> {
  if (!i.request.trim() && !i.ideaId) throw new UserError("Опишите, что показать в карусели, или выберите идею.", 400);
  // every carousel path (studio, home composer, photo-to-post, blank, plan idea) — never photos of the other brand
  await assertAssetsOfBusiness(i.business, i.assetIds ?? []);
  const picked = i.assetIds ?? [];
  const plan = i.plan ? normalizePlan(i.plan, picked.map((assetId) => ({ assetId, description: null }))) : null;
  // the photos go to the builder in slide order (an assigned photo on its slide, the rest of the pick in the person's order)
  const assetIds = plan ? orderedPhotos(picked, plan) : picked;
  const language = plan?.language ?? i.language;
  const p = await createPost({ format: i.postFormat ?? "carousel", business: i.business, language, brief: i.request.trim(), assetIds, userId: i.userId, autoGenerate: false, scheduledAt: i.scheduledAt, launchKey: i.launchKey });
  // the same keyed request again (a race, «Назад», a second tab): that carousel, nothing new written or queued
  if (p.reused) return p;
  const [row] = await db().update(schema.posts).set({ preset: i.preset ?? "auto", origin: i.origin ?? "manual", ideaId: i.ideaId ?? null, ...(i.format || i.design || plan ? { carouselOptions: { ...(i.format ? { format: i.format } : {}), ...(i.design ? { design: i.design } : {}), ...(plan ? { plan } : {}) } } : {}) }).where(eq(schema.posts.id, p.id)).returning();
  if (i.launchKey) await logEvent(p.id, LAUNCH_EVENT, i.launchKey);
  return row!;
}

export const PHASES = ["brief", "compose", "images", "checks", "done"] as const;
export const phaseOf = (type: string) => (type.startsWith("carousel.") ? type.slice(9) : null);
const phase = (postId: string, name: (typeof PHASES)[number] | "manual" | "failed" | "cancelled", msg = "") => logEvent(postId, `carousel.${name}`, msg);

async function load(postId: string) {
  const [p] = await db().select().from(schema.posts).where(eq(schema.posts.id, postId));
  if (!p) throw new UserError("Пост не найден.", 404 as never);
  if (p.format !== "carousel" && !(p.preset && (p.format === "post" || p.format === "story"))) throw new UserError("Это не карусель.", 400);
  if (isLocked(p.status)) throw new UserError("Пост уже запланирован или опубликован — менять его нельзя.", 409);
  return p;
}

export type GenerateResult = { mode: "ai" | "manual"; taskId?: string; reason?: ManualReason; reasonText?: string; version: number; error?: string };

/** Compose (first time) or revise (with `instruction`, optionally one `slide`). Without a key the same call creates a task for a human. */
export async function generateCarousel(postId: string, actor: Actor, o: { instruction?: string; slide?: number; forceManual?: boolean; idempotencyKey?: string; token?: string } = {}): Promise<GenerateResult> {
  const first = await load(postId);
  const skip = o.token ? async () => ((await jobStillWanted(postId, o.token!)) ? null : { mode: "ai" as const, version: first.currentVersion, error: "cancelled" }) : undefined;
  return carouselRun(postId, () => runGeneration(postId, actor, o), skip);
}

async function runGeneration(postId: string, actor: Actor, o: { instruction?: string; slide?: number; forceManual?: boolean; idempotencyKey?: string }): Promise<GenerateResult> {
  const p = await load(postId);
  const revise = Boolean(o.instruction?.trim()) && p.currentVersion > 0;
  await db().update(schema.posts).set({ status: "generating", error: null, updatedAt: new Date() }).where(eq(schema.posts.id, postId));
  await phase(postId, "compose", revise ? "Правка по запросу" : "Композиция слайдов");
  try {
    const agentKey = revise ? "carousel_revision" : "carousel_composer";
    const baseInput = { postId, ...(revise ? { revisionInstructions: o.instruction!.trim(), ...(o.slide ? { slide: o.slide } : {}) } : {}) };
    let r = await runAgent(agentKey, { type: "post", id: postId }, baseInput, actor,
      { business: p.business, forceManual: o.forceManual, idempotencyKey: o.idempotencyKey });
    // The model answered but a check rejected it (invented number, wrong shape…): ONE automatic retry with the reasons,
    // the same way a person would say «исправь». The stale manual task of the failed attempt is closed if the retry works.
    if (r.mode === "manual" && r.reason === "ai_failed" && r.issues?.length && !o.forceManual) {
      const retry = await runAgent(agentKey, { type: "post", id: postId },
        { ...baseInput, repair: `Ответ отклонён проверкой: ${r.issues.slice(0, 5).join("; ")}. Исправь именно это, остальное оставь.`.slice(0, 1500) }, actor,
        { business: p.business });
      if (retry.mode === "ai") {
        if (r.aiStepTaskId) await (await import("@/lib/crm/tasks")).closeTasks([r.aiStepTaskId], actor).catch(() => undefined);
        r = retry;
      }
    }
    await assertRunAlive(postId, db());
    const [after] = await db().select({ v: schema.posts.currentVersion, status: schema.posts.status }).from(schema.posts).where(eq(schema.posts.id, postId));
    if (r.mode === "manual" && p.origin === "photo" && p.currentVersion === 0) {
      // «Пост из фото» without a model (no key, pause, budget): a draft from the template on the same photos instead of a task for a human.
      if (r.aiStepTaskId) await (await import("@/lib/crm/tasks")).closeTasks([r.aiStepTaskId], actor).catch(() => undefined);
      const { buildPhotoTemplate } = await import("../photo-post");
      const t = await buildPhotoTemplate(postId, actor.kind === "user" ? actor.id ?? null : null);
      await phase(postId, "manual", r.reasonText ?? (r.reason ? REFUSAL_TEXT[r.reason] : "Черновик из шаблона"));
      return { mode: "manual", reason: r.reason, reasonText: r.reasonText, version: t.version };
    }
    if (r.mode === "manual") {
      await db().update(schema.posts).set({ status: p.currentVersion > 0 ? "ready" : "draft", updatedAt: new Date() }).where(and(eq(schema.posts.id, postId), eq(schema.posts.status, "generating")));
      await phase(postId, "manual", r.reasonText ?? (r.reason ? REFUSAL_TEXT[r.reason] : "Задача для человека"));
      return { mode: "manual", taskId: r.aiStepTaskId, reason: r.reason, reasonText: r.reasonText, version: after?.v ?? 0 };
    }
    // a run shared from another (a restart left it «running») commits nothing: the post must not stay «generating» for ever
    if (r.reused && (after?.status === "generating")) {
      await db().update(schema.posts).set({ status: p.currentVersion > 0 ? "ready" : "failed", error: "Сборка прервалась (сервер перезапускался). Нажмите «Собрать заново».", updatedAt: new Date() }).where(and(eq(schema.posts.id, postId), eq(schema.posts.status, "generating")));
      await phase(postId, "failed", "Сборка прервалась");
      return { mode: "ai", version: p.currentVersion, error: "interrupted" };
    }
    await assertRunAlive(postId, db());
    await phase(postId, "done");
    if (revise) await (await import("../editor/signals")).recordRevision(postId, o.slide ?? null, o.instruction ?? "", actor.id ?? null);
    // Package C: a slide that lost its picture gets ONE more try (within the image allowance); text and layout stay.
    if ((await loadFeatureFlags())["content.editor"]) await (await import("../editor/regen")).autoRegenerate(postId, actor).catch(() => undefined);
    const [fin] = await db().select({ v: schema.posts.currentVersion }).from(schema.posts).where(eq(schema.posts.id, postId));
    // «Пост из фото»: the first composition asks for the one `post.publish` card by itself (a revision does not: the person is in the studio).
    if (p.origin === "photo" && !revise) await (await import("../photo-post")).finishPhotoPost(postId, actor).catch(() => undefined);
    return { mode: "ai", version: fin?.v ?? after?.v ?? 0 };
  } catch (e) {
    // «Остановить»: the cancel already set the status and wrote the event; nothing more is written (no «failed», no version)
    // a stopped or replaced run that then failed on a step ignoring the signal (it hung past the new run's wait) is still «stopped»:
    // it must not write «failed» over the new run's status
    if (isRunCancelled(e) || await runSuperseded(postId).catch(() => false)) {
      // a cancel that came between the start and the status write must not leave the post «generating» (unless a new job owns it)
      const run = currentRun();
      if (run && !(await queuedSince(postId, run.since, run.sinceId))) await db().update(schema.posts).set({ status: p.currentVersion > 0 ? "ready" : "draft", updatedAt: new Date() }).where(and(eq(schema.posts.id, postId), eq(schema.posts.status, "generating")));
      return { mode: "ai", version: p.currentVersion, error: "cancelled" };
    }
    const msg = e instanceof UserError ? e.message : "Не удалось собрать карусель: " + ((e as Error).message || "ошибка").slice(0, 200);
    await db().update(schema.posts).set({ status: p.currentVersion > 0 ? "ready" : "failed", error: msg, updatedAt: new Date() }).where(eq(schema.posts.id, postId));
    await phase(postId, "failed", msg);
    return { mode: "ai", version: p.currentVersion, error: msg };
  }
}

/** Queue form for the studio button (the page returns at once; progress comes from `post_events`). */
export async function queueGenerate(postId: string, o: { instruction?: string; slide?: number; actorId: string | null; forceManual?: boolean }) {
  const p = await load(postId);
  // a run still in flight is stopped first (its paid calls end, it commits nothing): «Создать заново» never leaves two paid runs
  if (p.status === "generating") await phase(postId, "cancelled", "Заменено новым запуском");
  const token = randomUUID();
  await logEvent(postId, QUEUED_EVENT, token);
  await db().update(schema.posts).set({ status: "generating", error: null, updatedAt: new Date() }).where(eq(schema.posts.id, postId));
  try { await enqueue(Q.generateCarousel, { postId, ...o, token }); }
  catch (e) {
    // the queue refused: the post must not look «generating» for ever (no job will finish it); back to what it was, so a retry can start it
    await db().update(schema.posts).set({ status: p.status === "generating" ? (p.currentVersion > 0 ? "ready" : "draft") : p.status, updatedAt: new Date() })
      .where(and(eq(schema.posts.id, postId), eq(schema.posts.status, "generating")));
    throw e;
  }
}

/**
 * Start the build of a keyed request (first call, or a twin found again by its launch key), queued at most once.
 * When the first call died after the insert (research or the queue failed), the post is a draft with no version and no build step
 * (a `carousel.queued` of a refused enqueue does not count: nothing ran). The build is claimed by a conditional draft→generating
 * update, so parallel retries queue it once. A post whose build is running, done, stopped or failed is left as it is (false).
 */
export async function resumeLaunchedPost(post: Post, o: { actorId: string | null; forceManual?: boolean }): Promise<boolean> {
  if (post.status !== "draft" || post.currentVersion > 0) return false;
  const [step] = await db().select({ id: schema.postEvents.id }).from(schema.postEvents)
    .where(and(eq(schema.postEvents.postId, post.id), like(schema.postEvents.type, "carousel.%"), ne(schema.postEvents.type, QUEUED_EVENT))).limit(1);
  if (step) return false;
  // The claim and its `carousel.queued` token commit together (one transaction, the row lock of the claim): a «Остановить» either
  // comes first (the claim finds no draft) or waits and writes `carousel.cancelled` after the token, so the job never builds a stopped post.
  const token = randomUUID();
  const claimed = await withTx(async (tx) => {
    const [row] = await tx.update(schema.posts).set({ status: "generating", error: null, updatedAt: new Date() })
      .where(and(eq(schema.posts.id, post.id), eq(schema.posts.status, "draft"), eq(schema.posts.currentVersion, 0))).returning({ id: schema.posts.id });
    if (!row) return false;
    await tx.insert(schema.postEvents).values({ postId: post.id, type: QUEUED_EVENT, message: token, actor: "system" });
    return true;
  });
  if (!claimed) return false;
  try { await enqueue(Q.generateCarousel, { postId: post.id, ...o, token }); }
  catch (e) {
    await db().update(schema.posts).set({ status: "draft", updatedAt: new Date() }).where(and(eq(schema.posts.id, post.id), eq(schema.posts.status, "generating")));
    throw e;
  }
  return true;
}

/**
 * «Остановить» (SA: cancel the job). Under the post's row lock: the status goes back and `carousel.cancelled` is written in one transaction,
 * so a run committing a version at the same moment either finished first or sees the cancel and commits nothing (build.ts). The running
 * job's watcher aborts its paid calls within a second (run.ts); a queued job that has not started yet does nothing.
 */
export async function cancelCarousel(postId: string, actor: Actor) {
  await load(postId);
  await withTx(async (tx) => {
    const [p] = await tx.select({ status: schema.posts.status, v: schema.posts.currentVersion }).from(schema.posts).where(eq(schema.posts.id, postId)).for("update");
    if (p?.status !== "generating") return;
    await tx.update(schema.posts).set({ status: p.v > 0 ? "ready" : "draft", error: null, updatedAt: new Date() }).where(eq(schema.posts.id, postId));
    await tx.insert(schema.postEvents).values({ postId, type: "carousel.cancelled", message: actor.kind === "user" ? "Остановлено человеком" : "Остановлено", actor: "system" });
  });
}

/** «На согласование»: refuses while a blocking check is open; otherwise one pending approval in «Решения». */
export async function submitCarousel(postId: string, actor: Actor): Promise<{ approvalId: string | null }> {
  const p = await load(postId);
  if (!p.currentVersion || !p.outputAssetIds.length) throw new UserError("Сначала соберите слайды.", 409);
  const q = p.quality as unknown as PostQuality | null;
  if (!q || !q.pass) throw new UserError(`Есть проверки со стопом: ${(q?.blocks ?? []).slice(0, 3).map((b) => b.label).join(", ") || "проверка не выполнена"}. Исправьте и повторите.`, 422);
  await db().update(schema.posts).set({ status: "pending_approval", updatedAt: new Date() }).where(eq(schema.posts.id, postId));
  const id = await ensurePostApproval(postId);
  await logEvent(postId, "submitted", "Отправлен на одобрение", actor.kind === "user" ? actor.id ?? "user" : "system");
  return { approvalId: id };
}

export { carouselComposer, carouselRevision };
