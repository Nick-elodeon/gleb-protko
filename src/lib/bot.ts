import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "./db";
import { env } from "./env";
import { aiReady } from "./ai";
import { enqueue, Q } from "./queue";
import * as tgm from "./telegram";
import { intakeMedia, intakeText, hasPoolMedia, MATERIAL_TAG } from "./pool/tg-intake";
import { setBatchAnswers, type BatchPeople } from "./pool/collections";
import { transcribe } from "./stt";
import { warmStt } from "./stt-config";
import { integrationStatus } from "./env";
import { createPost, logEvent, FORMAT_LABEL, getPost, isLocked } from "./posts";
import { runAssistant, userForChat } from "./assistant";
import { weeklyReport } from "./reports";
import { formatInTimeZone } from "date-fns-tz";
import { sessionFromUser } from "./auth";
import { consumeLinkCode } from "./notify/link";
import { telegramTransport } from "./notify/telegram";
import { safeMessage } from "./content/publish/redact";
import { runNotificationAction, type NotificationAction } from "./decisions/actions";
import * as pult from "./tgpult";
import { localeOf, tr } from "./tgpult/strings";
import "./tgpult/wiring";
import { say as pultSay, row as pultRow, urlButton as pultUrl } from "./tgpult/io";
import { download as pultDownload } from "./tgpult/io";
import { MAX_BOT_DOWNLOAD, type TgMessage, type TgUpdate } from "./tgpult/types";
import * as groups from "./pool/tg-groups";

export type { TgUpdate } from "./tgpult/types";

async function session(chatId: string) {
  const [s] = await db().select().from(schema.telegramSessions).where(eq(schema.telegramSessions.chatId, chatId));
  if (s) return s;
  const [c] = await db().insert(schema.telegramSessions).values({ chatId }).onConflictDoNothing().returning();
  return c ?? (await db().select().from(schema.telegramSessions).where(eq(schema.telegramSessions.chatId, chatId)))[0];
}

async function saveSession(chatId: string, patch: Partial<typeof schema.telegramSessions.$inferInsert>) {
  await db().update(schema.telegramSessions).set({ ...patch, updatedAt: new Date() }).where(eq(schema.telegramSessions.chatId, chatId));
}

const helpText = () => [
  "<b>Gleb Protko: контент</b>",
  "• Пришлите фото или видео (можно альбомом) и, по желанию, подпись: о чём контент. Дальше всё в панели: Контент → Пул.",
  "• Голосовое без материалов — просьба помощнику: «сколько записей на этой неделе?», «сделай сторис из последних 3 фото про утренний лёд».",
  "• Фото лучше присылать «как файл»: качество останется исходным. Альбом считается одной съёмкой, подпись станет заметкой.",
  tgm.localApi() ? "• Видео до 2 ГБ принимаю прямо здесь." : "• Видео до 20 МБ (больше — после подключения своего Bot API сервера): /upload",
  "• Пересланное сохраняю в материалы с пометкой «права не подтверждены». Текст в материалы: «#материал …».",
  "• /stop — остановить всё сразу: ИИ, сообщения клиентам, рекламу и автопилот. Снять стоп можно только в панели, с кодом.",
  "• /journal — что ИИ и правила сделали за последние 3 дня; пока окно отмены открыто, там есть кнопка «Отменить».",
  "• Ответьте на карточку решения текстом или голосом: это комментарий, ИИ запомнит его.",
  "• /plan — что запланировано, /report — отчёт за неделю, /stats — цифры за 7 дней.",
  "• Задача одной строкой, текстом или голосом: «Анне: позвонить Иванову завтра до 12».",
  "• «Отпуск с 20 по 27, Анна до 100 €» — черновик паузы и делегата.",
].join("\n");

// ------------------------------------------------------------------ personal bot (wave 1C): link, notifications, replies

export const LINK_HINT = "Чтобы привязать аккаунт, откройте в панели Настройки → Профиль → «Привязать Telegram». Нажмите ссылку оттуда или пришлите сюда код из панели.";
/** Reply to a bare /start from a chat that is not linked yet: what to do, with a button to the settings. */
export const START_HINT = "Привет! Чтобы подключить уведомления, пришлите сюда код из панели (Настройки → Профиль → «Привязать Telegram») или нажмите «Открыть настройки».";
/** Reply when something went wrong with a button: what to do next. */
export const FAIL_TEXT = "Не получилось. Попробуйте ещё раз или откройте панель.";
/** Reply when a button is not for this person. */
export const NO_ACCESS_TEXT = "Эта кнопка вам недоступна. Откройте панель или попросите владельца открыть доступ.";
const BARE_CODE = /^[A-Za-z0-9]{6,12}$/;
const STAFF_HELP = [
  "<b>Gleb Protko</b>",
  "Сюда приходят ваши назначения, упоминания и задачи на проверку.",
  "• Кнопки под уведомлением: «Готово», «Завтра», «Принять», «✓ Видел».",
  "• Ответьте на уведомление текстом — ответ станет комментарием в карточке.",
  "• Задача одной строкой, текстом или голосом: «Позвонить Иванову завтра до 12». Фото или файл — выберите, к чему прикрепить.",
].join("\n");

