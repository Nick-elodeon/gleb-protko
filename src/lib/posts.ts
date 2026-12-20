import { recordPostUsage } from "./pool/usage";
import { assertPostMaterialsAllowed } from "./pool/consent";
import { and, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { fromZonedTime, toZonedTime, formatInTimeZone } from "date-fns-tz";
import { db, schema } from "./db";
import { env } from "./env";
import { enqueue, Q } from "./queue";
import { DEFAULT_BRAND, HOMESTORY_BRAND } from "./brand-defaults";
import { generatePost, fallbackGenerated, aiReady } from "./ai";
import { renderFrame } from "./render";
import { processReel, frameFromBuffer } from "./video";
import { aiMayShowAsset } from "./pool/gate";
import { resolveStylePack } from "./content/style-pack";
import { learnStateOf, appliedLearned } from "./content/style-learn";
import { getAssets, assetBuffer, getAsset } from "./assets";
import { newKey, putObject } from "./storage";
import * as tgm from "./telegram";
import { templateById } from "@/templates";
import type { Brand, Business, Frame, Post, Lang, VideoOptions } from "./db/schema";
import { ensurePostApproval, closePostApproval } from "./approvals/posts";
import { ensureDeliveries, cancelQueued, publishPostDeliveries, settlePostStatus, defaultChannels, cancelPublishJobs } from "./content/publish/deliveries";
import { scheduleProblem } from "./content/publish/limits";
import type { DeliveryFormat } from "./content/publish/types";
import { postFingerprint } from "./approvals/registry";
import { emit, withTx, userActor } from "./mutate";
import { UserError } from "./crm/errors";
import { languageLeak } from "./content/language-guard";
import { isMachineReel, reelNeedsMontage, needsMontageText } from "./content/reel-state";
import { livePost } from "@/lib/content/live-posts";
import { SCHEDULE_MIN_LEAD_MIN, SCHEDULE_MIN_LEAD_MS } from "@/lib/content/schedule-min";

// ------------------------------------------------------------------ brand

const stylePackOf = (business: Business, b: Pick<Brand, "kitAssets">) => resolveStylePack(business, (b.kitAssets as { stylePack?: unknown }).stylePack, appliedLearned(learnStateOf(b.kitAssets))?.pack);

export async function getBrand(business: Business = "polar"): Promise<Brand> {
  const id = business === "homestory" ? 2 : 1;
  const [row] = await db().select().from(schema.brand).where(eq(schema.brand.id, id));
  if (row) return row;
  const [created] = await db().insert(schema.brand).values(business === "homestory" ? HOMESTORY_BRAND : DEFAULT_BRAND).onConflictDoNothing().returning();
  return created ?? (await db().select().from(schema.brand).where(eq(schema.brand.id, id)))[0];
}

// ------------------------------------------------------------------ helpers

export async function logEvent(postId: string, type: string, message = "", actor = "system") {
  await db().insert(schema.postEvents).values({ postId, type, message: message.slice(0, 2000), actor });
}

export async function getPost(id: string): Promise<Post> {
  const [p] = await db().select().from(schema.posts).where(eq(schema.posts.id, id));
  if (!p) throw new Error(`Пост ${id} не найден`);
  return p;
}

async function update(id: string, patch: Partial<Post>) {
  const [p] = await db().update(schema.posts).set({ ...patch, updatedAt: new Date() }).where(eq(schema.posts.id, id)).returning();
  return p;
}

export const FORMAT_LABEL: Record<Post["format"], string> = { story: "Сторис", post: "Фото", carousel: "Карусель", reel: "Reels" };
export const STATUS_LABEL: Record<Post["status"], string> = {
  draft: "Черновик", generating: "Готовлю пост", ready: "Готов", pending_approval: "Ждёт одобрения", approved: "Одобрен",
  scheduled: "Запланирован", publishing: "Публикуется", published: "Опубликован", failed: "Ошибка", rejected: "Отклонён",
};

// ------------------------------------------------------------------ create

/**
 * Never mix brands (owner's rule, audit 09.12 P1-8): a post of one business may not take pool materials of the other one.
 * A material of nobody («Общее») or a file outside the pool (older library upload, no material) is fine. An asset kept in several
 * materials is fine when one of them is this business's or «Общее».
 */
export async function foreignAssetIds(business: Business, assetIds: readonly string[]): Promise<string[]> {
  const ids = [...new Set(assetIds)];
  if (!ids.length) return [];
  const M = schema.materialItems;
  const rows = await db().select({ assetId: M.assetId, business: M.business }).from(M).where(inArray(M.assetId, ids));
  return ids.filter((id) => {
    const own = rows.filter((r) => r.assetId === id);
    return own.length > 0 && !own.some((r) => r.business === null || r.business === business);
  });
}
export const FOREIGN_ASSETS_TEXT = (n: number) => `Среди выбранных материалов есть ${n === 1 ? "один файл" : `${n} файла`} другого бренда. Уберите ${n === 1 ? "его" : "их"} из выбора: в посте одного бренда не бывает фото и видео другого.`;
/**
 * The brand of a set of materials when the caller does not know it (Telegram bot, assistant): the one business among them,
 * null when none has one (only «Общее» / library files), `mixed` when they belong to both brands.
 */
export async function businessOfAssets(assetIds: readonly string[]): Promise<{ business: Business | null; mixed: boolean }> {
  const ids = [...new Set(assetIds)];
  if (!ids.length) return { business: null, mixed: false };
  const M = schema.materialItems;
  const rows = await db().select({ business: M.business }).from(M).where(inArray(M.assetId, ids));
  const set = [...new Set(rows.map((r) => r.business).filter((b): b is Business => b !== null))];
  return { business: set.length === 1 ? set[0]! : null, mixed: set.length > 1 };
}
export async function assertAssetsOfBusiness(business: Business, assetIds: readonly string[]) {
  const foreign = await foreignAssetIds(business, assetIds);
  if (foreign.length) throw new UserError(FOREIGN_ASSETS_TEXT(foreign.length), 400, { foreignAssetIds: foreign });
}

export type CreatePostInput = {
  format: Post["format"];
  language?: Lang;
  brief?: string;
  assetIds?: string[];
  userId?: string | null;
  telegramChatId?: string | null;
  autoGenerate?: boolean;
  hypothesisId?: string | null;
  business?: Business;
  /** planned slot (draft stays a draft; the calendar shows it) */
  scheduledAt?: Date | null;
  /** plan idea of the post: written in the same insert, so the generate job (queued right after) already sees it (Reels footage) */
  ideaId?: string | null;
  origin?: string | null;
  pillar?: Post["pillar"] | null;
  /** Home composer request id: with the same person and business the existing post is returned (`reused`), nothing new is written or queued. */
  launchKey?: string | null;
};

export async function createPost(input: CreatePostInput): Promise<Post & { reused?: true }> {
  // Never mix brands, on EVERY path (studio, carousel, plan idea, bot, assistant): a known brand refuses the other brand's materials;
  // a caller without a brand (Telegram bot, assistant) takes the brand of its materials, and a mix of both brands is refused.
  let business: Business;
  if (input.business) {
    business = input.business;
    await assertAssetsOfBusiness(business, input.assetIds ?? []);
  } else {
    const of = await businessOfAssets(input.assetIds ?? []);
    if (of.mixed) throw new UserError("Среди материалов есть файлы обоих брендов. Пришлите фото и видео одного бренда — посты не смешивают бренды.", 400);
    business = of.business ?? "polar";
  }
  const brand = await getBrand(business);
  // M1-6: the post and the usages of its pool materials are written together (`material_usages`, «использовано в N постах»).
  const p = await withTx(async (tx) => {
    const [row] = await tx.insert(schema.posts).values({
    business,
    format: input.format,
    language: input.language ?? brand.defaultLanguages[0] ?? "lv",
    brief: input.brief ?? "",
    sourceAssetIds: input.assetIds ?? [],
    createdBy: input.userId ?? null,
    telegramChatId: input.telegramChatId ?? null,
    hypothesisId: input.hypothesisId ?? null,
    videoOptions: input.format === "reel" ? { removeSilence: true, maxDurationSec: 90, captions: false, endCard: false } : null,
    status: input.autoGenerate === false ? "draft" : "generating",
    scheduledAt: input.scheduledAt ?? null,
    ...(input.ideaId ? { ideaId: input.ideaId } : {}),
    ...(input.origin ? { origin: input.origin } : {}),
    ...(input.pillar ? { pillar: input.pillar } : {}),
    ...(input.launchKey ? { launchKey: input.launchKey } : {}),
    }).onConflictDoNothing().returning();
    // race-safe: a second insert of the same (person, business, launch key) hits the unique index (0041) and writes nothing
    if (!row) return null;
    await recordPostUsage(tx, row.id, input.assetIds ?? [], "source");
    return row;
  });
  if (!p) {
    const P = schema.posts;
    const [existing] = await db().select().from(P).where(and(eq(P.business, business), eq(P.launchKey, input.launchKey ?? ""), input.userId ? eq(P.createdBy, input.userId) : isNull(P.createdBy)));
    if (!existing) throw new Error("posts: insert refused without a launch-key twin");
    return { ...existing, reused: true };
  }
  await logEvent(p.id, "created", `${FORMAT_LABEL[p.format]}, материалов: ${p.sourceAssetIds.length}`, input.userId ?? "system");
  if (input.autoGenerate !== false) await enqueue(Q.generatePost, { postId: p.id });
  return p;
}

// ------------------------------------------------------------------ generate (AI)

/** Statuses in which content must not be regenerated/re-rendered (would clobber a scheduled/published post). */
export const LOCKED_STATUSES = ["scheduled", "publishing", "published"] as const;
export function isLocked(status: string) { return (LOCKED_STATUSES as readonly string[]).includes(status); }

export { isMachineReel, reelNeedsMontage, needsMontageText };

/** A plan Reels with no video of the business at all: what the person sees on the post (and on the calendar card). */
export const NO_REEL_VIDEO = "Тексты готовы, но для Reels нет видео: в материалах бизнеса не нашлось подходящего ролика. Загрузите видео в «Материалы» или в монтаж и нажмите «Повторить».";

/** The Instagram caption the SA plan copywriter wrote for a photo idea (`details.ie.channels`), or null. */
/** `language`: the post's language; a caption written in ANOTHER language (a Russian idea made as Latvian, or the other way round) is never taken. */
export async function planCaptionOf(ideaId: string, language?: string): Promise<string | null> {
  const [idea] = await db().select({ details: schema.contentIdeas.details }).from(schema.contentIdeas).where(eq(schema.contentIdeas.id, ideaId));
  const d = (idea?.details ?? {}) as { generator?: string; language?: string; ie?: { channels?: { network: string; format?: string; text?: string }[] } };
  if (d.generator !== "sa_two_step") return null;
  if (language && d.language && d.language !== language) return null;
  const ig = d.ie?.channels?.find((c) => c.network === "instagram" && c.format === "photo");
  return ig?.text?.trim() ? ig.text.trim() : null;
}

export async function runGenerate(postId: string, instruction?: string | null) {
  const current = await getPost(postId);
  if (isLocked(current.status)) { await logEvent(postId, "skip_generate", `статус ${current.status}`); return; }
  let post = await update(postId, { status: "generating", error: null });
  try {
    const brand = await getBrand(post.business);
    // A plan idea's Reel with no footage (made before the pool fallback, or the pool was empty then): take the business's own videos now.
    if (post.format === "reel" && !post.sourceAssetIds.length && post.ideaId) {
      const { ideaFootage } = await import("@/lib/content/d/ideas");
      const ids = await ideaFootage(post.ideaId).catch(() => [] as string[]);
      if (ids.length) post = await update(postId, { sourceAssetIds: ids });
    }
    const assets = await getAssets(post.sourceAssetIds);
    // M0-1: only photos the pool gate / library rule lets through are shown to the model (people, unchecked, C2 → text only).
    const imgs: typeof assets = [];
    for (const a of assets.filter((x) => x.kind === "image")) if (imgs.length < 2 && await aiMayShowAsset(a.id)) imgs.push(a);
    const images = await Promise.all(imgs.map(async (a) => ({ assetId: a.id, data: await assetBuffer(a) })));
    const assetMeta = assets.map((a, i) => ({ index: i, kind: a.kind, description: a.description, transcript: a.transcript }));
    const ai = await aiReady();
    const g = !ai
      ? fallbackGenerated(post.format, assetMeta, post.brief, brand.ctas[post.language], brand.name, post.language)
      : await generatePost({
      format: post.format,
      language: post.language,
      brief: post.brief,
      assets: assetMeta,
      brand,
      previous: instruction ? { frames: post.frames, caption: post.caption } : null,
      instruction,
      images,
    });
    const frames: Frame[] = g.frames.filter((f) => f.template !== "reel_endcard").map((f) => ({
      template: f.template,
      assetId: f.assetIndex !== null && f.assetIndex !== undefined ? assets[f.assetIndex]?.id ?? null : null,
      fields: f.fields,
    }));
    const videoOptions: VideoOptions | null = post.format === "reel"
      ? { ...(post.videoOptions ?? { removeSilence: true, maxDurationSec: 90, captions: false, endCard: false }), coverTitle: g.coverTitle }
      : post.videoOptions;
    // Social Assist: a photo post of a plan idea keeps the caption the plan's copywriter wrote (SA never rewrites it); a text redo writes anew.
    const planCaption = !instruction && post.format === "post" && post.ideaId ? await planCaptionOf(post.ideaId, post.language).catch(() => null) : null;
    // …unless it carries a foreign-language word (owner rule: no Russian in a Latvian caption): then the guarded text of the post writer stands
    const saCaption = planCaption && !languageLeak(post.language, [planCaption]) ? planCaption : null;
    await update(postId, { frames, caption: saCaption ?? g.caption, hashtags: g.hashtags, pillar: g.pillar, videoOptions });
    await logEvent(postId, instruction ? "regenerated" : "generated", ai ? g.rationale ?? "" : "AI не подключён — заполни тексты вручную");
    // A Reels without any video: the texts are kept, the post says plainly what is missing (no crash, no job retries that would
    // write the same texts again). «Повторить» works once a video is added.
    if (post.format === "reel" && !assets.some((a) => a.kind === "video")) {
      await update(postId, { status: "failed", error: NO_REEL_VIDEO });
      await logEvent(postId, "error", NO_REEL_VIDEO);
      return;
    }
    // A text redo of a Reels never touches the video: the montage, cuts and captions stay as they are (owner, 02.12).
    await runRender(postId, { keepVideo: post.format === "reel" && Boolean(instruction) });
  } catch (err) {
    await update(postId, { status: "failed", error: (err as Error).message });
    await logEvent(postId, "error", (err as Error).message);
    await notifyFailure(postId, `Не удалось сгенерировать: ${(err as Error).message}`);
    throw err;
  }
}

// ------------------------------------------------------------------ render

async function saveRendered(buf: Buffer, mime: string, ext: string, w?: number, h?: number, duration?: number) {
  const key = newKey("out", ext);
  await putObject(key, buf, mime);
  const [a] = await db().insert(schema.assets).values({
    kind: mime.startsWith("video") ? "video" : "image", storageKey: key, mime, bytes: buf.length,
    width: w ?? null, height: h ?? null, durationSec: duration ?? null, source: "render",
  }).returning();
  return a;
}

/**
 * processReel straight from the stored file: on local storage the file itself, on S3 streamed to a temp file — an iPhone original of
 * 0.4–1.5 GB is never read whole into the worker's memory (it was: `assetBuffer` + writeFile, twice the size in RAM and disk).
 */
async function reelFromAsset(a: { storageKey: string }, opts: Parameters<typeof processReel>[1]) {
  const [{ mkdtemp, rm }, { tmpdir }, path, { objectToFile }] = await Promise.all([import("node:fs/promises"), import("node:os"), import("node:path"), import("./storage")]);
  const dir = await mkdtemp(path.join(tmpdir(), "reel-src-"));
  try { return await processReel({ path: await objectToFile(a.storageKey, dir) }, opts); }
  finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}

/** Render all frames (and process video for reels / video stories). */
export async function runRender(postId: string, opts: { sendPreview?: boolean; keepVideo?: boolean } = {}) {
  const post = await getPost(postId);
  if (isLocked(post.status)) { await logEvent(postId, "skip_render", `статус ${post.status}`); return; }
  const brand = await getBrand(post.business);
  const logo = brand.logoAssetId ? await getAsset(brand.logoAssetId).then((a) => (a ? assetBuffer(a) : null)) : null;
  const outputs: string[] = [];
  let coverAssetId: string | null = null;
  let montageNeeded = false;

  if (post.format === "reel") {
    const sources = await getAssets(post.sourceAssetIds);
    const video = sources.find((a) => a.kind === "video");
    if (!video) throw new Error("Для Reels нужно видео");
    const vo = post.videoOptions ?? { removeSilence: true, maxDurationSec: 90, captions: false, endCard: false };
    // The video of a Reels is the montage: kept on a text redo; a finished export of the linked montage project is used as is.
    const [proj] = await db().select({ exportAssetId: schema.videoProjects.exportAssetId }).from(schema.videoProjects).where(eq(schema.videoProjects.postId, postId)).limit(1);
    const kept = opts.keepVideo ? (await getAssets(post.outputAssetIds)).find((a) => a.kind === "video") ?? null : null;
    const exported = !kept && proj?.exportAssetId && post.sourceAssetIds[0] === proj.exportAssetId ? video : null;
    let coverSource: Buffer | null = null;
    // machine-made Reels whose video is not a montage export: it is the source footage, and the post says so (owner 07.12: never «Готов» for raw footage)
    montageNeeded = isMachineReel(post) && !exported && (kept ? vo.needsMontage === true : true);
    if (kept || exported) {
      const v = (kept ?? exported)!;
      if (exported) {
        // re-encode only to the brand loudness, never cut: no silence removal, no length cap, no end card
        const res = await reelFromAsset(v, { removeSilence: false, maxDurationSec: 900, endCardJpeg: null, loudnessLufs: stylePackOf(post.business, brand).video.loudnessLufs });
        outputs.push((await saveRendered(res.mp4, "video/mp4", "mp4", 1080, 1920, res.duration)).id);
        coverSource = res.cover;
      } else {
        outputs.push(v.id);
        coverSource = await frameFromBuffer(await assetBuffer(v));
      }
    } else {
      // never an end card (owner's rule)
      const res = await reelFromAsset(video, { removeSilence: vo.removeSilence, maxDurationSec: vo.maxDurationSec, endCardJpeg: null, loudnessLufs: stylePackOf(post.business, brand).video.loudnessLufs, ...(vo.cut ? { cut: vo.cut } : {}) });
      outputs.push((await saveRendered(res.mp4, "video/mp4", "mp4", 1080, 1920, res.duration)).id);
      coverSource = res.cover;
    }
    const coverFrame = post.frames.find((f) => f.template === "reel_cover");
    const coverFields = coverFrame?.fields ?? { title: vo.coverTitle ?? "" };
    const drawCover = async (photo: Buffer | null, layout?: "top" | "middle" | "bottom") => (await saveRendered((await renderFrame({
      templateId: "reel_cover", fields: coverFields, photo, brand, logo, lang: post.language, fonts: stylePackOf(post.business, brand).fonts, layout,
    })).jpeg, "image/jpeg", "jpg", 1080, 1920)).id;
    // 2–3 cover variants: frames where the face looks good, the title placed off the face (owner, 06.12); the first is suggested
    const options = await (await import("@/lib/content/reel-covers")).makeCoverOptions({
      postId, business: post.business, title: coverFields.title ?? "", videoAssetId: outputs[0], sourceAssetIds: post.sourceAssetIds,
      render: (frame, pos) => drawCover(frame, pos),
    }).catch((e: Error) => { console.warn("[reel-cover] options", e.message.slice(0, 200)); return []; });
    coverAssetId = options[0]?.assetId ?? await drawCover(coverSource);
    const nextVo = { ...vo, ...(post.videoOptions ?? {}), coverOptions: options };
    if (montageNeeded) nextVo.needsMontage = true; else delete nextVo.needsMontage;
    await update(postId, { videoOptions: nextVo });
  } else {
    const total = post.frames.length;
    for (let i = 0; i < post.frames.length; i++) {
      const f = post.frames[i];
      const t = templateById[f.template];
      if (!t) continue;
      const photoAsset = f.assetId ? await getAsset(f.assetId) : null;
      let photo: Buffer | null = null;
      if (photoAsset) photo = photoAsset.kind === "video" ? await frameFromBuffer(await assetBuffer(photoAsset)) : await assetBuffer(photoAsset);
      const { jpeg, width, height } = await renderFrame({ templateId: f.template, fields: f.fields, photo, brand, logo, index: i + 1, total, lang: post.language, fonts: stylePackOf(post.business, brand).fonts });
      outputs.push((await saveRendered(jpeg, "image/jpeg", "jpg", width, height)).id);
    }
    // Video stories: each source video → vertical clip ≤ 59 s.
    if (post.format === "story") {
      for (const v of (await getAssets(post.sourceAssetIds)).filter((a) => a.kind === "video")) {
        const res = await reelFromAsset(v, { removeSilence: false, maxDurationSec: 59, endCardJpeg: null, loudnessLufs: stylePackOf(post.business, brand).video.loudnessLufs });
        outputs.push((await saveRendered(res.mp4, "video/mp4", "mp4", 1080, 1920, res.duration)).id);
      }
    }
  }

  if (!outputs.length) throw new Error("Нечего публиковать: нет кадров");
  if (montageNeeded) {
    // honest state: a draft with the footage and the texts, no «Готов», no card in «Решения»; the montage export makes it ready
    await update(postId, { outputAssetIds: outputs, coverAssetId, status: "draft" });
    await logEvent(postId, "needs_montage", needsMontageText());
  } else {
    await update(postId, { outputAssetIds: outputs, coverAssetId, status: "ready" });
    await ensurePostApproval(postId); // 2B: «Решения» → kind post.publish
    await logEvent(postId, "rendered", `Файлов: ${outputs.length}`);
  }
  // every Reels has its montage project with versions in «Видео» (owner, 02.12)
  if (post.format === "reel") {
    try { await (await import("@/lib/video-editor/service")).ensureProjectForPost(postId, null); }
    catch (e) { console.error("[reel] montage project", (e as Error).message); }
  }
  if (!montageNeeded && opts.sendPreview !== false && post.telegramChatId) await sendPreview(postId, post.telegramChatId);
}

// ------------------------------------------------------------------ approval (Telegram)

export function approvalKeyboard(postId: string): tgm.Keyboard {
  return [
    [{ text: "✅ Опубликовать сейчас", callback_data: `pub:${postId}` }, { text: "🕒 В ближайший слот", callback_data: `slot:${postId}` }],
    [{ text: "✏️ Исправить", callback_data: `edit:${postId}` }, { text: "🔁 Другой вариант", callback_data: `regen:${postId}` }],
    [{ text: "❌ Отклонить", callback_data: `rej:${postId}` }, { text: "🖥 Открыть", url: `${env().APP_URL}/content/posts/${postId}` }],
  ];
}

export async function sendPreview(postId: string, chatId: string, opts: { keyboard?: tgm.Keyboard; title?: string } = {}) {
  const post = await getPost(postId);
  // raw footage of a plan Reels is not offered for approval anywhere (Telegram included)
  if (reelNeedsMontage(post)) throw new UserError(needsMontageText(), 409);
  const outs = await getAssets(post.outputAssetIds);
  const bufs = await Promise.all(outs.map((a) => assetBuffer(a)));
  const head = `<b>${FORMAT_LABEL[post.format]}</b> · ${post.language.toUpperCase()}${post.pillar ? ` · ${tgm.escapeHtml(post.pillar)}` : ""}`;
  const text = post.format === "story"
    ? `${head}\nКадров: ${outs.length}. Стикеры (опрос, ссылка) Instagram API не ставит — при необходимости добавь вручную.`
    : `${head}\n\n${tgm.escapeHtml(post.caption.slice(0, 2600))}\n\n${tgm.escapeHtml(post.hashtags.join(" ").slice(0, 600))}`;

  if (post.format === "reel") {
    await tgm.sendVideoBuffer(chatId, bufs[0], undefined);
    if (post.coverAssetId) {
      const cover = await getAsset(post.coverAssetId);
      if (cover) await tgm.sendPhotoBuffer(chatId, await assetBuffer(cover), "Обложка");
    }
  } else {
    const images = bufs.filter((_, i) => outs[i].kind === "image");
    const videos = bufs.filter((_, i) => outs[i].kind === "video");
    if (images.length > 1) await tgm.sendAlbum(chatId, images);
    else if (images.length === 1) await tgm.sendPhotoBuffer(chatId, images[0]);
    for (const v of videos) await tgm.sendVideoBuffer(chatId, v);
  }
  const msg = await tgm.sendText(chatId, opts.title ? `${opts.title}\n${text}` : text, opts.keyboard ?? approvalKeyboard(postId));
  await update(postId, { status: "pending_approval", telegramChatId: chatId, telegramMessageId: msg.message_id });
  await ensurePostApproval(postId);
  await logEvent(postId, "preview_sent", "Telegram");
}

// ------------------------------------------------------------------ scheduling

/** Next free posting slot for this format from the brand calendar (Europe/Riga). */
export async function nextSlot(format: Post["format"], from = new Date(), business: Business = "polar"): Promise<Date> {
  const brand = await getBrand(business);
  const tz = env().TZ_BUSINESS;
  const slots = brand.postingSlots.filter((s) => s.format === format || (format === "carousel" && s.format === "post"));
  const pool = slots.length ? slots : brand.postingSlots;
  const taken = await db().select({ at: schema.posts.scheduledAt }).from(schema.posts)
    // a planned time of a draft/ready/pending post is a held slot too (the owner chose it; approving «в слот» must not stack on it)
    .where(and(inArray(schema.posts.status, ["scheduled", "approved", "draft", "ready", "pending_approval"]), livePost(), gte(schema.posts.scheduledAt, from), eq(schema.posts.business, business)));
  const takenSet = new Set(taken.map((t) => t.at?.toISOString()));
  // Правила Глеба («не в субботу», тихие часы) действуют и на «Да» → «в слот»: запрещённое время пропускаем.
  const rules = await (await import("@/lib/ai/loop/lessons")).constraintsFor(business, "content.slot").catch(() => []);
  const { violations } = await import("@/lib/ai/loop/constraints");
  const local = toZonedTime(from, tz);
  let blockedByRules = false;
  for (let d = 0; d < 21; d++) {
    const day = new Date(local);
    day.setDate(local.getDate() + d);
    const candidates = pool
      .filter((s) => s.weekday === day.getDay())
      .map((s) => {
        const ymd = formatInTimeZone(fromZonedTime(day, tz), tz, "yyyy-MM-dd");
        return fromZonedTime(`${ymd}T${s.time}:00`, tz);
      })
      .filter((dt) => dt.getTime() > from.getTime() + 5 * 60_000 && !takenSet.has(dt.toISOString()))
      .filter((dt) => (violations(rules, { fn: "content.slot", at: dt }).length ? ((blockedByRules = true), false) : true))
      .sort((a, b) => a.getTime() - b.getTime());
    if (candidates.length) return candidates[0];
  }
  // Запасной слот (через час) — тоже по правилам; если свободные слоты бренда закрыты правилами, честно говорим об этом.
  const fallback = new Date(from.getTime() + 60 * 60_000);
  const hits = violations(rules, { fn: "content.slot", at: fallback });
  if (blockedByRules || hits.length) throw new NoSlotError(hits[0]?.text ?? null);
  return fallback;
}

/** Все слоты бренда на 3 недели и запасной слот запрещены правилами владельца («не в субботу», тихие часы). */
export class NoSlotError extends UserError {
  constructor(readonly ruleText: string | null) {
    super("Нет свободного слота по вашим правилам: все ближайшие дни закрыты. Выберите время сами или измените правило в «Чему научился ИИ».", 409);
    this.name = "NoSlotError";
  }
}

export type ApproveOptions = {
  /** Wanted channels: `instagram`, `facebook`, `threads` (connected → automatic, otherwise a manual package) or `manual:<network>`. Default: Instagram. */
  channels?: string[];
  /** `story` for a carousel/post that also goes out as stories (frames must be 9:16). */
  format?: DeliveryFormat;
  /** The decided `post.publish` approval: kept on the deliveries and re-checked at publishing time. */
  approvalId?: string | null;
  /** The person who approved (rights are re-checked when the delivery runs). */
  userId?: string | null;
};

export async function approvePost(postId: string, when: "now" | "slot" | Date, actor = "owner", opts: ApproveOptions = {}) {
  const post = await getPost(postId);
  // draft/rejected with a finished render may be approved directly (the owner changed his mind, or edited a draft by hand)
  const okStatus = ["ready", "pending_approval", "failed", "approved", "scheduled"].includes(post.status)
    || (["draft", "rejected"].includes(post.status) && post.outputAssetIds.length > 0);
  if (!okStatus) throw new UserError(["approved", "scheduled"].includes(post.status) ? "Пост уже одобрен" : "Пост ещё готовится. Одобрить можно, когда он будет готов", 409);
  if (!post.outputAssetIds.length) throw new UserError("Пост ещё готовится. Подождите минуту и нажмите ещё раз.", 409);
  // M1-11: the publication gate of pool materials (people without the shoot's «люди согласны», unchecked people, minors, unconfirmed rights).
  await assertPostMaterialsAllowed(postId);
  if (reelNeedsMontage(post)) throw new UserError(needsMontageText(), 409);
  // a Stories 9:16 carousel is too tall for the feed (Instagram takes 4:5 … 1.91:1): it goes out only as stories, whoever asks otherwise
  if (opts.format === "feed" && post.format === "carousel" && post.carouselOptions?.format === "9:16") throw new UserError("Карусель 9:16 выходит только как сторис. Выберите «Сторис».", 400);
  // Wave 5 (B): a carousel with unresolved stop-checks never goes out, whichever path approves it (card, Telegram, post page, API).
  const quality = post.quality as { pass?: boolean; blocks?: { label: string; slide?: number }[] } | null;
  if (post.currentVersion > 0 && quality && quality.pass === false) {
    const first = quality.blocks?.[0];
    throw new Error(`Карусель не прошла стоп-проверки качества${first ? `: ${first.label}${first.slide ? ` (слайд ${first.slide})` : ""}` : ""}. Исправьте слайд и сохраните пост ещё раз.`);
  }
  // M1-9: a text that fails the marketing linter (a promise of cure, a block word; for Polar an unconfirmed warning) never goes out.
  await (await import("./marketing/creative/post-lint")).assertPostLint(post);
  // «в слот» keeps the time the owner planned for this post when it is still ahead; only without one the next free slot is taken
  const planned = post.scheduledAt && post.scheduledAt.getTime() > Date.now() + 60_000 ? post.scheduledAt : null;
  const at = when === "now" ? new Date() : when === "slot" ? planned ?? await nextSlot(post.format, new Date(), post.business) : when;
  const problem = scheduleProblem(at);
  if (problem) throw new UserError(problem, 400);
  // a chosen time follows the same minimum as every screen (schedule-min.ts); «now» and «slot» are not a chosen time
  if (when instanceof Date && at.getTime() < Date.now() + SCHEDULE_MIN_LEAD_MS - 60_000) throw new UserError(`Выберите время минимум через ${SCHEDULE_MIN_LEAD_MIN} минут от сейчас или «Выложить сейчас».`, 400);
  const future = at.getTime() > Date.now() + 60_000;
  const wanted = opts.channels?.length ? opts.channels : await defaultChannels(post, opts.format);
  // Stage 2 (owner 13.12): a story that needs a sticker never goes through the Instagram API — it waits as a manual package with a Telegram reminder
  const channels = post.storySticker ? stickerChannels(wanted) : wanted;
  // Deliveries first (idempotent, under a lock on the post): if every target is blocked (already published, unknown outcome) we stop here.
  const plan = await ensureDeliveries(postId, { channels, format: opts.format, at, approvalId: opts.approvalId ?? null });
  if (!plan.created.length && !plan.updated.length) throw new UserError(plan.blocked[0]?.reason ?? "Нечего публиковать: каналы не выбраны.", 409);
  await update(postId, { status: future ? "scheduled" : "approved", scheduledAt: at, error: null, ...(opts.userId ? { approvedBy: opts.userId } : {}) });
  await withTx((tx) => emit(tx, "post.approved", {
    data: { postId, version: post.currentVersion, channels, format: opts.format ?? (post.format === "story" || (post.format === "carousel" && post.carouselOptions?.format === "9:16") ? "story" : "feed"), when: at.toISOString() },
    entity: { type: "post", id: postId }, business: post.business, actor: userActor(opts.userId),
    dedupeKey: `post.approved:${postId}:${postFingerprint(post)}:${at.getTime()}:${channels.join(",")}`,
  }));
  await enqueue(Q.publishPost, { postId }, { startAfter: future ? at : undefined, singletonKey: `publish:${postId}:${at.toISOString()}` });
  await logEvent(postId, future ? "scheduled" : "approved", `${at.toISOString()} · ${[...plan.created, ...plan.updated].length} публикац.`, actor);
  await closePostApproval(postId, "approved", { name: actor, via: /telegram|tg/i.test(actor) ? "telegram" : "web" });
  // Package C: an approval is a «хорошо» signal for the brand's design lessons (never blocks the approval).
  if (post.currentVersion > 0) await import("./content/editor/signals").then((m) => m.recordApproval(postId, opts.userId ?? null)).catch(() => undefined);
  return { at, future, deliveries: [...plan.created, ...plan.updated].length, blocked: plan.blocked };
}

/** A story with a sticker: its Instagram target becomes the manual package (the reminder brings the files at the time). */
export const stickerChannels = (channels: readonly string[]): string[] => [...new Set(channels.map((c) => (c === "instagram" ? "manual:instagram" : c)))];

export async function rejectPost(postId: string, actor = "owner") {
  // Atomic: a post that is going out right now (or is out) cannot be «rejected» — that would only hide a live publication.
  const [row] = await db().update(schema.posts).set({ status: "rejected", updatedAt: new Date() })
    .where(and(eq(schema.posts.id, postId), sql`${schema.posts.status} not in ('publishing', 'published')`)).returning({ id: schema.posts.id });
  if (!row) {
    const cur = await getPost(postId);
    throw new UserError(cur.status === "published" ? "Пост уже опубликован — отклонить его нельзя." : "Пост сейчас публикуется — отклонить его нельзя. Дождитесь результата.", 409);
  }
  await cancelQueued(postId, "Пост отклонён");
  await cancelPublishJobs(postId);
  await logEvent(postId, "rejected", "", actor);
  await closePostApproval(postId, "rejected", { name: actor, via: /telegram|tg/i.test(actor) ? "telegram" : "web" });
}

/** A live post moves to a moment at least this far ahead (the approver's calendar move); anything closer is «now», not a plan. */
export const RESCHEDULE_MIN_MS = SCHEDULE_MIN_LEAD_MS;

/**
 * Move an approved/scheduled post to a new moment in ONE step: the same post, the same channels, format and approval, only the time changes.
 * Everything is checked on the server (status, nothing started, the moment ≥ 10 minutes ahead) and written in one transaction;
 * on any failure the post stays exactly as it was. Replaces the calendar's old «unschedule, then approve again».
 */
export async function reschedulePost(postId: string, at: Date, actor = "owner", now = new Date()) {
  if (!Number.isFinite(at.getTime())) throw new UserError("Неверное время.", 400);
  if (at.getTime() < now.getTime() + RESCHEDULE_MIN_MS) throw new UserError(`Выберите время минимум через ${SCHEDULE_MIN_LEAD_MIN} минут от сейчас.`, 400);
  const problem = scheduleProblem(at);
  if (problem) throw new UserError(problem, 400);
  const D = schema.publicationDeliveries;
  const before = await withTx(async (tx) => {
    const [post] = await tx.select().from(schema.posts).where(eq(schema.posts.id, postId)).for("update");
    if (!post) throw new UserError("Пост не найден.", 409);
    if (!["approved", "scheduled"].includes(post.status)) throw new UserError(`Пост не в расписании (статус «${STATUS_LABEL[post.status]}»).`, 409);
    const rows = await tx.select().from(D).where(and(eq(D.postId, postId), sql`${D.status} <> 'cancelled'`));
    if (!rows.length) throw new UserError("У поста нет публикаций в очереди.", 409);
    if (rows.some((r) => r.status !== "queued")) throw new UserError("Публикация уже началась или завершилась: время не изменить.", 409);
    await tx.update(D).set({ scheduledAt: at }).where(and(eq(D.postId, postId), eq(D.status, "queued")));
    await tx.update(schema.posts).set({ status: "scheduled", scheduledAt: at, error: null, updatedAt: new Date() }).where(eq(schema.posts.id, postId));
    return { status: post.status, scheduledAt: post.scheduledAt, deliveryIds: rows.map((r) => r.id), n: rows.length };
  });
  try {
    await cancelPublishJobs(postId);
    await enqueue(Q.publishPost, { postId }, { startAfter: at, singletonKey: `publish:${postId}:${at.toISOString()}` });
  } catch (e) {
    // the new job did not go in: put the old time back, but only if the post is still where this move left it (nobody changed it meanwhile)
    const [back] = await db().update(schema.posts).set({ status: before.status, scheduledAt: before.scheduledAt, updatedAt: new Date() })
      .where(and(eq(schema.posts.id, postId), inArray(schema.posts.status, ["approved", "scheduled"]), eq(schema.posts.scheduledAt, at))).returning({ id: schema.posts.id });
    if (back) {
      await db().update(D).set({ scheduledAt: before.scheduledAt }).where(and(inArray(D.id, before.deliveryIds), eq(D.status, "queued"), eq(D.scheduledAt, at)));
      if (before.scheduledAt) await enqueue(Q.publishPost, { postId }, { startAfter: before.scheduledAt, singletonKey: `publish:${postId}:${before.scheduledAt.toISOString()}` }).catch(() => undefined);
    }
    throw e;
  }
  await logEvent(postId, "rescheduled", `${at.toISOString()} · ${before.n} публикац.`, actor);
  return { at, deliveries: before.n };
}

/**
 * «Снять с расписания»: an approved/scheduled post goes back to «Готов» with its planned time kept; the queued publications and the
 * delayed job are cancelled and the post asks for a decision again. Not possible once the publication has started.
 */
export async function unschedulePost(postId: string, actor = "owner") {
  const [row] = await db().update(schema.posts).set({ status: "ready", error: null, updatedAt: new Date() })
    .where(and(eq(schema.posts.id, postId), inArray(schema.posts.status, ["approved", "scheduled"]))).returning({ id: schema.posts.id });
  if (!row) {
    const cur = await getPost(postId);
    if (cur.status === "published") throw new UserError("Пост уже опубликован — снять его с расписания нельзя.", 409);
    if (cur.status === "publishing") throw new UserError("Пост сейчас публикуется — снять его с расписания нельзя. Дождитесь результата.", 409);
    throw new UserError(`Пост не в расписании (статус «${STATUS_LABEL[cur.status]}»).`, 409);
  }
  await cancelQueued(postId, "Снят с расписания");
  await cancelPublishJobs(postId);
  await logEvent(postId, "unscheduled", "Снят с расписания", actor);
  await ensurePostApproval(postId); // the decision is open again (the old one was closed by the approval)
}

// ------------------------------------------------------------------ publish

export async function publishPost(postId: string, opts: { finalAttempt?: boolean } = {}): Promise<void> {
  const post = await getPost(postId);
  if (post.status === "published") return;
  if (!["approved", "scheduled"].includes(post.status)) {
    await logEvent(postId, "skip_publish", `статус ${post.status}`);
    return;
  }
  // Job may fire early if the post was rescheduled later — respect the latest time.
  if (post.scheduledAt && post.scheduledAt.getTime() > Date.now() + 90_000) {
    await logEvent(postId, "skip_publish", "перенесён на более позднее время");
    return;
  }
  // Atomic claim: only one runner may move approved/scheduled → publishing.
  const [claimed] = await db().update(schema.posts)
    .set({ status: "publishing", attempts: sql`${schema.posts.attempts} + 1`, updatedAt: new Date() })
    .where(and(eq(schema.posts.id, postId), inArray(schema.posts.status, ["approved", "scheduled"])))
    .returning({ id: schema.posts.id });
  if (!claimed) { await logEvent(postId, "skip_publish", "уже публикуется другим процессом"); return; }

  // The work is done per delivery (package E): idempotent rows, claims, UNKNOWN without auto-retry, limits, rights re-check.
  let res: Awaited<ReturnType<typeof publishPostDeliveries>>;
  try {
    res = await publishPostDeliveries(postId, opts);
  } catch (err) {
    // Not a network outcome (database, bug): put the post back so that nothing stays «Публикуется» forever.
    await update(postId, { status: "approved", error: (err as Error).message.slice(0, 500) }).catch(() => undefined);
    throw err;
  }
  await settlePostStatus(postId);
  // a story with a sticker: its manual package is due — the Telegram reminder with the files, the link and «Выложил» (once per time)
  if (post.storySticker) await import("./content/series/sticker").then((m) => m.remindStickerStory(postId)).catch((e) => console.error("[sticker]", e));
  if (res.failures.length) await notifyFailure(postId, `Публикация не удалась: ${res.failures.join("; ")}`);
  if (res.retryError) throw res.retryError; // pg-boss retries with backoff; only «certainly not published» errors get here
}

export async function notifyFailure(postId: string, text: string) {
  try {
    const post = await getPost(postId);
    const chat = post.telegramChatId ?? env().TELEGRAM_ALLOWED_CHAT_IDS.split(",")[0]?.trim();
    if (chat && env().TELEGRAM_BOT_TOKEN) {
      await tgm.sendText(chat, `⚠️ ${tgm.escapeHtml(text)}`, [[{ text: "🖥 Открыть", url: `${env().APP_URL}/content/posts/${postId}` }]]);
    }
  } catch (e) {
    console.error("[notify]", e);
  }
}

// ------------------------------------------------------------------ queries for UI

export async function upcoming(days = 14) {
  const now = new Date();
  const until = new Date(now.getTime() + days * 86_400_000);
  return db().select().from(schema.posts)
    .where(and(inArray(schema.posts.status, ["scheduled", "approved"]), livePost(), gte(schema.posts.scheduledAt, now), lte(schema.posts.scheduledAt, until)))
    .orderBy(schema.posts.scheduledAt);
}
