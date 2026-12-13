/**
 * «Реализовать» идею плана (owner 12.12): ONE call makes the material of the idea with the existing builders — never a second montage or
 * a second carousel writer:
 *   - Reels: the picked videos go to the «Новый ролик» server build (`startFromMaterials`, the same one /content/video runs), the idea's
 *     text is the montage request; a Reels post of the idea is made at once (the plan card shows «в работе»), the montage project the
 *     build makes is linked to that post (its export lands in the post);
 *   - carousel: `createCarouselPost` + `queueGenerate` (pg-boss: the tab may be closed), the picked photos are the backgrounds;
 *   - post / story: `createPost` with the post writer job.
 * The idea and the post are linked both ways; what was started is kept in `details.realise`, so the plan card, the realise screen and a
 * reload all read the same state (`realiseState`). Nothing is published here: the draft waits for the owner's own decision.
 */
import { and, desc, eq, inArray, isNull, like, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import type { Session } from "@/lib/auth";
import { UserError } from "@/lib/crm/errors";
import { t } from "@/i18n";
import { createPost, getBrand, isLocked, logEvent, planCaptionOf } from "@/lib/posts";
import { assertContent } from "./access";
import { getIdea, linkIdeaToPost, updateIdea } from "./ideas";
import { ideaMachineLines, richIdeaBrief, type Fmt } from "./pure";
import { ideaLanguageOf } from "./plan-language";
import { QUICK_CAROUSEL_SOURCE } from "@/lib/content/carousel/quick-start";
import { REALISE_LOST, humanRequestText, mayStart, withMachineLines, pickProblem, realiseRecordOf, realiseStateOf, type JobView, type RealiseFormat, type RealiseLang, type RealiseRecord, type RealiseState } from "./realise-pure";

type Idea = typeof schema.contentIdeas.$inferSelect;
export type RealiseInput = {
  format: RealiseFormat; request: string; language?: RealiseLang;
  /** photos (asset ids) for a carousel / post / story */
  assetIds?: string[];
  /** Reels: pool video materials (material ids), the main one (with speech) among them; the others are b-roll */
  materialIds?: string[]; mainId?: string | null; speechLanguage?: RealiseLang;
  /** «Язык видео» left at the default (the person never tapped it): the language heard in the clips wins (live 13.12) */
  speechLanguageAuto?: boolean;
  /** owner 13.12: the person's taps on the clips (material id → talks / only the picture); the rest are decided by listening */
  roles?: Record<string, "speaking" | "broll">;
  /** carousel: «Понял так» — what the person's text decided (brief-plan.ts) */
  plan?: import("@/lib/content/carousel/brief-plan").BriefPlan | null;
};

const futureOrNull = (d: Date | null) => (d && d.getTime() > Date.now() ? d : null);

/** The idea's text as the request the PERSON sees, in the chosen language (`richIdeaBrief`: angle, hook, scenario / slides, caption, CTA — no machine instructions). */
export async function ideaRequest(idea: Idea, language?: RealiseLang): Promise<string> {
  const own = ideaLanguageOf(idea.details, idea.title) ?? "lv";
  const lang = language ?? own;
  const brandCta = idea.business ? (((await getBrand(idea.business).catch(() => null))?.ctas ?? {}) as Record<string, string>)[lang] ?? "" : "";
  return richIdeaBrief({ title: idea.title, hook: idea.hook, cta: idea.cta, format: idea.format as Fmt, details: idea.details }, { language: lang === own ? undefined : lang, cta: brandCta, human: true });
}

async function writeRecord(ideaId: string, rec: RealiseRecord | null): Promise<void> {
  await db().update(schema.contentIdeas).set({ details: sql`coalesce(${schema.contentIdeas.details}, '{}'::jsonb) || ${JSON.stringify({ realise: rec })}::jsonb`, updatedAt: new Date() }).where(eq(schema.contentIdeas.id, ideaId));
}
async function patchRecord(ideaId: string, patch: Partial<RealiseRecord>): Promise<void> {
  const [row] = await db().select({ details: schema.contentIdeas.details }).from(schema.contentIdeas).where(eq(schema.contentIdeas.id, ideaId));
  const cur = realiseRecordOf(row?.details);
  if (cur) await writeRecord(ideaId, { ...cur, ...patch });
}

type FmModule = typeof import("@/lib/video-editor/from-materials");
const fm = (): Promise<FmModule> => import("@/lib/video-editor/from-materials");

/** The Reels build as the server knows it now (null = unknown: finished long ago, or lost in a restart). */
async function jobOf(rec: RealiseRecord): Promise<JobView> {
  if (!rec.jobId) return null;
  const st = (await fm()).fromMaterialsState(rec.jobId, rec.by);
  if (!st) return null;
  if (st.status === "running") return { status: "running", stage: st.stage, note: st.note, progress: st.progress, elapsedSec: st.elapsedSec };
  if (st.status === "error") return { status: "error", message: st.message };
  return { status: "done", elapsedSec: st.elapsedSec };
}

/**
 * A finished build: its project goes to the idea's Reels post (the export made in the editor then lands in the post), the record keeps the
 * project. A failed or lost build: the reason is kept in the record (the state no longer depends on the server's memory). Idempotent.
 */
async function settleReel(idea: Pick<Idea, "id" | "business">, rec: RealiseRecord): Promise<RealiseRecord> {
  if (rec.kind !== "reel" || rec.projectId || rec.error || !rec.jobId) return rec;
  const st = (await fm()).fromMaterialsState(rec.jobId, rec.by);
  if (st?.status === "running") return rec;
  if (st?.status === "done") {
    const projectId = st.result.projectId;
    const P = schema.videoProjects;
    const [p] = await db().select({ id: P.id, business: P.business, postId: P.postId, title: P.title }).from(P).where(eq(P.id, projectId));
    // a project of another business never goes to this idea's post (the build refuses a mix; this is the second lock)
    if (p && p.business === idea.business && (!p.postId || p.postId === rec.postId)) {
      if (!p.postId) {
        await db().update(P).set({ postId: rec.postId, updatedAt: new Date() }).where(and(eq(P.id, projectId), isNull(P.postId)));
        await logEvent(rec.postId, "video_linked", t("content.realise.event.linked", { title: p.title.slice(0, 120) }), rec.by);
      }
      const next = { ...rec, projectId, jobId: null, speech: st.result.speech ?? null };
      await writeRecord(idea.id, next);
      // the Reels draft gets its caption from what is said in the video (the editor's «new Reels post» rule), when the plan gave none;
      // in the background, once: the state never waits for the writer, a failure leaves the caption for the person
      captionOnce(rec.postId, projectId);
      return next;
    }
    const next = { ...rec, jobId: null, error: t("content.realise.err.projectLost") };
    await writeRecord(idea.id, next);
    return next;
  }
  const message = st?.status === "error" ? st.message : REALISE_LOST;
  const next = { ...rec, jobId: null, error: message };
  await writeRecord(idea.id, next);
  return next;
}

const captioned = new Set<string>();
function captionOnce(postId: string, projectId: string): void {
  if (captioned.has(postId)) return;
  captioned.add(postId);
  void (async () => {
    const [p] = await db().select({ v: schema.videoProjects.currentVersion }).from(schema.videoProjects).where(eq(schema.videoProjects.id, projectId));
    const [post] = await db().select({ caption: schema.posts.caption }).from(schema.posts).where(eq(schema.posts.id, postId));
    if (!p || !post || post.caption.trim()) return;
    const { captionFromTranscript } = await import("@/lib/video-editor/service");
    await captionFromTranscript(postId, projectId, p.v);
  })().catch((e: unknown) => { console.error("[realise] caption", (e as Error)?.message ?? e); });
}

/** The ONE state of an idea's realisation (plan card, realise screen, post page). Settles a finished / lost Reels build on the way. */
export async function realiseState(idea: Idea): Promise<RealiseState> {
  let rec = realiseRecordOf(idea.details);
  if (rec?.kind === "reel") rec = await settleReel(idea, rec);
  const postId = rec?.postId ?? idea.postId ?? null;
  const [post] = postId ? await db().select({ id: schema.posts.id, status: schema.posts.status, error: schema.posts.error, updatedAt: schema.posts.updatedAt, format: schema.posts.format }).from(schema.posts).where(eq(schema.posts.id, postId)) : [];
  let phase: string | null = null;
  if (post?.status === "generating" && (post.format === "carousel" || post.format === "post" || post.format === "story")) {
    const [ev] = await db().select({ type: schema.postEvents.type }).from(schema.postEvents).where(and(eq(schema.postEvents.postId, post.id), like(schema.postEvents.type, "carousel.%"))).orderBy(desc(schema.postEvents.createdAt)).limit(1);
    phase = ev?.type.startsWith("carousel.") ? ev.type.slice(9) : null;
  }
  const job = rec?.kind === "reel" && !rec.projectId && !rec.error ? await jobOf(rec) : undefined;
  const st = realiseStateOf({ ideaId: idea.id, ideaFormat: idea.format as RealiseFormat, postId: idea.postId, rec, post: post ?? null, job, phase });
  return st.message === REALISE_LOST ? { ...st, message: t("content.realise.err.lost") } : st;
}

/** Running Reels builds are settled by a small watcher in this process (the person may close the tab); a read settles them too. */
const g = globalThis as unknown as { __gpRealiseWatch?: Map<string, ReturnType<typeof setInterval>> };
const watches = () => (g.__gpRealiseWatch ??= new Map());
export function watchReel(ideaId: string, everyMs = 5000): void {
  if (watches().has(ideaId)) return;
  const started = Date.now();
  const h = setInterval(() => {
    void (async () => {
      const [idea] = await db().select().from(schema.contentIdeas).where(eq(schema.contentIdeas.id, ideaId));
      const rec = realiseRecordOf(idea?.details);
      const next = idea && rec ? await settleReel(idea, rec) : null;
      if (!next || next.projectId || next.error || !next.jobId || Date.now() - started > 4 * 3600_000) { clearInterval(h); watches().delete(ideaId); }
    })().catch((e: unknown) => { console.error("[realise] watch", (e as Error)?.message ?? e); });
  }, everyMs);
  h.unref?.();
  watches().set(ideaId, h);
}

/** Pool materials of the idea's business (or «Общее»): a video of the other brand never goes into this brand's reel. */
async function assertMaterialsOf(business: Business, materialIds: readonly string[]): Promise<void> {
  if (!materialIds.length) return;
  const M = schema.materialItems;
  const rows = await db().select({ id: M.id, business: M.business, kind: M.kind }).from(M).where(and(inArray(M.id, [...materialIds]), isNull(M.deletedAt)));
  if (rows.length !== new Set(materialIds).size) throw new UserError(t("content.realise.err.videoGone"), 400);
  if (rows.some((r) => r.business && r.business !== business)) throw new UserError(t("content.realise.err.otherBrand"), 400);
  if (rows.some((r) => r.kind !== "video")) throw new UserError(t("content.realise.err.notVideo"), 400);
}

/** The photos picked for a carousel / post: images only (a video goes to a Reels). */
async function photosOnly(assetIds: readonly string[]): Promise<string[]> {
  if (!assetIds.length) return [];
  const rows = await db().select({ id: schema.assets.id, kind: schema.assets.kind }).from(schema.assets).where(inArray(schema.assets.id, [...assetIds]));
  return assetIds.filter((id) => rows.some((r) => r.id === id && r.kind === "image"));
}

/**
 * «Сделать». Idempotent: while it runs, or once the draft is made, the same state comes back (a double click, a second tab, a reload
 * never make a second post). Again only after a failure.
 */
export async function realiseIdea(s: Session, id: string, input: RealiseInput): Promise<RealiseState> {
  let idea = await getIdea(s, id);
  if (!idea.business) throw new UserError(t("content.realise.err.noBusiness"), 409);
  const business = idea.business;
  assertContent(s, "content.write", business);
  if (idea.source === "threads") throw new UserError(t("content.realise.err.threads"), 409);
  if (idea.status === "dropped") throw new UserError(t("content.realise.err.dropped"), 409);
  const now = await realiseState(idea);
  if (!mayStart(now)) return now;
  const language: RealiseLang = input.language ?? ideaLanguageOf(idea.details, idea.title) ?? "lv";
  const humanText = humanRequestText(input.request).slice(0, 4000);
  // the language rules and «не выдумывай…» go to the builders from here, never through the person's text box
  const machine = ideaMachineLines({ title: idea.title, details: idea.details }, { language });
  // round 2: the screen shows the idea in plain words; the idea's full brief (scenario, slides, caption draft, CTA) goes to the builders
  // from here as context under the person's text — never through the text box
  const context = idea.source === QUICK_CAROUSEL_SOURCE ? "" : humanRequestText(await ideaRequest(idea, language)).trim();
  const withContext = context && !humanText.includes(context.slice(0, 60)) ? `${humanText}\n\n${t("content.realise.contextLabel")}\n${context}` : humanText;
  const request = withMachineLines(withContext.slice(0, 4000), machine, 4000);
  const photos = await photosOnly(input.assetIds ?? []);
  const materialIds = [...new Set(input.materialIds ?? [])];
  const problem = pickProblem(input.format, { photos: photos.length, videos: materialIds.length });
  if (problem) throw new UserError((problem === "need_video" ? t("content.realise.err.needVideo") : t("content.realise.err.needPhoto")), 400);
  if (humanText.length < 3) throw new UserError(t("content.realise.err.needText"), 400);

  // a double click / a second tab: one claim per idea (10 min), the loser gets the state of the winner
  const claim = new Date();
  const stale = new Date(claim.getTime() - 10 * 60_000).toISOString();
  const won = await db().update(schema.contentIdeas).set({ details: sql`coalesce(${schema.contentIdeas.details}, '{}'::jsonb) || ${JSON.stringify({ realiseClaim: claim.toISOString() })}::jsonb` })
    .where(and(eq(schema.contentIdeas.id, id), sql`(${schema.contentIdeas.details}->>'realiseClaim' is null or (${schema.contentIdeas.details}->>'realiseClaim')::timestamptz < ${stale}::timestamptz)`))
    .returning({ id: schema.contentIdeas.id });
  if (!won.length) throw new UserError(t("content.realise.err.busy"), 409);
  try {
    // the format the person chose is the idea's format from now on (the plan card says what is being made)
    if (input.format !== idea.format) idea = await updateIdea(s, id, { format: input.format });
    const scheduledAt = futureOrNull(idea.plannedAt);
    const prev = realiseRecordOf(idea.details);
    const by = s.userId;
    const at = new Date().toISOString();

    if (input.format === "reel") {
      const { assertVideoEnabled } = await import("@/lib/video-editor/service");
      await assertVideoEnabled();
      await assertMaterialsOf(business, materialIds);
      const mod = await fm();
      if (materialIds.length > mod.FROM_MATERIALS.maxClips) throw new UserError(t("content.realise.err.tooMany", { n: mod.FROM_MATERIALS.maxClips }), 400);
      const mainId = input.mainId && materialIds.includes(input.mainId) ? input.mainId : materialIds[0]!;
      const { aiReadyFor } = await import("@/lib/ai");
      const { CLAUDE_MONTAGE_AGENT } = await import("@/lib/video-editor/claude-montage");
      const off = await aiReadyFor(CLAUDE_MONTAGE_AGENT, "main");
      if (off) throw new UserError(off, 409);
      await mod.preflightMainOriginal(s, { materialIds, mainId, keepWhole: false });
      // the SAME build as «Новый ролик» (/content/video): main first, the idea's text as the request; the montage reads the request itself
      // (whether to cut, only captions, graphics). Consent as the start screen sends it (owner decision 3cc234a).
      const jobId = mod.startFromMaterials(s, {
        business, materialIds: mod.mainFirst(materialIds, mainId), mainId, language, ...(input.speechLanguage ? { speechLanguage: input.speechLanguage } : {}),
        ...(input.speechLanguageAuto || !input.speechLanguage ? { speechLanguageAuto: true } : {}),
        request: request.slice(0, 2000), aiConsent: true, speechConsent: true,
        ...(input.roles ? { roles: Object.fromEntries(Object.entries(input.roles).filter(([k]) => materialIds.includes(k))) } : {}),
      });
      // the idea's Reels post: the one it already has (a retry), else a new empty draft with the plan caption (nothing is generated or rendered)
      const [old] = prev?.postId ? await db().select().from(schema.posts).where(eq(schema.posts.id, prev.postId)) : idea.postId ? await db().select().from(schema.posts).where(eq(schema.posts.id, idea.postId)) : [];
      let postId = old && old.format === "reel" && !isLocked(old.status) && old.business === business ? old.id : null;
      if (!postId) {
        if (old) await db().update(schema.posts).set({ ideaId: null }).where(eq(schema.posts.id, old.id));
        await db().update(schema.contentIdeas).set({ postId: null }).where(eq(schema.contentIdeas.id, id));
        const post = await createPost({ format: "reel", business, brief: request, language, userId: by, autoGenerate: false, scheduledAt, ideaId: id, origin: "plan", pillar: idea.pillar as never });
        postId = post.id;
        const caption = await planCaptionOf(id, language).catch(() => null);
        if (caption) await db().update(schema.posts).set({ caption }).where(and(eq(schema.posts.id, postId), eq(schema.posts.caption, "")));
      } else {
        await db().update(schema.posts).set({ brief: request, language, updatedAt: new Date() }).where(eq(schema.posts.id, postId));
      }
      await linkIdeaToPost(id, postId, by);
      await logEvent(postId, "from_idea", t("content.realise.event.reel", { title: idea.title.slice(0, 120), n: materialIds.length }), by);
      await writeRecord(id, { kind: "reel", at, by, postId, language, jobId, projectId: null, error: null, speech: null });
      watchReel(id);
    } else {
      // a failed earlier draft stays in the Library as it was; the idea takes the new one
      const [old] = idea.postId ? await db().select({ id: schema.posts.id }).from(schema.posts).where(eq(schema.posts.id, idea.postId)) : [];
      if (old) {
        await db().update(schema.posts).set({ ideaId: null }).where(eq(schema.posts.id, old.id));
        await db().update(schema.contentIdeas).set({ postId: null }).where(eq(schema.contentIdeas.id, id));
      }
      let postId: string;
      // owner 13.12 «возвращай редактор»: a single «Пост» is built like a carousel of ONE slide, so it opens in the same editor
      // (plaques, design, «Фото из материалов»); a one-slide post is published as a single photo (adapters.ts)
      if (input.format === "carousel" || input.format === "post" || input.format === "story") {
        const { createCarouselPost, queueGenerate } = await import("@/lib/content/carousel/pipeline");
        const plan = input.format !== "carousel" ? { slides: 1, photoBySlide: input.plan?.photoBySlide?.slice(0, 1) ?? [], language: input.plan?.language ?? null, tone: input.plan?.tone ?? null, cta: input.plan?.cta ?? null } : input.plan ?? null;
        const post = await createCarouselPost({ business, request, language, assetIds: photos, plan, ideaId: id, origin: "plan", userId: by, scheduledAt, ...(input.format !== "carousel" ? { format: input.format === "story" ? "9:16" as const : "4:5" as const, postFormat: input.format } : {}) });
        postId = post.id;
        await linkIdeaToPost(id, postId, by);
        await queueGenerate(postId, { actorId: by });
      } else {
        const { aiReady } = await import("@/lib/ai");
        const post = await createPost({ format: input.format, business, brief: request, language, assetIds: photos, userId: by, autoGenerate: await aiReady().catch(() => false), scheduledAt, ideaId: id, origin: "plan", pillar: idea.pillar as never });
        postId = post.id;
        await linkIdeaToPost(id, postId, by);
      }
      await logEvent(postId, "from_idea", t("content.realise.event.post", { title: idea.title.slice(0, 120), n: photos.length }), by);
      await writeRecord(id, { kind: input.format, at, by, postId, language, jobId: null, projectId: null, error: null, speech: null });
    }
  } finally {
    await db().update(schema.contentIdeas).set({ details: sql`${schema.contentIdeas.details} - 'realiseClaim'` }).where(eq(schema.contentIdeas.id, id));
  }
  return realiseState(await getIdea(s, id));
}

/** The plan board: the state of every idea that has a realisation or a post (one query for the posts, the running builds settled). */
export async function realiseStates(ideas: readonly Idea[]): Promise<Map<string, RealiseState>> {
  const out = new Map<string, RealiseState>();
  const withRec = ideas.filter((i) => realiseRecordOf(i.details) || i.postId);
  if (!withRec.length) return out;
  // the running Reels builds first: a finished one is linked now (its record changes)
  const settled = new Map<string, RealiseRecord | null>();
  for (const i of withRec) {
    const rec = realiseRecordOf(i.details);
    settled.set(i.id, rec?.kind === "reel" && rec.jobId && !rec.projectId && !rec.error ? await settleReel(i, rec) : rec);
  }
  const postIds = [...new Set(withRec.map((i) => settled.get(i.id)?.postId ?? i.postId).filter((x): x is string => !!x))];
  const posts = postIds.length ? await db().select({ id: schema.posts.id, status: schema.posts.status, error: schema.posts.error }).from(schema.posts).where(inArray(schema.posts.id, postIds)) : [];
  for (const i of withRec) {
    const rec = settled.get(i.id) ?? null;
    const pid = rec?.postId ?? i.postId;
    const post = posts.find((p) => p.id === pid) ?? null;
    const job = rec?.kind === "reel" && !rec.projectId && !rec.error ? await jobOf(rec) : undefined;
    const st = realiseStateOf({ ideaId: i.id, ideaFormat: i.format as RealiseFormat, postId: i.postId, rec, post, job });
    out.set(i.id, st.message === REALISE_LOST ? { ...st, message: t("content.realise.err.lost") } : st);
  }
  return out;
}
