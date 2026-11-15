import { and, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { fromZonedTime, toZonedTime, formatInTimeZone } from "date-fns-tz";
import { db, schema } from "./db";
import { env } from "./env";
import { enqueue, Q } from "./queue";
import { DEFAULT_BRAND, HOMESTORY_BRAND } from "./brand-defaults";
import { generatePost, fallbackGenerated } from "./ai";
import { renderFrame } from "./render";
import { processReel, frameFromBuffer } from "./video";
import { getAssets, assetBuffer, getAsset } from "./assets";
import { newKey, putObject, publicUrl } from "./storage";
import * as ig from "./instagram";
import * as tgm from "./telegram";
import { templateById } from "@/templates";
import type { Brand, Business, Frame, Post, Lang, VideoOptions } from "./db/schema";
import { ensurePostApproval, closePostApproval } from "./approvals/posts";

// ------------------------------------------------------------------ brand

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

export const FORMAT_LABEL: Record<Post["format"], string> = { story: "Сторис", post: "Пост", carousel: "Карусель", reel: "Reels" };
export const STATUS_LABEL: Record<Post["status"], string> = {
  draft: "Черновик", generating: "Генерация", ready: "Готов", pending_approval: "На согласовании", approved: "Одобрен",
  scheduled: "Запланирован", publishing: "Публикуется", published: "Опубликован", failed: "Ошибка", rejected: "Отклонён",
};

// ------------------------------------------------------------------ create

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
};

export async function createPost(input: CreatePostInput): Promise<Post> {
  const business = input.business ?? "polar";
  const brand = await getBrand(business);
  const [p] = await db().insert(schema.posts).values({
    business,
    format: input.format,
    language: input.language ?? brand.defaultLanguages[0] ?? "lv",
    brief: input.brief ?? "",
    sourceAssetIds: input.assetIds ?? [],
    createdBy: input.userId ?? null,
    telegramChatId: input.telegramChatId ?? null,
    hypothesisId: input.hypothesisId ?? null,
    videoOptions: input.format === "reel" ? { removeSilence: true, maxDurationSec: 90, captions: false, endCard: true } : null,
    status: input.autoGenerate === false ? "draft" : "generating",
    scheduledAt: input.scheduledAt ?? null,
  }).returning();
  await logEvent(p.id, "created", `${FORMAT_LABEL[p.format]}, материалов: ${p.sourceAssetIds.length}`, input.userId ?? "system");
  if (input.autoGenerate !== false) await enqueue(Q.generatePost, { postId: p.id });
  return p;
}

// ------------------------------------------------------------------ generate (AI)

/** Statuses in which content must not be regenerated/re-rendered (would clobber a scheduled/published post). */
export const LOCKED_STATUSES = ["scheduled", "publishing", "published"] as const;
export function isLocked(status: string) { return (LOCKED_STATUSES as readonly string[]).includes(status); }

