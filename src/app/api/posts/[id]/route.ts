import { reelNeedsMontage, needsMontageText } from "@/lib/content/reel-state";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireSession, HttpError } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { postFingerprint } from "@/lib/approvals/registry";
import { cancelQueued, cancelPublishJobs, markManualPublished, markIdeaDone } from "@/lib/content/publish/deliveries";
import { ensurePostApproval } from "@/lib/approvals/posts";
import { and, ne } from "drizzle-orm";
import { route, json } from "@/lib/http";
import { VIDEO_CHANGE_RE, ensureProjectForPost } from "@/lib/video-editor/service";
import { db, schema } from "@/lib/db";
import { enqueue, Q } from "@/lib/queue";
import { approvePost, rejectPost, unschedulePost, reschedulePost, getPost, logEvent, sendPreview, isLocked } from "@/lib/posts";
import { env } from "@/lib/env";
import { assertBiz } from "@/lib/auth/biz-guard";
import { MetaAudioSchema } from "@/lib/content/publish/meta-audio";
import { businessPhotoRows } from "@/lib/pool/business-photos";
import { StickerSchema } from "@/lib/content/series/schema";

type Ctx = { params: Promise<{ id: string }> };

const Patch = z.object({
  frames: z.array(z.object({ template: z.string(), assetId: z.string().uuid().nullish(), fields: z.record(z.string(), z.string()) })).max(10).optional(),
  caption: z.string().max(2200).optional(),
  hashtags: z.array(z.string().max(60)).max(30).optional(),
  language: z.enum(["lv", "ru", "en"]).optional(),
  /** Planned time of a post that is not in the schedule yet (draft / ready / on approval): the calendar «Перенести». */
  scheduledAt: z.string().datetime({ offset: true }).nullable().optional(),
  /** M1-9: whose music is in the video. `library` (Instagram library) cannot go into an ad. */
  music: z.enum(["own", "licensed", "none", "library"]).nullable().optional(),
  /** Instagram sound for a Reel (Audio API, `content/publish/meta-audio.ts`); null removes it. Does not re-render the video. */
  metaAudio: MetaAudioSchema.nullable().optional(),
  /** Stage 2: a story that needs an Instagram sticker — reminded in Telegram at its time instead of the API (null = an ordinary story). */
  storySticker: StickerSchema.nullable().optional(),
  videoOptions: z.object({
    removeSilence: z.boolean(), maxDurationSec: z.number().int().min(5).max(900), captions: z.boolean(), endCard: z.boolean(), coverTitle: z.string().max(60).optional(),
    musicAssetId: z.string().uuid().nullish(),
    /** AI montage (`video-editor/auto.ts`): segments of the SOURCE to keep, where to look when cropping to 9:16. */
    cut: z.object({
      segments: z.array(z.object({ start: z.number().min(0).max(36_000), end: z.number().min(0).max(36_000) })).min(1).max(200),
      focusX: z.number().min(0).max(1),
      fit: z.enum(["cover", "blur"]),
    }).optional(),
  }).optional(),
});