const tgAnswer = (id: string, text?: string) => telegramTransport()?.answer(id, text) ?? Promise.resolve();

async function say(chatId: string, html: string, keyboard?: tgm.Keyboard) {
  const t = telegramTransport();
  if (t) await t.send(chatId, html, keyboard).catch((e) => console.error("[bot]", (e as Error).message));
}

/** Active user linked to this chat (null for strangers and deactivated users). */
async function linkedUser(chatId: string) {
  const u = await userForChat(chatId);
  return u && u.active ? u : null;
}

/** `/start <code>` from Profile. */
async function linkChat(chatId: string, code: string) {
  const r = await consumeLinkCode(code, chatId);
  if (r.status === "ok") return say(chatId, `Готово, ${tgm.escapeHtml(r.name || "коллега")}: Telegram привязан ✅\n${STAFF_HELP}`, pult.menuKeyboard());
  if (r.status === "expired") return say(chatId, "Код истёк (он действует 10 минут). Получите новый в панели: Настройки → Профиль → «Привязать Telegram».");
  return say(chatId, `Код не найден или уже использован. ${LINK_HINT}`);
}

const CALLBACK_ACTIONS: NotificationAction[] = ["done", "tomorrow", "accept", "return", "seen", "resolve"];
/** Buttons handled by the pult: «Сделать вручную» under a failure alert, «Одобрить / Отклонить» under an approval request (2B). */
const PULT_NOTIFICATION_ACTIONS = ["manual", "ok", "no"];
/** Dangerous marketing actions never run from Telegram (step-up in the panel); they are answered by `runMktAction`. */
const MKT_BUTTONS = ["pause", "resume", "apply", "stop_all", "budget", "launch"];

/** Button under a personal notification: `n:<notificationId>:<action>`. Rights are checked by can() inside the action. */
async function handleNotificationCallback(q: NonNullable<TgUpdate["callback_query"]>, id: string, action: string) {
  const t = telegramTransport();
  const chatId = String(q.message?.chat.id ?? "");
  const answer = (text?: string) => t?.answer(q.id, text).catch(() => undefined);
  // Critic P0-4: the user is the presser (`from.id`), checked against the private chat in handleCallback.
  const user = chatId && q.from && pult.pressedByChatOwner(q) ? await linkedUser(String(q.from.id)) : null;
  if (!user) return void await answer("Привяжите Telegram: Настройки → Профиль → «Привязать Telegram»");
  if (action.startsWith("mk_") || MKT_BUTTONS.includes(action)) {
    // M1-10: buttons under marketing notifications. The presser is already checked above (`pressedByChatOwner`: private chat, Telegram `from.id`).
    const mk = await import("./marketing/notify/send");
    try {
      const r = await mk.runMktAction(user, id, action);
      await answer(r.text);
      if (r.clear && q.message && t) await t.clearKeyboard(chatId, q.message.message_id).catch(() => undefined);
    } catch (e) { await answer((e as Error).message.slice(0, 180)); }
    return;
  }
  if (PULT_NOTIFICATION_ACTIONS.includes(action)) {
    const session = await sessionFromUser(user);
    if (action === "manual") return void await pult.handleManualTakeover(q, chatId, user, session, id);
    return void await pult.handleApprovalNotification(q, chatId, user, session, id, action as "ok" | "no");
  }
  if (!(CALLBACK_ACTIONS as string[]).includes(action)) return void await answer();
  if (action === "return") {
    await answer("Ответьте на сообщение: что исправить");
    return void await say(chatId, "Напишите <b>ответом на уведомление</b>, что исправить: задача вернётся исполнителю с вашим комментарием.");
  }
  try {
    const msg = await runNotificationAction(await sessionFromUser(user), id, action as NotificationAction, { via: "telegram" });
    await answer(msg);
    if (q.message && t) await t.clearKeyboard(chatId, q.message.message_id).catch(() => undefined);
  } catch (e) {
    await answer((e as Error).message.slice(0, 180));
  }
}

/** A text reply to a notification: comment in the object (or «Вернуть» with this comment for a review). Returns false if not a reply to a notification. */
async function handleReply(chatId: string, user: NonNullable<Awaited<ReturnType<typeof linkedUser>>>, replyTo: number, text: string): Promise<boolean> {
  // A reply to a decision card (or to its «Комментарий» / «Одобрено» message) is a comment on the decision (03-spec §7.2).
  const session = await sessionFromUser(user);
  if (await pult.handleCardReply(chatId, user, session, replyTo, text, (a) => pult.canDecide(session, a))) return true;
  const n = schema.notifications;
  const [row] = await db().select().from(n).where(and(eq(n.userId, user.id), eq(n.tgMessageId, String(replyTo)))).orderBy(sql`${n.createdAt} desc`).limit(1);
  if (!row) return false;
  try {
    const action: NotificationAction = row.kind === "review_requested" ? "return" : "reply";
    const msg = await runNotificationAction(await sessionFromUser(user), row.id, action, { text, via: "telegram" });
    await say(chatId, `${msg} ✅`);
  } catch (e) {
    await say(chatId, `⚠️ ${tgm.escapeHtml(safeMessage(e))}`);
  }
  return true;
}