export async function runGenerate(postId: string, instruction?: string | null) {
  const current = await getPost(postId);
  if (isLocked(current.status)) { await logEvent(postId, "skip_generate", `статус ${current.status}`); return; }
  const post = await update(postId, { status: "generating", error: null });
  try {
    const brand = await getBrand(post.business);
    const assets = await getAssets(post.sourceAssetIds);
    const imgs = assets.filter((a) => a.kind === "image").slice(0, 2);
    const images = await Promise.all(imgs.map((a) => assetBuffer(a)));
    const assetMeta = assets.map((a, i) => ({ index: i, kind: a.kind, description: a.description, transcript: a.transcript }));
    const g = !env().ANTHROPIC_API_KEY
      ? fallbackGenerated(post.format, assetMeta, post.brief, brand.ctas[post.language])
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
    const frames: Frame[] = g.frames.map((f) => ({
      template: f.template,
      assetId: f.assetIndex !== null && f.assetIndex !== undefined ? assets[f.assetIndex]?.id ?? null : null,
      fields: f.fields,
    }));
    const videoOptions: VideoOptions | null = post.format === "reel"
      ? { ...(post.videoOptions ?? { removeSilence: true, maxDurationSec: 90, captions: false, endCard: true }), coverTitle: g.coverTitle }
      : post.videoOptions;
    await update(postId, { frames, caption: g.caption, hashtags: g.hashtags, pillar: g.pillar, videoOptions });
    await logEvent(postId, instruction ? "regenerated" : "generated", env().ANTHROPIC_API_KEY ? g.rationale ?? "" : "AI не подключён — заполни тексты вручную");
    await runRender(postId);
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

/** Render all frames (and process video for reels / video stories). */
export async function runRender(postId: string, opts: { sendPreview?: boolean } = {}) {
  const post = await getPost(postId);
  if (isLocked(post.status)) { await logEvent(postId, "skip_render", `статус ${post.status}`); return; }
  const brand = await getBrand(post.business);
  const logo = brand.logoAssetId ? await getAsset(brand.logoAssetId).then((a) => (a ? assetBuffer(a) : null)) : null;
  const outputs: string[] = [];
  let coverAssetId: string | null = null;

  if (post.format === "reel") {
    const sources = await getAssets(post.sourceAssetIds);
    const video = sources.find((a) => a.kind === "video");
    if (!video) throw new Error("Для Reels нужно видео");
    const raw = await assetBuffer(video);
    const vo = post.videoOptions ?? { removeSilence: true, maxDurationSec: 90, captions: false, endCard: true };
    const endFrame = post.frames.find((f) => f.template === "reel_endcard");
    const endCard = vo.endCard
      ? (await renderFrame({ templateId: "reel_endcard", fields: endFrame?.fields ?? { title: brand.name, cta: brand.ctas[post.language] }, brand, logo, lang: post.language })).jpeg
      : null;
    const res = await processReel(raw, { removeSilence: vo.removeSilence, maxDurationSec: vo.maxDurationSec, endCardJpeg: endCard });
    const out = await saveRendered(res.mp4, "video/mp4", "mp4", 1080, 1920, res.duration);
    outputs.push(out.id);
    const coverFrame = post.frames.find((f) => f.template === "reel_cover");
    const coverJpeg = (await renderFrame({
      templateId: "reel_cover", fields: coverFrame?.fields ?? { title: vo.coverTitle ?? "" }, photo: res.cover, brand, logo, lang: post.language,
    })).jpeg;
    coverAssetId = (await saveRendered(coverJpeg, "image/jpeg", "jpg", 1080, 1920)).id;
  } else {
    const total = post.frames.length;
    for (let i = 0; i < post.frames.length; i++) {
      const f = post.frames[i];
      const t = templateById[f.template];
      if (!t) continue;
      const photoAsset = f.assetId ? await getAsset(f.assetId) : null;
      let photo: Buffer | null = null;
      if (photoAsset) photo = photoAsset.kind === "video" ? await frameFromBuffer(await assetBuffer(photoAsset)) : await assetBuffer(photoAsset);
      const { jpeg, width, height } = await renderFrame({ templateId: f.template, fields: f.fields, photo, brand, logo, index: i + 1, total, lang: post.language });
      outputs.push((await saveRendered(jpeg, "image/jpeg", "jpg", width, height)).id);
    }
    // Video stories: each source video → vertical clip ≤ 59 s.
    if (post.format === "story") {
      for (const v of (await getAssets(post.sourceAssetIds)).filter((a) => a.kind === "video")) {
        const res = await processReel(await assetBuffer(v), { removeSilence: false, maxDurationSec: 59, endCardJpeg: null });
        outputs.push((await saveRendered(res.mp4, "video/mp4", "mp4", 1080, 1920, res.duration)).id);
      }
    }
  }

  if (!outputs.length) throw new Error("Нечего публиковать: нет кадров");
  await update(postId, { outputAssetIds: outputs, coverAssetId, status: "ready" });
  await ensurePostApproval(postId); // 2B: «Решения» → kind post.publish
  await logEvent(postId, "rendered", `Файлов: ${outputs.length}`);
  if (opts.sendPreview !== false && post.telegramChatId) await sendPreview(postId, post.telegramChatId);
}

// ------------------------------------------------------------------ approval (Telegram)

export function approvalKeyboard(postId: string): tgm.Keyboard {
  return [
    [{ text: "✅ Опубликовать сейчас", callback_data: `pub:${postId}` }, { text: "🕒 В ближайший слот", callback_data: `slot:${postId}` }],
    [{ text: "✏️ Исправить", callback_data: `edit:${postId}` }, { text: "🔁 Другой вариант", callback_data: `regen:${postId}` }],
    [{ text: "❌ Отклонить", callback_data: `rej:${postId}` }, { text: "🖥 Открыть", url: `${env().APP_URL}/content/posts/${postId}` }],
  ];
}

export async function sendPreview(postId: string, chatId: string) {
  const post = await getPost(postId);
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
  const msg = await tgm.sendText(chatId, text, approvalKeyboard(postId));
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
    .where(and(inArray(schema.posts.status, ["scheduled", "approved"]), gte(schema.posts.scheduledAt, from), eq(schema.posts.business, business)));
  const takenSet = new Set(taken.map((t) => t.at?.toISOString()));
  const local = toZonedTime(from, tz);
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
      .sort((a, b) => a.getTime() - b.getTime());
    if (candidates.length) return candidates[0];
  }
  return new Date(from.getTime() + 60 * 60_000);
}

export async function approvePost(postId: string, when: "now" | "slot" | Date, actor = "owner") {
  const post = await getPost(postId);
  if (!["ready", "pending_approval", "failed", "approved", "scheduled"].includes(post.status)) {
    throw new Error(`Нельзя одобрить пост в статусе «${STATUS_LABEL[post.status]}»`);
  }
  if (!post.outputAssetIds.length) throw new Error("Пост ещё не отрендерен");
  const at = when === "now" ? new Date() : when === "slot" ? await nextSlot(post.format, new Date(), post.business) : when;
  const future = at.getTime() > Date.now() + 60_000;
  await update(postId, { status: future ? "scheduled" : "approved", scheduledAt: at, error: null });
  await enqueue(Q.publishPost, { postId }, { startAfter: future ? at : undefined, singletonKey: `publish:${postId}:${at.toISOString()}` });
  await logEvent(postId, future ? "scheduled" : "approved", at.toISOString(), actor);
  await closePostApproval(postId, "approved", { name: actor, via: /telegram|tg/i.test(actor) ? "telegram" : "web" });
  return { at, future };
}

export async function rejectPost(postId: string, actor = "owner") {
  await update(postId, { status: "rejected" });
  await logEvent(postId, "rejected", "", actor);
  await closePostApproval(postId, "rejected", { name: actor, via: /telegram|tg/i.test(actor) ? "telegram" : "web" });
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

  const mediaIds: string[] = [...post.igMediaIds]; // ids already published on a previous attempt
  try {
    const conn = await ig.getConnection();
    if (!conn) throw new ig.IgError("Instagram не подключён — зайди в Настройки → Интеграции.", undefined, undefined, false);
    const outs = await getAssets(post.outputAssetIds);
    const caption = [post.caption.trim(), post.hashtags.join(" ")].filter(Boolean).join("\n\n").slice(0, 2200);
    const urls = await Promise.all(outs.map((a) => publicUrl(a.storageKey)));
    const alreadyDone = post.format !== "story" && mediaIds.length > 0; // published before a later step failed

    if (alreadyDone) {
      // nothing to publish — just finalise below
    } else if (post.format === "story") {
      for (let i = mediaIds.length; i < outs.length; i++) {
        const c = await ig.createContainer(conn, { kind: outs[i].kind === "video" ? "video" : "image", url: urls[i], story: true });
        await ig.waitForContainer(conn, c);
        mediaIds.push(await ig.publishContainer(conn, c));
        await update(postId, { igMediaIds: mediaIds });
      }
    } else if (post.format === "post") {
      const c = await ig.createContainer(conn, { kind: "image", url: urls[0] }, caption);
      await ig.waitForContainer(conn, c);
      mediaIds.push(await ig.publishContainer(conn, c));
      await update(postId, { igMediaIds: mediaIds });
    } else if (post.format === "carousel") {
      const children: string[] = [];
      for (let i = 0; i < Math.min(outs.length, 10); i++) {
        children.push(await ig.createContainer(conn, { kind: outs[i].kind === "video" ? "video" : "image", url: urls[i], carouselItem: true }));
      }
      await Promise.all(children.map((ch) => ig.waitForContainer(conn, ch)));
      const parent = await ig.createCarousel(conn, children, caption);
      await ig.waitForContainer(conn, parent);
      mediaIds.push(await ig.publishContainer(conn, parent));
      await update(postId, { igMediaIds: mediaIds });
    } else {
      const cover = post.coverAssetId ? await getAsset(post.coverAssetId) : null;
      const c = await ig.createContainer(conn, {
        kind: "video", url: urls[0], reel: true, shareToFeed: true, coverUrl: cover ? await publicUrl(cover.storageKey) : undefined,
      }, caption);
      await ig.waitForContainer(conn, c, { timeoutMs: 15 * 60_000 });
      mediaIds.push(await ig.publishContainer(conn, c));
      await update(postId, { igMediaIds: mediaIds });
    }
    const permalink = post.format === "story" ? null : await ig.getPermalink(conn, mediaIds[mediaIds.length - 1]).catch(() => null);
    await update(postId, { status: "published", publishedAt: new Date(), igMediaIds: mediaIds, igPermalink: permalink, error: null });
    await logEvent(postId, "published", permalink ?? mediaIds.join(","));
    if (post.telegramChatId) {
      await tgm.sendText(post.telegramChatId, `✅ ${FORMAT_LABEL[post.format]} опубликован${permalink ? `: ${permalink}` : ""}`).catch(() => undefined);
    }
  } catch (err) {
    const e = err as Error;
    const transient = e instanceof ig.IgError ? e.transient : true;
    const giveUp = !transient || opts.finalAttempt;
    await update(postId, { status: giveUp ? "failed" : "approved", error: e.message, igMediaIds: mediaIds }).catch(() => undefined);
    await logEvent(postId, "publish_error", e.message).catch(() => undefined);
    if (giveUp) {
      await notifyFailure(postId, `Публикация не удалась: ${e.message}`);
      return;
    }
    throw err; // pg-boss retries with backoff
  }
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
    .where(and(inArray(schema.posts.status, ["scheduled", "approved"]), gte(schema.posts.scheduledAt, now), lte(schema.posts.scheduledAt, until)))
    .orderBy(schema.posts.scheduledAt);
}