export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("editor");
  const { id } = await params;
  const body = Patch.parse(await req.json());
  const post = await getPost(id);
  assertBiz(s, post.business);
  const needsRender = Boolean(body.frames || body.videoOptions);
  if (body.frames) {
    // owner 13.12 «в сториз заменить фото, как в каруселях»: a frame may take any photo of THIS business (+ «Общее») from Материалы, never another brand's
    const known = new Set<string>([...(post.sourceAssetIds ?? []), ...(post.frames ?? []).map((f) => f.assetId).filter((x): x is string => !!x)]);
    const fresh = [...new Set(body.frames.map((f) => f.assetId).filter((x): x is string => !!x && !known.has(x)))];
    if (fresh.length) {
      const ok = new Set((await businessPhotoRows(post.business, 5000)).map((r) => r.a.id));
      if (fresh.some((x) => !ok.has(x))) throw new HttpError(400, "Это фото не из «Фото и видео» этого бизнеса.");
    }
  }
  if (body.metaAudio && post.format !== "reel") throw new HttpError(400, "Музыку Instagram можно добавить только к Reels: к фото и каруселям её добавляют в самом приложении.");
  if (["publishing", "published"].includes(post.status)) throw new HttpError(409, "Пост уже выходит или вышел — менять его нельзя.");
  if (needsRender && isLocked(post.status)) throw new HttpError(409, "Пост уже в расписании. Нажмите «Снять с расписания» — тогда можно менять слайды и фото.");
  if (body.storySticker !== undefined && ["approved", "scheduled"].includes(post.status) && JSON.stringify(body.storySticker) !== JSON.stringify(post.storySticker)) throw new HttpError(409, "Пост уже в расписании. Снимите его с расписания — тогда можно включить или выключить стикер.");
  if (body.scheduledAt !== undefined && ["approved", "scheduled"].includes(post.status)) throw new HttpError(409, "Пост уже в расписании. Снимите его с расписания и выберите новое время.");
  if (body.scheduledAt && new Date(body.scheduledAt).getTime() < Date.now() - 120_000) throw new HttpError(400, "Это время уже прошло. Выберите время позже.");
  // The form sends the options it knows: what it does not send (the AI cut, the music) stays as it was.
  let videoOptions = body.videoOptions ? { ...(post.videoOptions ?? {}), ...body.videoOptions } as NonNullable<typeof post.videoOptions> : undefined;
  if (body.metaAudio !== undefined && post.format === "reel") {
    const { metaAudio: _old, ...others } = (videoOptions ?? post.videoOptions ?? { removeSilence: true, maxDurationSec: 90, captions: false, endCard: false }) as NonNullable<typeof post.videoOptions>;
    void _old;
    videoOptions = (body.metaAudio ? { ...others, metaAudio: body.metaAudio } : others) as NonNullable<typeof post.videoOptions>;
  }
  const { scheduledAt: when, metaAudio: _audio, ...rest } = body;
  void _audio;
  const [after] = await db().update(schema.posts).set({
    ...rest,
    ...(when !== undefined ? { scheduledAt: when ? new Date(when) : null } : {}),
    ...(videoOptions ? { videoOptions } : {}),
    frames: body.frames?.map((f) => ({ ...f, assetId: f.assetId ?? null })),
    status: needsRender ? "generating" : post.status,
    updatedAt: new Date(),
  }).where(eq(schema.posts.id, id)).returning();
  // Package E: a change of an approved/scheduled post makes the approval «Устарел»: the queued publications are cancelled
  // and the post goes back to the decision (the worker also refuses to publish a changed post — request_hash).
  // Frames/video options change what will be rendered even when today's fingerprint is the same: cancel in that case too,
  // otherwise an «approved» post would sit in «generating» with a job that silently skips.
  const wasLive = ["approved", "scheduled"].includes(post.status);
  const changed = postFingerprint(after) !== postFingerprint(post);
  if (wasLive && (changed || needsRender)) {
    await cancelQueued(id, "Пост изменён после одобрения");
    await cancelPublishJobs(id);
    if (!needsRender) {
      await db().update(schema.posts).set({ status: "ready", updatedAt: new Date() }).where(and(eq(schema.posts.id, id), ne(schema.posts.status, "publishing")));
      await ensurePostApproval(id);
    } // with a render the post becomes «Готов» + a new approval when the render ends (runRender)
  } else if (!needsRender && after.outputAssetIds.length) {
    // A hand-edited draft with a finished render never reached the decision: «Готов» + the approval card. A card that is already open is refreshed.
    // …but never a Reels that still needs its montage (reel-state.ts): it stays a draft, no card
    if (reelNeedsMontage(after)) { /* honest state kept */ } else {
    if (post.status === "draft") await db().update(schema.posts).set({ status: "ready", updatedAt: new Date() }).where(and(eq(schema.posts.id, id), eq(schema.posts.status, "draft")));
    if (["draft", "ready", "pending_approval"].includes(post.status)) await ensurePostApproval(id);
    }
  }
  await logEvent(id, "edited", Object.keys(body).join(", "), s.name || "web");
  if (needsRender) await enqueue(Q.renderPost, { postId: id });
  return json({ ok: true, rerender: needsRender });
});

