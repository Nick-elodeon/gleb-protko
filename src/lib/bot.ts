import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "./db";
import { env } from "./env";
import { enqueue, Q } from "./queue";
import * as tgm from "./telegram";
import { ingestBuffer } from "./assets";
import { transcribe } from "./stt";
import { createPost, approvePost, rejectPost, logEvent, FORMAT_LABEL, getPost, isLocked } from "./posts";
import { runAssistant, userForChat } from "./assistant";
import { weeklyReport } from "./reports";
import { formatInTimeZone } from "date-fns-tz";

type TgFile = { file_id: string; file_size?: number; mime_type?: string; file_name?: string };
type TgMessage = {
  message_id: number; chat: { id: number }; from?: { first_name?: string };
  text?: string; caption?: string; media_group_id?: string;
  photo?: TgFile[]; video?: TgFile; document?: TgFile; voice?: TgFile; audio?: TgFile; video_note?: TgFile;
};
export type TgUpdate = {
  update_id: number;
  message?: TgMessage;
  callback_query?: { id: string; data?: string; message?: { chat: { id: number }; message_id: number } };
};

const MAX_BOT_DOWNLOAD = 20 * 1024 * 1024;

async function session(chatId: string) {
  const [s] = await db().select().from(schema.telegramSessions).where(eq(schema.telegramSessions.chatId, chatId));
  if (s) return s;
  const [c] = await db().insert(schema.telegramSessions).values({ chatId }).onConflictDoNothing().returning();
  return c ?? (await db().select().from(schema.telegramSessions).where(eq(schema.telegramSessions.chatId, chatId)))[0];
}

async function saveSession(chatId: string, patch: Partial<typeof schema.telegramSessions.$inferInsert>) {
  await db().update(schema.telegramSessions).set({ ...patch, updatedAt: new Date() }).where(eq(schema.telegramSessions.chatId, chatId));
}

export function formatKeyboard(): tgm.Keyboard {
  return [
    [{ text: "🇱🇻 Сторис", callback_data: "fmt:story:lv" }, { text: "🇱🇻 Пост", callback_data: "fmt:post:lv" }, { text: "🇱🇻 Карусель", callback_data: "fmt:carousel:lv" }, { text: "🇱🇻 Reels", callback_data: "fmt:reel:lv" }],
    [{ text: "🇷🇺 Сторис", callback_data: "fmt:story:ru" }, { text: "🇷🇺 Пост", callback_data: "fmt:post:ru" }, { text: "🇷🇺 Карусель", callback_data: "fmt:carousel:ru" }, { text: "🇷🇺 Reels", callback_data: "fmt:reel:ru" }],
    [{ text: "🗑 Сбросить материалы", callback_data: "clear" }],
  ];
}

const HELP = [
  "<b>Gleb Protko: контент</b>",
  "• Пришли фото/видео (можно альбомом) и, по желанию, подпись — о чём контент. Потом выбери формат.",
  "• Голосовое без материалов — команда «Джарвису»: «сколько записей на этой неделе?», «сделай сторис из последних 3 фото про утренний лёд».",
  "• Видео больше 20 МБ загружай через сайт: /upload",
  "• /plan — что запланировано, /report — отчёт за неделю, /stats — цифры за 7 дней.",
].join("\n");

