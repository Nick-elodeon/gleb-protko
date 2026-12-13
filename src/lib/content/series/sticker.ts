/**
 * Stories with an Instagram sticker (link, poll, question, music, location — owner 13.12): the Instagram API cannot put them, so such a story
 * is never sent through the API. It is approved as a manual package (`manual:instagram`, posts.ts `stickerChannels`); at its time the publish
 * job calls `remindStickerStory`: a Telegram message with the ready story files, the link and the note as copyable text and «✅ Выложил».
 * «Выложил» (Telegram `mpub:<postId>` or the post page «Отметить опубликованным») marks the manual package published — the usual manual path.
 * Marketing content only: nothing of a client's health goes into these messages.
 */
import { and, eq, inArray, like, lte, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { env } from "@/lib/env";
import * as tgm from "@/lib/telegram";
import { getAssets, assetBuffer } from "@/lib/assets";
import { logEvent } from "@/lib/posts";
import { markManualPublished } from "@/lib/content/publish/deliveries";
import { UserError } from "@/lib/crm/errors";

const D = () => schema.publicationDeliveries;
export const STICKER_REMINDER_EVENT = "sticker_reminder";
const EARLY_MS = 90_000;

/** Queued manual Instagram packages of the post that are due (their time has come). */
async function dueManual(postId: string, now: Date) {
  return db().select().from(D()).where(and(eq(D().postId, postId), eq(D().status, "queued"), like(D().channel, "manual:%"), lte(D().scheduledAt, new Date(now.getTime() + EARLY_MS))));
}

/** The text of the reminder (HTML for Telegram): what to add, the link to copy, the note. */
export function stickerReminderText(p: { storySticker: { link?: string; note?: string } | null; scheduledAt: Date | null }): string {
  const lines = ["📌 <b>Пора выложить сторис вручную</b>", "Instagram не даёт поставить стикер автоматически: выложите сторис из приложения и добавьте стикер."];
  if (p.storySticker?.link) lines.push("", "Ссылка (нажмите, чтобы скопировать):", `<code>${tgm.escapeHtml(p.storySticker.link)}</code>`);
  if (p.storySticker?.note) lines.push("", "Что добавить:", `<code>${tgm.escapeHtml(p.storySticker.note)}</code>`);
  lines.push("", "Когда выложите, нажмите «✅ Выложил».");
  return lines.join("\n");
}

/** Sends the reminder once per planned time; false when there is nothing due, it was sent already, or Telegram is not set up. */
export async function remindStickerStory(postId: string, now = new Date()): Promise<boolean> {
  const [post] = await db().select().from(schema.posts).where(eq(schema.posts.id, postId));
  if (!post?.storySticker || post.deletedAt) return false;
  const due = await dueManual(postId, now);
  if (!due.length) return false;
  const key = (post.scheduledAt ?? due[0].scheduledAt ?? now).toISOString();
  const [sent] = await db().select({ id: schema.postEvents.id }).from(schema.postEvents)
    .where(and(eq(schema.postEvents.postId, postId), eq(schema.postEvents.type, STICKER_REMINDER_EVENT), eq(schema.postEvents.message, key))).limit(1);
  if (sent) return false;
  const chat = post.telegramChatId ?? env().TELEGRAM_ALLOWED_CHAT_IDS.split(",")[0]?.trim();
  if (!chat || !env().TELEGRAM_BOT_TOKEN) { await logEvent(postId, "sticker_reminder_failed", "Telegram не подключён: выложите сторис вручную"); return false; }
  // the ready story frames (a 9:16 carousel keeps them in storyAssetIds); a file that cannot be read never stops the text
  try {
    const outs = await getAssets(post.storyAssetIds.length ? post.storyAssetIds : post.outputAssetIds);
    const images: Buffer[] = [];
    for (const a of outs) {
      const buf = await assetBuffer(a);
      if (a.kind === "video") await tgm.sendVideoBuffer(chat, buf); else images.push(buf);
    }
    if (images.length > 1) await tgm.sendAlbum(chat, images);
    else if (images.length === 1) await tgm.sendPhotoBuffer(chat, images[0]);
  } catch (e) {
    console.error("[sticker] media", e);
  }
  await tgm.sendText(chat, stickerReminderText(post), [[{ text: "✅ Выложил", callback_data: `mpub:${postId}` }, { text: "🖥 Открыть", url: `${env().APP_URL}/content/posts/${postId}` }]]);
  await logEvent(postId, STICKER_REMINDER_EVENT, key);
  return true;
}

/** «Выложил»: every queued manual package of the post is marked published (the post settles to «Опубликован»). */
export async function markStickerPublished(postId: string, by: { userId: string; name: string }): Promise<number> {
  const rows = await db().select().from(D()).where(and(eq(D().postId, postId), eq(D().status, "queued"), like(D().channel, "manual:%")));
  if (!rows.length) throw new UserError("Нечего отмечать: эта сторис уже отмечена или не ждёт ручной выкладки.", 409);
  for (const d of rows) await markManualPublished(d.id, {}, by);
  return rows.length;
}

/** Posts whose sticker story waits to be put out by hand: approved, manual package queued, its time has come. */
export async function waitingManual(postIds: readonly string[], now = new Date()): Promise<Set<string>> {
  if (!postIds.length) return new Set();
  const rows = await db().selectDistinct({ postId: D().postId }).from(D()).innerJoin(schema.posts, eq(schema.posts.id, D().postId))
    .where(and(inArray(D().postId, [...postIds]), eq(D().status, "queued"), like(D().channel, "manual:%"), lte(D().scheduledAt, now), sql`${schema.posts.storySticker} is not null`));
  return new Set(rows.map((r) => r.postId));
}