export async function handleUpdate(u: TgUpdate) {
  if (u.callback_query) return handleCallback(u.callback_query);
  if (u.my_chat_member) return handleBotAdded(u.my_chat_member);
  const m = u.message ?? u.channel_post;
  if (!m) return;
  const chatId = String(m.chat.id);
  // ---- the team materials group / channel (owner, 01.12): handled before anything else, never acts as a linked user
  if (!pult.isPrivateChat(m.chat)) {
    if (await handleGroupMessage(m, chatId)) return;
    if (u.channel_post) return;
  }
  // Critic P0-4: a group chat never acts as a linked user (anyone in the group could write as the owner). Old group links
  // stay in the database but are ignored; the content studio of an allow-listed chat keeps working as before.
  const privateChat = pult.isPrivateChat(m.chat) && (m.from?.id == null || String(m.from.id) === chatId);
  const linked = privateChat ? await linkedUser(chatId) : null;
  if (m.text?.startsWith("/start")) {
    const code = m.text.trim().split(/\s+/)[1];
    if (code && !privateChat) return void await say(chatId, "Привязка работает только в личном чате с ботом: откройте бота и пришлите /start КОД там.");
    if (code) return void await linkChat(chatId, code);
    if (linked && !tgm.allowedChat(chatId) && linked.role !== "owner" && linked.job !== "smm") return void await say(chatId, STAFF_HELP);
    if (!linked && !tgm.allowedChat(chatId)) return void await pultSay(chatId, `${START_HINT}\nНомер этого чата: <code>${chatId}</code>`, [pultRow(pultUrl("Открыть настройки", "/settings/profile"))]);
    await pultSay(chatId, helpText(), pult.menuKeyboard());
    return;
  }
  // A bare code (without /start) from a chat that is not linked links it too: Telegram sometimes loses the /start payload.
  if (!linked && privateChat && m.text && BARE_CODE.test(m.text.trim())) {
    if (!tgm.allowedChat(chatId)) return void await linkChat(chatId, m.text.trim());
    // the owner's allow-listed chat: an ordinary word must not be answered as a wrong code
    const r = await consumeLinkCode(m.text.trim(), chatId);
    if (r.status === "ok") return void await say(chatId, `Готово, ${tgm.escapeHtml(r.name || "коллега")}: Telegram привязан ✅\n${STAFF_HELP}`, pult.menuKeyboard());
  }
  if (linked && (m.text ?? "").trim().split(/[\s@]/)[0] === "/stop") return void await pult.handleStopCommand(chatId, linked, "telegram");
  if (linked && (m.text ?? "").trim() === "/menu") return void await pultSay(chatId, "Меню:", pult.menuKeyboard());
  if (linked && (m.text ?? "").trim().split(/[\s@]/)[0] === "/journal") return void await pult.handleJournal(chatId, linked);
  // S13: the PIN for money typed as a message (after «Да» on a money card): deleted from the chat, checked, then the decision is carried out.
  if (linked && privateChat && (m.text || m.voice || m.audio) && await pult.handlePinText(chatId, linked, m)) return;
  // A chat without a link gets only the hint (on /start, above); other messages from strangers are ignored silently.
  // TELEGRAM_ALLOWED_CHAT_IDS stays the owner's fallback.
  if (!linked && !tgm.allowedChat(chatId)) return;
  const replyText = (m.text ?? "").trim();
  if (linked && m.reply_to_message && replyText && !replyText.startsWith("/")) {
    if (await handleReply(chatId, linked, m.reply_to_message.message_id, replyText)) return;
  }
  // The content studio and Jarvis stay for the owner, SMM and the allow-list; other staff use the pult only (tasks, files).
  const studio = tgm.allowedChat(chatId) || (!!linked && (linked.role === "owner" || linked.job === "smm"));
  const user = linked ?? await userForChat(chatId);
  const psession = linked ? await sessionFromUser(linked) : null;

  // ---- the next text of a started dialog: a search phrase for «К чему?», a corrected vacation
  const typed = (m.text ?? "").trim();
  if (psession && typed && !typed.startsWith("/")) {
    if (await pult.handleSearchText(chatId, psession, typed)) return;
    if (await pult.handleVacationText(chatId, psession, typed)) return;
  }

  // ---- photo / document → «К чему?» (studio keeps its flow for pictures and video, and can still attach them)
  const files = pult.describeFiles(m);
  // 5C: a photo/PDF with the caption «чек» / «#чек» from someone with the finance right becomes a DRAFT expense (nothing goes to AI here).
  if (files.length && linked && psession && /^\s*#?чек\b/i.test(m.caption ?? "")) {
    const { can } = await import("./auth/can");
    if (can(psession, "finance.write", { type: "expense" })) {
      const f = files[0];
      if (f.size > MAX_BOT_DOWNLOAD) return void await pultSay(chatId, "Файл больше 20 МБ: загрузите чек в панели.");
      try {
        const { buf } = await pultDownload(f.fileId);
        const { createReceiptDraft } = await import("./billing/expenses");
        const r = await createReceiptDraft({ buf, name: f.name, mime: f.mime, userId: linked.id, source: "telegram", clientKey: `tg:${chatId}:${m.message_id}` });
        return void await pultSay(chatId, `Чек сохранён черновиком. Проверьте и запишите расход: ${env().APP_URL}/finance/expenses/${r.expense.id}`);
      } catch (e) {
        console.error("[bot:receipt]", e);
        return void await pultSay(chatId, "Не удалось сохранить чек. Загрузите его в панели: Деньги, Расходы.");
      }
    }
  }
  if (files.length && linked && psession) {
    const forStudio = studio && files.every((f) => /^(image|video)\//.test(f.mime));
    if (!forStudio) return void await pult.askTarget(chatId, linked, psession, files, m.caption ?? "", m.media_group_id ?? null);
    await pult.rememberForStudio(chatId, files, m.caption ?? "", m.media_group_id ?? null);
  }

  // ---- a voice note tagged «#материал» is a pool material, not a command
  if (studio && (m.voice ?? m.audio) && MATERIAL_TAG.test(m.caption ?? "")) {
    await intakeMedia(m, chatId, user ? { id: user.id ?? null, businesses: user.businesses } : null);
    return;
  }

  // ---- voice → text (the same path as typing)
  let text = m.text?.trim() ?? "";
  const voice = m.voice ?? m.audio;
  let viaVoice = false;
  if (voice) {
    await warmStt();
    if (!integrationStatus().stt) return void await pultSay(chatId, "Распознавание голоса не подключено, пришлите текстом.");
    if ((voice.file_size ?? 0) > MAX_BOT_DOWNLOAD) return void await pultSay(chatId, "Голосовое слишком длинное.");
    // S10: a voice answer about a Polar client never goes to the outside recognition service.
    if (linked && psession && m.reply_to_message && !(await pult.voiceAllowedFor(chatId, m.reply_to_message.message_id, psession))) {
      return void await pultSay(chatId, tgm.escapeHtml(tr(localeOf(linked), "voice.polar")));
    }
    const { buf, path } = await pultDownload(voice.file_id);
    const t = await transcribe(buf, path.split("/").pop() ?? "voice.ogg", voice.mime_type ?? "audio/ogg", { userId: linked?.id ?? user?.id ?? null, seconds: voice.duration ?? null }).catch((e) => {
      console.error(e); return null;
    });
    if (!t) return void await pultSay(chatId, "Не удалось распознать голосовое, пришлите текстом.");
    text = t;
    viaVoice = true;
    await pultSay(chatId, `🎙 <i>${tgm.escapeHtml(t.slice(0, 500))}</i>\n<i>${tgm.escapeHtml(tr(localeOf(linked ?? user), "voice.label"))}</i>`);
    // A voice reply to a decision card is a comment (text or voice: the same path).
    if (linked && m.reply_to_message && t.trim() && await handleReply(chatId, linked, m.reply_to_message.message_id, t.trim())) return;
  }

  // ---- «смета» (HomeStory): a voice note or a text → a draft estimate with a link (nothing goes to the client).
  // An explicit «смета …» / «tāme …» is taken here; a plain dictation «2.4 на 2.6 тюль…» only after a post edit, a material
  // description and a quick task had their turn (below), so «тюль 2.4 на 2.6 купить завтра» stays a task.
  const tryEstimate = async (explicitOnly: boolean): Promise<boolean> => {
    if (!linked || !psession || !text || text.startsWith("/")) return false;
    const est = await import("./estimates/bot");
    const intent = est.estimateIntent(text);
    if (!intent.match || (explicitOnly && !intent.explicit)) return false;
    const { canWriteEstimates } = await import("./estimates/service");
    if (!intent.explicit && !canWriteEstimates(psession)) return false;
    const loc = localeOf(linked);
    await pultSay(chatId, tgm.escapeHtml(tr(loc, "estimate.working")));
    try {
      const r = await est.estimateFromBot({ user: linked, session: psession, text, via: viaVoice ? "voice" : "text", locale: loc });
      const { linkLine } = await import("./tgpult/io");
      await pultSay(chatId, r.html + (r.path ? linkLine(r.path) : ""), r.path ? [pultRow(pultUrl(tr(loc, "estimate.open"), r.path))] : undefined);
    } catch (e) {
      console.error("[bot:estimate]", e);
      await pultSay(chatId, tgm.escapeHtml(tr(loc, "estimate.failed")));
    }
    return true;
  };
  if (await tryEstimate(true)) return;

  // ---- other staff: a task from one line, otherwise the short help
  if (!studio) {
    if (!text || !linked || !psession) return void (text && await say(chatId, STAFF_HELP));
    if (!text.startsWith("/") && await pult.handleQuickText({ chatId, user: linked, session: psession, text, via: viaVoice ? "voice" : "text" })) return;
    if (await tryEstimate(false)) return;
    return void await say(chatId, STAFF_HELP);
  }
  const s = await session(chatId);

  // ---- media → the pool (M1-6): registered per file, fetched inline (≤ 20 MB) or by the worker (own Bot API server, ≤ 2 GB)
  if (hasPoolMedia(m)) {
        const r = await intakeMedia(m, chatId, user ? { id: user.id ?? null, businesses: user.businesses } : null);
    const brief = [s.pendingBrief, m.caption ?? ""].filter(Boolean).join("\n").trim();
    const t = schema.telegramSessions;
    await db().update(t).set({ ...(m.caption ? { pendingBrief: brief } : {}), editingPostId: null, updatedAt: new Date() }).where(eq(t.chatId, chatId));
    let firstOfGroup = true;
    if (m.media_group_id) {
      const claimed = await db().update(t).set({ lastMediaGroupId: m.media_group_id })
        .where(and(eq(t.chatId, chatId), sql`${t.lastMediaGroupId} is distinct from ${m.media_group_id}`))
        .returning({ id: t.chatId });
      firstOfGroup = claimed.length > 0;
    } else {
      await db().update(t).set({ lastMediaGroupId: null }).where(eq(t.chatId, chatId));
    }
    // The bot only collects: format, language and what to make are chosen in the panel (Контент → Пул).
    void firstOfGroup;
    return;
  }
  // a forwarded text or «#материал …» is a text material
  if (text && !viaVoice && await intakeText(m, chatId, user ? { id: user.id ?? null, businesses: user.businesses } : null)) return;
  if (!text) return;

  // ---- commands
  if (text === "/help") return void await tgm.sendText(chatId, helpText());
  if (text === "/upload") return void await tgm.sendText(chatId, tgm.localApi() ? "Видео до 2 ГБ можно прислать прямо в этот чат." : "Сейчас бот принимает файлы до 20 МБ. Видео больше 20 МБ примет собственный Bot API сервер (подключает владелец), до тех пор сожмите видео.");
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

  // ---- a text right after materials is their description (shown in the pool), not a command
  if (!text.startsWith("/")) {
    const { appendRecentNote } = await import("./pool/collections");
    if (await appendRecentNote(chatId, text)) {
      await saveSession(chatId, { pendingAssetIds: [], pendingBrief: "" });
      return void await tgm.sendText(chatId, "Записал как описание к материалам ✅");
    }
  }

  // ---- a task in one line (the same parser as the web), otherwise Jarvis
  if (linked && psession && !text.startsWith("/") && await pult.handleQuickText({ chatId, user: linked, session: psession, text, via: viaVoice ? "voice" : "text" })) return;

  // ---- a dictated measurement without the word «смета» (after the post edit, the material description and a quick task)
  if (await tryEstimate(false)) return;

  // ---- otherwise: Jarvis
  if (!(await aiReady())) return void await tgm.sendText(chatId, "ИИ пока не подключён. Владелец может добавить ключ: Автопилот → ИИ и бюджет.");
  const answer = await runAssistant(text, { chatId, userId: user?.id });
  await tgm.sendText(chatId, tgm.escapeHtml(answer));
}

/** Content-studio buttons that only draft (no publishing, no decisions, no money): the only ones allowed in a group chat. */
const GROUP_SAFE_CALLBACKS = new Set(["clear", "fmt", "edit", "regen"]);

async function handleCallback(q: NonNullable<TgUpdate["callback_query"]>) {
  const chatId = String(q.message?.chat.id ?? "");
  const [action, a1, a2] = (q.data ?? "").split(":");
  if (action === "pg") return handleGroupBrand(q, chatId, a1, a2);
  if (action === "mg") return handleConnectButton(q, a1, a2);
  // Critic P0-4: the button acts for the person who pressed it, and only in their own private chat with the bot. In a group
  // anyone could press «Одобрить» / «Опубликовать» as the linked owner: there only drafting buttons work.
  if (!pult.pressedByChatOwner(q) && !GROUP_SAFE_CALLBACKS.has(action)) {
    return void await telegramTransport()?.answer(q.id, "Эта кнопка работает только в личном чате с ботом. Откройте панель.").catch(() => undefined);
  }
  if (action === "n" && a1) return handleNotificationCallback(q, a1, a2 ?? "");
  if (chatId && (pult.PULT_PREFIXES as readonly string[]).includes(action)) {
    if (await pult.handlePultCallback(q, chatId, q.from ? await linkedUser(String(q.from.id)) : null)) return;
  }
  if (action === "pb" && chatId) return handlePoolCallback(q, chatId, a1, a2);
  // «✅ Выложил» under a sticker-story reminder (content/series/sticker.ts): the manual package is marked published by the linked person
  if (action === "mpub" && chatId && a1) {
    const u = q.from && pult.pressedByChatOwner(q) ? await linkedUser(String(q.from.id)) : null;
    if (!u) return void await tgAnswer(q.id, "Привяжите Telegram: Настройки → Профиль → «Привязать Telegram»");
    try {
      const { can } = await import("./auth/can");
      const p = await getPost(a1);
      const sess = await sessionFromUser(u);
      if (!sess.businesses.includes(p.business) || !can(sess, "content.write", { type: "post", business: p.business })) return void await tgAnswer(q.id, "Нет права отмечать публикации.");
      await (await import("./content/series/sticker")).markStickerPublished(a1, { userId: u.id, name: u.name || "telegram" });
      return void await tgAnswer(q.id, "Отмечено: сторис выложена ✅");
    } catch (e) {
      return void await tgAnswer(q.id, (e as Error).message.slice(0, 180));
    }
  }
  if ((action === "pub" || action === "slot" || action === "rej") && chatId && a1) {
    // One decision path (approval.decide: rights, audit, checks); there is no direct publishing from a button.
    const u = q.from && pult.pressedByChatOwner(q) ? await linkedUser(String(q.from.id)) : null;
    if (!u) return void await tgAnswer(q.id, "Привяжите Telegram: Настройки → Профиль → «Привязать Telegram»");
    return void await pult.handlePostButton(q, chatId, await sessionFromUser(u), action, a1);
  }

  if (!chatId || !tgm.allowedChat(chatId)) return void await tgAnswer(q.id, NO_ACCESS_TEXT);
  const user = await userForChat(chatId);
  const actor = user?.name || "telegram";

  try {
    if (action === "clear") {
      await saveSession(chatId, { pendingAssetIds: [], pendingBrief: "", lastMediaGroupId: null });
      await tgAnswer(q.id, "Сбросил");
      return;
    }
    if (action === "fmt") {
      const s = await session(chatId);
      const format = a1 as "story" | "post" | "carousel" | "reel";
      if (!s.pendingAssetIds.length && format === "reel") return void await tgAnswer(q.id, "Для Reels пришли видео");
      const post = await createPost({ format, language: a2 as "lv" | "ru", brief: s.pendingBrief, assetIds: s.pendingAssetIds, userId: user?.id, telegramChatId: chatId });
      await saveSession(chatId, { pendingAssetIds: [], pendingBrief: "", lastMediaGroupId: null });
      await tgAnswer(q.id, "Генерирую…");
      await tgm.sendText(chatId, `⏳ ${FORMAT_LABEL[post.format]} в работе. ${format === "reel" ? "Монтаж видео займёт 1–3 минуты." : "Превью будет через ~30 секунд."}`);
      return;
    }
    const postId = a1;
    if (!postId) return void await tgAnswer(q.id);
    if (action === "edit") {
      await saveSession(chatId, { editingPostId: postId });
      await tgAnswer(q.id);
      await tgm.sendText(chatId, "Напиши или наговори, что поправить (текст, заголовок, тон, другой шаблон…)");
      return;
    }
    if (action === "regen") {
      const p = await getPost(postId).catch(() => null);
      if (p && isLocked(p.status)) return void await tgAnswer(q.id, "Пост уже запланирован или опубликован");
      await enqueue(Q.generatePost, { postId, instruction: "Сделай другой вариант: другой заход, другой хук, другие шаблоны." });
      await tgAnswer(q.id, "Делаю другой вариант");
      return;
    }
    await tgAnswer(q.id);
  } catch (e) {
    await tgAnswer(q.id, FAIL_TEXT).catch(() => undefined);
    await tgm.sendText(chatId, `⚠️ ${tgm.escapeHtml(safeMessage(e))}`);
  }
}

/**
 * Keyboard of a batch (`pb:<code>:<collection id>`): the buttons belong to the batch, any later chat state does not matter.
 * M1 review: the presser is Telegram `from.id` (never the chat): a linked user with `pool.write` pressing in their private chat, or a
 * presser whose own id is on the allow-list (the owner's fallback). The batch must belong to THIS chat (callback data can be forged),
 * and a business outside the presser's scope cannot be chosen.
 */
async function handlePoolCallback(q: NonNullable<TgUpdate["callback_query"]>, chatId: string, code: string, collectionId: string) {
  const presser = q.from ? String(q.from.id) : null;
  const linked = presser && pult.pressedByChatOwner(q) ? await linkedUser(presser) : null;
  const psession = linked ? await sessionFromUser(linked) : null;
  const { can } = await import("./auth/can");
  const allowed = (psession && can(psession, "pool.write")) || (presser !== null && tgm.allowedChat(presser) && (tgm.allowedChat(chatId) || pult.pressedByChatOwner(q)));
  if (!allowed || !collectionId || !/^[0-9a-f-]{36}$/iu.test(collectionId)) return void await tgAnswer(q.id, NO_ACCESS_TEXT);
  const [own] = await db().select({ chatId: schema.materialCollections.chatId }).from(schema.materialCollections).where(eq(schema.materialCollections.id, collectionId));
  if (!own || own.chatId !== chatId) return void await tgAnswer(q.id, NO_ACCESS_TEXT);
  const business: Record<string, "polar" | "homestory" | null> = { bp: "polar", bh: "homestory", bg: null };
  // The batch keyboard is gone (owner: people in frame and format are decided in the panel; consent checks are removed, peopleState is "none").
  // A people / consent button left in an old chat does nothing: it never writes a consent row.
  if (!(code in business)) return void await tgAnswer(q.id, "Это теперь на сайте: Контент → Пул");
  const user = linked ?? (presser ? await linkedUser(presser) : null);
  try {
    const b = business[code];
    if (b && psession && !psession.businesses.includes(b)) return void await tgAnswer(q.id, "Этот бизнес вам недоступен: попросите владельца открыть доступ");
    if (!b && psession && psession.businesses.length < 2) return void await tgAnswer(q.id, "«Общее» выбирает сотрудник обоих бизнесов");
    await setBatchAnswers(collectionId, { business: b }, { id: user?.id ?? null });
    await tgAnswer(q.id, "Записал");
  } catch (e) {
    await tgAnswer(q.id, FAIL_TEXT).catch(() => undefined);
    console.error("[bot:pool]", (e as Error).message);
  }
}


// ------------------------------------------------------------------ team materials group (owner, 01.12)

async function canManageMaterials(fromId: number | undefined): Promise<{ id: string; name: string | null } | null> {
  if (fromId == null) return null;
  const u = await linkedUser(String(fromId));
  if (!u) return null;
  if (u.role === "owner") return { id: u.id, name: u.name ?? null };
  const ps = await sessionFromUser(u);
  const { can } = await import("./auth/can");
  return can(ps, "pool.write") ? { id: u.id, name: u.name ?? null } : null;
}

function whoSent(m: TgMessage): string {
  if (m.sender_chat && !m.from?.id) return m.sender_chat.title ?? m.chat.title ?? "канал";
  return [m.from?.first_name, m.from?.last_name].filter(Boolean).join(" ") || m.from?.username || "коллега";
}

/** Returns true when the message belonged to the team materials flow (a command or a message of a connected group). */
async function handleGroupMessage(m: TgMessage, chatId: string): Promise<boolean> {
  const thread = m.is_topic_message ? m.message_thread_id ?? null : null;
  const reply = groups.replyExtra(m);
  const cmd = groups.materialsCommand(m.text);
  if (cmd) {
    const who = await canManageMaterials(m.from?.id);
    if (!who) {
      await tgm.sendText(chatId, "Подключить группу для материалов может только владелец (Telegram должен быть привязан в панели: Настройки → Профиль).", undefined, reply).catch(() => undefined);
      return true;
    }
    if (cmd === "off") {
      const ok = await groups.unregisterIntakeChat(chatId, thread);
      await tgm.sendText(chatId, ok ? "Отключил: материалы отсюда больше не собираю." : "Эта группа и так не подключена.", undefined, reply).catch(() => undefined);
      return true;
    }
    const business = cmd === "ask" ? null : cmd;
    await groups.registerIntakeChat({ chatId, thread, title: m.chat.title ?? "группа", business, addedBy: who.id });
    const sees = await groups.botSeesEverything(chatId);
    const where = thread ? "в этой теме" : "в эту группу";
    const brand = business ? `Всё, что пришлют ${where}, — материалы <b>${groups.BRAND_LABEL[business]}</b>.` : `Бренд выбирается при загрузке: подпись <b>#polar</b> или <b>#homestory</b>, иначе под файлами появятся кнопки [Polar] [HomeStory].`;
    await tgm.sendText(chatId, [
      `✅ Подключено. Фото, видео и файлы ${where} попадут в панель: <b>Контент → Материалы</b> и пойдут в карусели, сториз и ролики.`,
      brand,
      "Описание можно писать в подписи к файлу. Видео до 2 ГБ. Фото лучше отправлять «как файл» — без сжатия.",
      sees ? "" : "\n⚠️ Сейчас я вижу в группе только команды. Сделайте меня <b>администратором группы</b> (права можно не давать никакие) — иначе фото и видео до меня не дойдут.",
    ].filter(Boolean).join("\n"), undefined, reply).catch((e) => console.error("[group]", (e as Error).message));
    return true;
  }
  const reg = await groups.intakeChatFor(chatId, thread);
  if (!reg) return false;
  if (m.from?.is_bot) return true;
  const linked = m.from?.id != null ? await linkedUser(String(m.from.id)) : null;
  const business = reg.business ?? groups.businessFromText(m.caption ?? m.text);
  const g = { business, reply, who: whoSent(m) };
  const user = { id: linked?.id ?? null, businesses: null };
  if (hasPoolMedia(m)) { await intakeMedia(m, chatId, user, g); return true; }
  if (m.text && MATERIAL_TAG.test(m.text)) { await intakeText(m, chatId, user, g); return true; }
  return true; // ordinary chat in the group: silent
}

/** [Polar] [HomeStory] under a batch of the team group: anyone in the connected group may answer. */
async function handleGroupBrand(q: NonNullable<TgUpdate["callback_query"]>, chatId: string, code: string, collectionId: string) {
  const business = code === "p" ? "polar" as const : code === "h" ? "homestory" as const : null;
  if (!business || !/^[0-9a-f-]{36}$/iu.test(collectionId ?? "")) return void await tgAnswer(q.id, NO_ACCESS_TEXT);
  const [own] = await db().select({ chatId: schema.materialCollections.chatId }).from(schema.materialCollections).where(eq(schema.materialCollections.id, collectionId));
  if (!own || own.chatId !== chatId || !(await groups.intakeChats()).some((c) => c.chatId === chatId)) return void await tgAnswer(q.id, NO_ACCESS_TEXT);
  const by = q.from ? await linkedUser(String(q.from.id)) : null;
  try {
    await setBatchAnswers(collectionId, { business }, { id: by?.id ?? null });
    await tgAnswer(q.id, `Записал: ${groups.BRAND_LABEL[business]}`);
    if (q.message) await tgm.editText(chatId, q.message.message_id, `✅ В материалы <b>${groups.BRAND_LABEL[business]}</b>.`, null).catch(() => undefined);
  } catch (e) {
    console.error("[group:brand]", (e as Error).message);
    await tgAnswer(q.id, FAIL_TEXT).catch(() => undefined);
  }
}

/** The bot was added to a group or a channel: the owner who added it gets a question in the private chat. */
async function handleBotAdded(u: NonNullable<TgUpdate["my_chat_member"]>) {
  const st = u.new_chat_member?.status;
  if (!st || !["member", "administrator"].includes(st) || pult.isPrivateChat(u.chat)) return;
  const who = await canManageMaterials(u.from?.id);
  if (!who || !u.from) return;
  const id = String(u.chat.id);
  if ((await groups.intakeChats()).some((c) => c.chatId === id)) return;
  await tgm.sendText(String(u.from.id), `Меня добавили в «${tgm.escapeHtml(u.chat.title ?? "группу")}». Собирать оттуда материалы для контента?`, [
    [{ text: "Да, бренд выбирать при загрузке", callback_data: `mg:a:${id}` }],
    [{ text: "Только Polar", callback_data: `mg:p:${id}` }, { text: "Только HomeStory", callback_data: `mg:h:${id}` }],
    [{ text: "Нет", callback_data: `mg:x:${id}` }],
  ]).catch((e) => console.error("[group:added]", (e as Error).message));
}

async function handleConnectButton(q: NonNullable<TgUpdate["callback_query"]>, code: string, chatId: string) {
  if (!pult.pressedByChatOwner(q) || !/^-\d+$/u.test(chatId ?? "")) return void await tgAnswer(q.id, NO_ACCESS_TEXT);
  const who = await canManageMaterials(q.from?.id);
  if (!who) return void await tgAnswer(q.id, NO_ACCESS_TEXT);
  const here = String(q.message?.chat.id ?? "");
  if (code === "x") { await tgAnswer(q.id, "Хорошо"); if (q.message) await tgm.editText(here, q.message.message_id, "Не подключаю.", null).catch(() => undefined); return; }
  const business = code === "p" ? "polar" as const : code === "h" ? "homestory" as const : null;
  const chat = await tgm.tg<{ title?: string }>("getChat", { chat_id: chatId }).catch(() => ({} as { title?: string }));
  await groups.registerIntakeChat({ chatId, thread: null, title: chat.title ?? "группа", business, addedBy: who.id });
  const sees = await groups.botSeesEverything(chatId);
  await tgAnswer(q.id, "Подключено");
  if (q.message) await tgm.editText(here, q.message.message_id, `✅ «${tgm.escapeHtml(chat.title ?? "группа")}» подключена: материалы попадут в Контент → Материалы${business ? ` (${groups.BRAND_LABEL[business]})` : ", бренд выбирается при загрузке"}.${sees ? "" : "\n⚠️ Сделайте меня администратором группы, иначе я не вижу фото и видео."}`, null).catch(() => undefined);
  await tgm.sendText(chatId, `Привет! Кидайте сюда фото и видео для контента — я сохраню их в панель.${business ? "" : " Бренд: подпись #polar или #homestory, или кнопка под файлами."}`).catch(() => undefined);
}