export async function handleUpdate(u: TgUpdate) {
  if (u.callback_query) return handleCallback(u.callback_query);
  const m = u.message;
  if (!m) return;
  const chatId = String(m.chat.id);
  if (m.text?.startsWith("/start")) {
    if (!tgm.allowedChat(chatId)) {
      await tgm.sendText(chatId, `Привет! Твой chat id: <code>${chatId}</code>.\nДобавь его в TELEGRAM_ALLOWED_CHAT_IDS, чтобы пользоваться ботом.`);
      return;
    }
    await tgm.sendText(chatId, HELP);
    return;
  }
  if (!tgm.allowedChat(chatId)) return; // silently ignore strangers
  const user = await userForChat(chatId);
  const s = await session(chatId);

  // ---- media
  const media: { file: TgFile; mime: string; name: string }[] = [];
  if (m.photo?.length) media.push({ file: m.photo[m.photo.length - 1], mime: "image/jpeg", name: "photo.jpg" });
  if (m.video) media.push({ file: m.video, mime: m.video.mime_type ?? "video/mp4", name: m.video.file_name ?? "video.mp4" });
  if (m.video_note) media.push({ file: m.video_note, mime: "video/mp4", name: "note.mp4" });
  if (m.document && /^(image|video)\//.test(m.document.mime_type ?? "")) {
    media.push({ file: m.document, mime: m.document.mime_type!, name: m.document.file_name ?? "file" });
  }
  if (media.length) {
    const ids: string[] = [];
    for (const md of media) {
      if ((md.file.file_size ?? 0) > MAX_BOT_DOWNLOAD) {
        await tgm.sendText(chatId, `Файл больше 20 МБ — Telegram не отдаёт такие боту. Загрузи его здесь: ${env().APP_URL}/content/studio`);
        continue;
      }
      try {
        const { buf } = await tgm.downloadFile(md.file.file_id);
        const a = await ingestBuffer({ buf, mime: md.mime, name: md.name, source: "telegram", userId: user?.id });
        await enqueue(Q.ingestAsset, { assetId: a.id });
        ids.push(a.id);
      } catch (e) {
        await tgm.sendText(chatId, `⚠️ ${tgm.escapeHtml((e as Error).message)}`);
      }
    }
    const brief = [s.pendingBrief, m.caption ?? ""].filter(Boolean).join("\n").trim();
    // Album items arrive as parallel updates: append atomically, and let exactly one of them claim the group prompt.
    const t = schema.telegramSessions;
    await db().update(t).set({
      pendingAssetIds: sql`${t.pendingAssetIds} || ${JSON.stringify(ids)}::jsonb`,
      ...(m.caption ? { pendingBrief: brief } : {}), editingPostId: null, updatedAt: new Date(),
    }).where(eq(t.chatId, chatId));
    let firstOfGroup = true;
    if (m.media_group_id) {
      const claimed = await db().update(t).set({ lastMediaGroupId: m.media_group_id })
        .where(and(eq(t.chatId, chatId), sql`${t.lastMediaGroupId} is distinct from ${m.media_group_id}`))
        .returning({ id: t.chatId });
      firstOfGroup = claimed.length > 0;
    } else {
      await db().update(t).set({ lastMediaGroupId: null }).where(eq(t.chatId, chatId));
    }
    if (ids.length && firstOfGroup) {
      await tgm.sendText(chatId, "Получил ✅ Можешь дописать или наговорить, о чём контент, и выбери формат:", formatKeyboard());
    }
    return;
  }

  // ---- voice → text
  let text = m.text?.trim() ?? "";
  const voice = m.voice ?? m.audio;
  if (voice) {
    if ((voice.file_size ?? 0) > MAX_BOT_DOWNLOAD) { await tgm.sendText(chatId, "Голосовое слишком длинное."); return; }
    const { buf, path } = await tgm.downloadFile(voice.file_id);
    const t = await transcribe(buf, path.split("/").pop() ?? "voice.ogg", voice.mime_type ?? "audio/ogg").catch((e) => {
      console.error(e); return null;
    });
    if (!t) { await tgm.sendText(chatId, "Не смог распознать голосовое (STT не настроен). Напиши текстом."); return; }
    text = t;
    await tgm.sendText(chatId, `🎙 <i>${tgm.escapeHtml(t.slice(0, 500))}</i>`);
  }
  if (!text) return;

  // ---- commands
  if (text === "/help") return void await tgm.sendText(chatId, HELP);
  if (text === "/upload") return void await tgm.sendText(chatId, `Загрузка больших файлов: ${env().APP_URL}/content/studio`);
  if (text === "/report") { await tgm.sendText(chatId, "Собираю отчёт…"); await weeklyReport({ send: true }); return; }
  if (text === "/plan" || text === "/stats") {
    const answer = await runAssistant(text === "/plan" ? "Что запланировано на 7 дней?" : "Цифры за последние 7 дней", { chatId, userId: user?.id });
    return void await tgm.sendText(chatId, tgm.escapeHtml(answer));
  }

  // ---- edit instruction for a post in review
  if (s.editingPostId) {
    const postId = s.editingPostId;
    await saveSession(chatId, { editingPostId: null });
    await logEvent(postId, "edit_requested", text, "telegram");
    await enqueue(Q.generatePost, { postId, instruction: text });
    return void await tgm.sendText(chatId, "Переделываю с учётом правок ✏️");
  }

  // ---- brief for pending materials
  if (s.pendingAssetIds.length) {
    await saveSession(chatId, { pendingBrief: [s.pendingBrief, text].filter(Boolean).join("\n") });
    return void await tgm.sendText(chatId, "Записал бриф. Выбери формат:", formatKeyboard());
  }

  // ---- otherwise: Jarvis
  if (!env().ANTHROPIC_API_KEY) return void await tgm.sendText(chatId, "AI не подключён (ANTHROPIC_API_KEY).");
  const answer = await runAssistant(text, { chatId, userId: user?.id });
  await tgm.sendText(chatId, tgm.escapeHtml(answer));
}