const Action = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("approve"), when: z.union([z.literal("now"), z.literal("slot"), z.string().datetime({ offset: true })]),
    /** instagram | facebook | threads | manual:<network> */
    channels: z.array(z.string().regex(/^(manual:)?(instagram|facebook|threads)$/)).max(6).optional(),
    format: z.enum(["feed", "story"]).optional(),
  }),
  z.object({ action: z.literal("reject") }),
  /** approved/scheduled → ready: the queued publications are cancelled, the planned time stays */
  z.object({ action: z.literal("unschedule") }),
  /** approved/scheduled → the same post at a new moment (≥ 10 min ahead): channels, format and approval stay, one transaction */
  z.object({ action: z.literal("reschedule"), when: z.string().datetime({ offset: true }) }),
  z.object({ action: z.literal("lint_ack"), ruleCode: z.string().max(40), term: z.string().max(120), reason: z.string().max(500), evidenceUrl: z.string().max(500) }),
  z.object({ action: z.literal("regenerate"), instruction: z.string().max(2000).default("") }),
  z.object({ action: z.literal("montage") }),
  z.object({ action: z.literal("render") }),
  z.object({ action: z.literal("send_preview") }),
  /** stop a stuck/finished generation and edit by hand */
  z.object({ action: z.literal("to_draft") }),
  /** Reels: one of the cover variants made after the render becomes the cover */
  z.object({ action: z.literal("pick_cover"), assetId: z.string().uuid() }),
  /** manual mode: the post was published by hand in Instagram */
  z.object({ action: z.literal("mark_published"), url: z.string().url().max(500).regex(/^https?:\/\//i).optional().or(z.literal("")) }),
]);

export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("editor");
  const { id } = await params;
  const a = Action.parse(await req.json());
  const actor = s.name || "web";
  // every action works on one post: someone scoped to one business never touches the other's posts
  assertBiz(s, (await getPost(id)).business);
  /** Edits after approval: queued publications of the old version must not go out. */
  const stopQueued = async (status: string, why: string) => { if (status === "approved") { await cancelQueued(id, why); await cancelPublishJobs(id); } };
  switch (a.action) {
    case "approve": {
      // Publishing is a decision (rights of «Решения»), not an editing right: nobody approves their own request.
      const cur = await getPost(id);
      assertCan(s, "approval.decide", { type: "post", business: cur.business, authorId: s.role === "owner" ? null : cur.createdBy }, "Одобрить и запланировать пост может владелец или руководитель, которому можно одобрять посты.");
      const when = a.when === "now" || a.when === "slot" ? a.when : new Date(a.when);
      const r = await approvePost(id, when, actor, { channels: a.channels, format: a.format, userId: s.userId });
      return json({ ok: true, at: r.at, future: r.future, deliveries: r.deliveries });
    }
    case "reschedule": {
      // moving a live post is the approver's right, like approving it
      const cur = await getPost(id);
      assertCan(s, "approval.decide", { type: "post", business: cur.business, authorId: s.role === "owner" ? null : cur.createdBy }, "Перенести запланированный пост может владелец или руководитель, которому можно одобрять посты.");
      const r = await reschedulePost(id, new Date(a.when), actor);
      return json({ ok: true, at: r.at, deliveries: r.deliveries });
    }
    case "lint_ack": {
      await (await import("@/lib/marketing/creative/post-lint")).ackLint(s, id, a);
      return json({ ok: true });
    }
    case "reject": {
      const cur = await getPost(id);
      assertCan(s, "content.write", { type: "post", business: cur.business }, "У вас нет права отклонять посты.");
      await rejectPost(id, actor);
      return json({ ok: true });
    }
    case "unschedule": {
      const cur = await getPost(id);
      assertBiz(s, cur.business);
      assertCan(s, "content.write", { type: "post", business: cur.business }, "У вас нет права снимать посты с расписания.");
      await unschedulePost(id, actor);
      return json({ ok: true, status: "ready" });
    }
    case "montage": {
      const cur = await getPost(id);
      assertCan(s, "content.write", { type: "post", business: cur.business }, "У вас нет права на монтаж.");
      const m = await ensureProjectForPost(id, s.userId);
      // SA MG7: a plan Reels idea opens the montage with the genre of its hook type already chosen (?genre=, one tap to confirm)
      const genre = cur.ideaId ? await ideaGenre(cur.ideaId).catch(() => null) : null;
      return json({ ok: true, ...m, ...(genre ? { url: `${m.url}${m.url.includes("?") ? "&" : "?"}genre=${genre}` } : {}) });
    }
    case "regenerate": {
      const cur = await getPost(id);
      if (isLocked(cur.status)) throw new HttpError(409, "Пост уже в расписании или вышел. Сначала снимите его с расписания.");
      // Reels: the AI redo changes only the texts and the cover. Captions, cuts, length and music are the montage: open it instead.
      // owner 13.12: «переведи подпись на латышский» is about the post TEXT, not the montage: the caption is rewritten in that language
      const aboutCaption = /подпис|описани|текст поста|caption of the post|apraksts|paraksts/iu.test(a.instruction) && !/титр|субтитр|монтаж|плашк|кадр|музык|звук|склейк|обреж|обрез|вырез/iu.test(a.instruction);
      const askedLang = /латыш|latv|\blv\b/iu.test(a.instruction) ? "lv" : /русск|\bru\b/iu.test(a.instruction) ? "ru" : /англ|engl|\ben\b/iu.test(a.instruction) ? "en" : null;
      if (aboutCaption && askedLang && askedLang !== cur.language) await db().update(schema.posts).set({ language: askedLang, updatedAt: new Date() }).where(eq(schema.posts.id, id));
      if (cur.format === "reel" && !aboutCaption && VIDEO_CHANGE_RE.test(a.instruction)) {
        const m = await ensureProjectForPost(id, s.userId);
        // «титры на латышском»: the captions of the montage are translated into a new version right away, the montage is untouched
        const lang = /латыш|latv|lv\b/iu.test(a.instruction) ? "lv" : /русск|\bru\b/iu.test(a.instruction) ? "ru" : /англ|engl|\ben\b/iu.test(a.instruction) ? "en" : null;
        if (lang && /титр|субтитр|caption|subtit/iu.test(a.instruction)) {
          const { translateCaptions } = await import("@/lib/video-editor/translate-captions");
          const r = await translateCaptions(m.projectId, lang, s.userId).catch((e: Error) => ({ error: e.message }));
          if ("version" in r) return json({ ok: false, montage: m.url, message: `Титры и надписи переведены, склейки и тайминг не менялись (версия ${r.version}). Проверьте и нажмите «Экспорт и пост».` });
          return json({ ok: false, montage: m.url, message: `Титры не перевелись: ${r.error} Открываю монтаж.` });
        }
        const sep = m.url.includes("?") ? "&" : "?";
        return json({ ok: false, montage: `${m.url}${sep}revise=${encodeURIComponent(a.instruction.slice(0, 1500))}`, message: "Открываю монтаж с вашей правкой: нажмите «Поправить». Изменится только то, о чём просите, остальное останется как было." });
      }
      await stopQueued(cur.status, "пост переделывается");
      await db().update(schema.posts).set({ status: "generating", updatedAt: new Date() }).where(eq(schema.posts.id, id));
      await enqueue(Q.generatePost, { postId: id, instruction: a.instruction || "Сделай другой вариант." });
      return json({ ok: true });
    }
    case "render": {
      const cur = await getPost(id);
      if (isLocked(cur.status)) throw new HttpError(409, "Пост уже в расписании или вышел. Сначала снимите его с расписания.");
      await stopQueued(cur.status, "пост пересобирается");
      await db().update(schema.posts).set({ status: "generating", updatedAt: new Date() }).where(eq(schema.posts.id, id));
      await enqueue(Q.renderPost, { postId: id });
      return json({ ok: true });
    }
    case "pick_cover": {
      const cur = await getPost(id);
      if (isLocked(cur.status)) throw new HttpError(409, "Пост уже в расписании или вышел. Сначала снимите его с расписания.");
      if (!(cur.videoOptions?.coverOptions ?? []).some((o) => o.assetId === a.assetId)) throw new HttpError(400, "Такого варианта обложки у поста нет.");
      await db().update(schema.posts).set({ coverAssetId: a.assetId, updatedAt: new Date() }).where(eq(schema.posts.id, id));
      await logEvent(id, "edited", "Выбрана другая обложка", actor);
      return json({ ok: true });
    }
    case "to_draft": {
      const cur = await getPost(id);
      if (isLocked(cur.status)) throw new HttpError(409, "Пост уже в расписании или вышел. Сначала снимите его с расписания.");
      await stopQueued(cur.status, "пост возвращён в черновик");
      await db().update(schema.posts).set({ status: "draft", error: null, updatedAt: new Date() }).where(eq(schema.posts.id, id));
      await logEvent(id, "edited", "Генерация остановлена, правка вручную", actor);
      return json({ ok: true });
    }
    case "mark_published": {
      const cur = await getPost(id);
      if (cur.status === "published") throw new HttpError(409, "Пост уже отмечен как вышедший.");
      if (cur.status === "publishing") throw new HttpError(409, "Пост сейчас выходит сам — дождитесь результата.");
      assertCan(s, "content.write", { type: "post", business: cur.business }, "У вас нет права отмечать посты вышедшими.");
      const ds = await db().select().from(schema.publicationDeliveries).where(eq(schema.publicationDeliveries.postId, id));
      if (ds.some((d) => d.status === "unknown")) throw new HttpError(409, "Непонятно, вышел ли пост сам. Сначала владелец должен это проверить в Instagram.");
      if (ds.some((d) => d.status === "queued" && !d.channel.startsWith("manual"))) throw new HttpError(409, "Пост ещё ждёт автоматической выкладки: снимите его с расписания или дождитесь.");
      const manual = ds.filter((d) => d.status === "queued" && d.channel.startsWith("manual"));
      if (manual.length) {
        for (const d of manual) await markManualPublished(d.id, { permalink: a.url || null }, { userId: s.userId, name: actor });
        return json({ ok: true, deliveries: manual.length });
      }
      await db().update(schema.posts).set({ status: "published", publishedAt: new Date(), igPermalink: a.url || cur.igPermalink, error: null, updatedAt: new Date() }).where(eq(schema.posts.id, id));
      await markIdeaDone(id);
      await logEvent(id, "published", "Опубликован вручную" + (a.url ? `: ${a.url}` : ""), actor);
      return json({ ok: true });
    }
    case "send_preview": {
      const chat = env().TELEGRAM_ALLOWED_CHAT_IDS.split(",")[0]?.trim();
      if (!chat || !env().TELEGRAM_BOT_TOKEN) throw new HttpError(400, "Telegram не подключён");
      if (reelNeedsMontage(await getPost(id))) throw new HttpError(409, needsMontageText());
      await sendPreview(id, chat);
      return json({ ok: true });
    }
  }
});

