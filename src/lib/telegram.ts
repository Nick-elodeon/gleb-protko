import { env } from "./env";

/** Minimal Telegram Bot API client (no SDK dependency). */
export type InlineButton = { text: string; callback_data?: string; url?: string };
export type Keyboard = InlineButton[][];

let fetchImpl: typeof fetch = (...a) => fetch(...a);
export function setTelegramFetch(f: typeof fetch) { fetchImpl = f; }

function api(method: string) {
  const token = env().TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN не задан");
  return `https://api.telegram.org/bot${token}/${method}`;
}

export async function tg<T = unknown>(method: string, payload: Record<string, unknown> | FormData): Promise<T> {
  const isForm = payload instanceof FormData;
  const res = await fetchImpl(api(method), {
    method: "POST",
    headers: isForm ? undefined : { "content-type": "application/json" },
    body: isForm ? payload : JSON.stringify(payload),
  });
  const data = (await res.json()) as { ok: boolean; result: T; description?: string };
  if (!data.ok) throw new Error(`Telegram ${method}: ${data.description}`);
  return data.result;
}

export const kb = (rows: Keyboard) => ({ inline_keyboard: rows });

export function sendText(chatId: string | number, text: string, keyboard?: Keyboard) {
  return tg<{ message_id: number }>("sendMessage", {
    chat_id: chatId, text, parse_mode: "HTML", disable_web_page_preview: true,
    ...(keyboard ? { reply_markup: kb(keyboard) } : {}),
  });
}

export async function sendPhotoBuffer(chatId: string | number, jpeg: Buffer, caption?: string, keyboard?: Keyboard) {
  const form = new FormData();
  form.append("chat_id", String(chatId));
  form.append("photo", new Blob([new Uint8Array(jpeg)], { type: "image/jpeg" }), "preview.jpg");
  if (caption) { form.append("caption", caption.slice(0, 1024)); form.append("parse_mode", "HTML"); }
  if (keyboard) form.append("reply_markup", JSON.stringify(kb(keyboard)));
  return tg<{ message_id: number }>("sendPhoto", form);
}

export async function sendVideoBuffer(chatId: string | number, mp4: Buffer, caption?: string, keyboard?: Keyboard) {
  const form = new FormData();
  form.append("chat_id", String(chatId));
  form.append("video", new Blob([new Uint8Array(mp4)], { type: "video/mp4" }), "preview.mp4");
  form.append("supports_streaming", "true");
  if (caption) { form.append("caption", caption.slice(0, 1024)); form.append("parse_mode", "HTML"); }
  if (keyboard) form.append("reply_markup", JSON.stringify(kb(keyboard)));
  return tg<{ message_id: number }>("sendVideo", form);
}

/** Album preview (2–10 images). Buttons go in a follow-up message (albums can't carry keyboards). */
export async function sendAlbum(chatId: string | number, jpegs: Buffer[]) {
  const form = new FormData();
  form.append("chat_id", String(chatId));
  const media = jpegs.slice(0, 10).map((_, i) => ({ type: "photo", media: `attach://p${i}` }));
  form.append("media", JSON.stringify(media));
  jpegs.slice(0, 10).forEach((b, i) => form.append(`p${i}`, new Blob([new Uint8Array(b)], { type: "image/jpeg" }), `p${i}.jpg`));
  return tg<{ message_id: number }[]>("sendMediaGroup", form);
}

export function editKeyboard(chatId: string | number, messageId: number, keyboard: Keyboard | null) {
  return tg("editMessageReplyMarkup", { chat_id: chatId, message_id: messageId, reply_markup: keyboard ? kb(keyboard) : { inline_keyboard: [] } });
}

export function answerCallback(id: string, text?: string) {
  return tg("answerCallbackQuery", { callback_query_id: id, ...(text ? { text } : {}) });
}

/** Bots may download files up to 20 MB (bigger videos → web upload). */
export async function downloadFile(fileId: string): Promise<{ buf: Buffer; path: string }> {
  const f = await tg<{ file_path: string; file_size?: number }>("getFile", { file_id: fileId });
  const token = env().TELEGRAM_BOT_TOKEN!;
  const res = await fetchImpl(`https://api.telegram.org/file/bot${token}/${f.file_path}`);
  if (!res.ok) throw new Error(`Telegram file download ${res.status}`);
  return { buf: Buffer.from(await res.arrayBuffer()), path: f.file_path };
}

export function setWebhook(url: string, secret: string) {
  return tg("setWebhook", { url, secret_token: secret, allowed_updates: ["message", "callback_query"], drop_pending_updates: false });
}

export function allowedChat(chatId: string | number) {
  const list = env().TELEGRAM_ALLOWED_CHAT_IDS.split(",").map((s) => s.trim()).filter(Boolean);
  return list.includes(String(chatId));
}

export function escapeHtml(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