async function handleCallback(q: NonNullable<TgUpdate["callback_query"]>) {
  const chatId = String(q.message?.chat.id ?? "");
  if (!chatId || !tgm.allowedChat(chatId)) return void await tgm.answerCallback(q.id, "Нет доступа");
  const [action, a1, a2] = (q.data ?? "").split(":");
  const user = await userForChat(chatId);
  const actor = user?.name || "telegram";

  try {
    if (action === "clear") {
      await saveSession(chatId, { pendingAssetIds: [], pendingBrief: "", lastMediaGroupId: null });
      await tgm.answerCallback(q.id, "Сбросил");
      return;
    }
    if (action === "fmt") {
      const s = await session(chatId);
      const format = a1 as "story" | "post" | "carousel" | "reel";
      if (!s.pendingAssetIds.length && format === "reel") return void await tgm.answerCallback(q.id, "Для Reels пришли видео");
      const post = await createPost({ format, language: a2 as "lv" | "ru", brief: s.pendingBrief, assetIds: s.pendingAssetIds, userId: user?.id, telegramChatId: chatId });
      await saveSession(chatId, { pendingAssetIds: [], pendingBrief: "", lastMediaGroupId: null });
      await tgm.answerCallback(q.id, "Генерирую…");
      await tgm.sendText(chatId, `⏳ ${FORMAT_LABEL[post.format]} в работе. ${format === "reel" ? "Монтаж видео займёт 1–3 минуты." : "Превью будет через ~30 секунд."}`);
      return;
    }
    const postId = a1;
    if (!postId) return void await tgm.answerCallback(q.id);
    if (action === "pub" || action === "slot") {
      const r = await approvePost(postId, action === "pub" ? "now" : "slot", actor);
      await tgm.answerCallback(q.id, r.future ? "Запланировано" : "Публикую");
      if (q.message) await tgm.editKeyboard(chatId, q.message.message_id, null).catch(() => undefined);
      await tgm.sendText(chatId, r.future
        ? `🕒 Запланировано на ${formatInTimeZone(r.at, env().TZ_BUSINESS, "dd.MM HH:mm")}`
        : "🚀 Публикую…");
      return;
    }
    if (action === "edit") {
      await saveSession(chatId, { editingPostId: postId });
      await tgm.answerCallback(q.id);
      await tgm.sendText(chatId, "Напиши или наговори, что поправить (текст, заголовок, тон, другой шаблон…)");
      return;
    }
    if (action === "regen") {
      const p = await getPost(postId).catch(() => null);
      if (p && isLocked(p.status)) return void await tgm.answerCallback(q.id, "Пост уже запланирован или опубликован");
      await enqueue(Q.generatePost, { postId, instruction: "Сделай другой вариант: другой заход, другой хук, другие шаблоны." });
      await tgm.answerCallback(q.id, "Делаю другой вариант");
      return;
    }
    if (action === "rej") {
      await rejectPost(postId, actor);
      if (q.message) await tgm.editKeyboard(chatId, q.message.message_id, null).catch(() => undefined);
      await tgm.answerCallback(q.id, "Отклонено");
      return;
    }
    await tgm.answerCallback(q.id);
  } catch (e) {
    await tgm.answerCallback(q.id, "Ошибка").catch(() => undefined);
    await tgm.sendText(chatId, `⚠️ ${tgm.escapeHtml((e as Error).message)}`);
  }
}