export const DELETE = route(async (_req: Request, { params }: Ctx) => {
  const s = await requireSession("editor");
  const { id } = await params;
  const post = await getPost(id);
  assertBiz(s, post.business);
  if (post.status === "scheduled") throw new HttpError(409, "Пост в расписании. Сначала снимите его с расписания, потом удалите.");
  if (["publishing", "published"].includes(post.status)) throw new HttpError(409, "Пост уже выходит или вышел — удалить его нельзя.");
  if (post.status === "approved") { await cancelQueued(id, "пост удалён"); await cancelPublishJobs(id); }
  // the idea behind the post goes back to the plan, so the daily job can draft it again
  await db().update(schema.contentIdeas).set({ postId: null, status: "planned", used: false, updatedAt: new Date() }).where(eq(schema.contentIdeas.postId, id));
  await db().delete(schema.posts).where(eq(schema.posts.id, id));
  return json({ ok: true });
});

/** The montage genre of a plan idea's hook type (`details.hook_type`), or null when the idea has none. */
async function ideaGenre(ideaId: string): Promise<string | null> {
  const { db, schema } = await import("@/lib/db");
  const { eq } = await import("drizzle-orm");
  const { genreForHook } = await import("@/lib/montage/genre-guide");
  const [idea] = await db().select({ details: schema.contentIdeas.details }).from(schema.contentIdeas).where(eq(schema.contentIdeas.id, ideaId));
  const hook = (idea?.details as { hook_type?: unknown } | undefined)?.hook_type;
  return typeof hook === "string" && hook ? genreForHook(hook) : null;
}
