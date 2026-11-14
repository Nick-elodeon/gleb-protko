import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { enqueue, Q } from "@/lib/queue";
import { approvePost, rejectPost, getPost, logEvent, sendPreview, isLocked } from "@/lib/posts";
import { env } from "@/lib/env";

type Ctx = { params: Promise<{ id: string }> };

const Patch = z.object({
  frames: z.array(z.object({ template: z.string(), assetId: z.string().uuid().nullish(), fields: z.record(z.string(), z.string()) })).max(10).optional(),
  caption: z.string().max(2200).optional(),
  hashtags: z.array(z.string().max(60)).max(30).optional(),
  language: z.enum(["lv", "ru", "en"]).optional(),
  videoOptions: z.object({ removeSilence: z.boolean(), maxDurationSec: z.number().int().min(5).max(900), captions: z.boolean(), endCard: z.boolean(), coverTitle: z.string().max(60).optional() }).optional(),
});

export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("editor");
  const { id } = await params;
  const body = Patch.parse(await req.json());
  const post = await getPost(id);
  const needsRender = Boolean(body.frames || body.videoOptions);
  if (["publishing", "published"].includes(post.status)) throw new HttpError(409, "Пост уже публикуется или опубликован");
  if (needsRender && isLocked(post.status)) throw new HttpError(409, "Пост запланирован — сначала отклони публикацию, потом правь кадры");
  await db().update(schema.posts).set({
    ...body,
    frames: body.frames?.map((f) => ({ ...f, assetId: f.assetId ?? null })),
    status: needsRender ? "generating" : post.status,
    updatedAt: new Date(),
  }).where(eq(schema.posts.id, id));
  await logEvent(id, "edited", Object.keys(body).join(", "), s.name || "web");
  if (needsRender) await enqueue(Q.renderPost, { postId: id });
  return json({ ok: true, rerender: needsRender });
});

const Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("approve"), when: z.union([z.literal("now"), z.literal("slot"), z.string().datetime({ offset: true })]) }),
  z.object({ action: z.literal("reject") }),
  z.object({ action: z.literal("regenerate"), instruction: z.string().max(2000).default("") }),
  z.object({ action: z.literal("render") }),
  z.object({ action: z.literal("send_preview") }),
  /** stop a stuck/finished generation and edit by hand */
  z.object({ action: z.literal("to_draft") }),
  /** manual mode: the post was published by hand in Instagram */
  z.object({ action: z.literal("mark_published"), url: z.string().url().max(500).optional().or(z.literal("")) }),
]);

export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("editor");
  const { id } = await params;
  const a = Action.parse(await req.json());
  const actor = s.name || "web";
  switch (a.action) {
    case "approve": {
      if (s.role === "viewer") throw new HttpError(403, "Нет прав");
      const when = a.when === "now" || a.when === "slot" ? a.when : new Date(a.when);
      const r = await approvePost(id, when, actor);
      return json({ ok: true, at: r.at, future: r.future });
    }
    case "reject":
      await rejectPost(id, actor);
      return json({ ok: true });
    case "regenerate": {
      const cur = await getPost(id);
      if (isLocked(cur.status)) throw new HttpError(409, "Пост запланирован или опубликован — сначала отклони публикацию");
      await db().update(schema.posts).set({ status: "generating", updatedAt: new Date() }).where(eq(schema.posts.id, id));
      await enqueue(Q.generatePost, { postId: id, instruction: a.instruction || "Сделай другой вариант." });
      return json({ ok: true });
    }
    case "render": {
      const cur = await getPost(id);
      if (isLocked(cur.status)) throw new HttpError(409, "Пост запланирован или опубликован — сначала отклони публикацию");
      await db().update(schema.posts).set({ status: "generating", updatedAt: new Date() }).where(eq(schema.posts.id, id));
      await enqueue(Q.renderPost, { postId: id });
      return json({ ok: true });
    }
    case "to_draft": {
      const cur = await getPost(id);
      if (isLocked(cur.status)) throw new HttpError(409, "Пост запланирован или опубликован — сначала отклони публикацию");
      await db().update(schema.posts).set({ status: "draft", error: null, updatedAt: new Date() }).where(eq(schema.posts.id, id));
      await logEvent(id, "edited", "Генерация остановлена, правка вручную", actor);
      return json({ ok: true });
    }
    case "mark_published": {
      const cur = await getPost(id);
      if (cur.status === "published") throw new HttpError(409, "Пост уже отмечен как опубликованный");
      if (cur.status === "publishing") throw new HttpError(409, "Пост сейчас публикуется автоматически: дождитесь результата");
      await db().update(schema.posts).set({ status: "published", publishedAt: new Date(), igPermalink: a.url || cur.igPermalink, error: null, updatedAt: new Date() }).where(eq(schema.posts.id, id));
      await logEvent(id, "published", "Опубликован вручную" + (a.url ? `: ${a.url}` : ""), actor);
      return json({ ok: true });
    }
    case "send_preview": {
      const chat = env().TELEGRAM_ALLOWED_CHAT_IDS.split(",")[0]?.trim();
      if (!chat || !env().TELEGRAM_BOT_TOKEN) throw new HttpError(400, "Telegram не подключён");
      await sendPreview(id, chat);
      return json({ ok: true });
    }
  }
});

export const DELETE = route(async (_req: Request, { params }: Ctx) => {
  await requireSession("editor");
  const { id } = await params;
  const post = await getPost(id);
  if (["publishing", "published", "scheduled"].includes(post.status)) throw new HttpError(409, "Сначала отмени публикацию");
  await db().delete(schema.posts).where(eq(schema.posts.id, id));
  return json({ ok: true });
});
