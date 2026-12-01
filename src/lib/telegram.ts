import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { readFile, rm, stat, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { env } from "./env";

/** Minimal Telegram Bot API client (no SDK dependency). */
export type InlineButton = { text: string; callback_data?: string; url?: string };
export type Keyboard = InlineButton[][];

let fetchImpl: typeof fetch = (...a) => fetch(...a);
export function setTelegramFetch(f: typeof fetch) { fetchImpl = f; }

/** The Bot API host: the cloud, or our own `telegram-bot-api --local` server (M1-7, `TELEGRAM_API_BASE_URL`). */
export function apiBase(): string {
  return (env().TELEGRAM_API_BASE_URL?.trim().replace(/\/+$/, "")) || "https://api.telegram.org";
}
/** True when the bot talks to our own Bot API server (files up to 2 GB, `getFile` returns a path on the server's disk). */
export const localApi = () => Boolean(env().TELEGRAM_API_BASE_URL?.trim());

/** Cloud API: a bot downloads up to 20 MB. Own server: up to 2000 MB (Telegram's upload limit). */
export const CLOUD_DOWNLOAD_LIMIT = 20 * 1024 * 1024;
export const LOCAL_DOWNLOAD_LIMIT = 2000 * 1024 * 1024;
/** What this bot can take from Telegram now. Checked on `file_size` of the update BEFORE any download (13 P2-16). */
export const maxDownloadBytes = () => (localApi() ? LOCAL_DOWNLOAD_LIMIT : CLOUD_DOWNLOAD_LIMIT);
/** Files that are read into memory at once (receipts, voice, attachments): never more than this, even on the own server. */
export const BUFFER_DOWNLOAD_LIMIT = 50 * 1024 * 1024;

function api(method: string) {
  const token = env().TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN не задан");
  return `${apiBase()}/bot${token}/${method}`;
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

export function sendText(chatId: string | number, text: string, keyboard?: Keyboard, extra: Record<string, unknown> = {}) {
  return tg<{ message_id: number }>("sendMessage", {
    chat_id: chatId, text, parse_mode: "HTML", disable_web_page_preview: true,
    ...(keyboard ? { reply_markup: kb(keyboard) } : {}), ...extra,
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

export type TgFileInfo = { file_id?: string; file_unique_id?: string; file_path: string; file_size?: number };
export const getFileInfo = (fileId: string) => tg<TgFileInfo>("getFile", { file_id: fileId });

/** A file taken from Telegram onto a temporary local path. `release()` deletes the copy on the Bot API server; call it only after storage confirmed the bytes. */
export type FetchedFile = {
  /** Temporary file in this process' disk (always ours: safe to read, `cleanup()` removes it). */
  path: string;
  size: number;
  sha256: string;
  /** Path as the Bot API server returned it (`photos/file_1.jpg` on the cloud, an absolute path on the own server). */
  remotePath: string;
  /** Remove the temporary copy. */
  cleanup(): Promise<void>;
  /** Remove the original on the Bot API server (own server only; no-op on the cloud). Never throws. */
  release(): Promise<boolean>;
};

class LimitError extends Error {}

function tempFile() {
  return path.join(tmpdir(), `gp-tg-${randomUUID()}`);
}

/** Stream `src` to `dest` computing sha256 and size; refuse to write more than `maxBytes`. */
async function streamTo(src: Readable, dest: string, maxBytes: number): Promise<{ size: number; sha256: string }> {
  const hash = createHash("sha256");
  let size = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      size += chunk.length;
      if (size > maxBytes) return cb(new LimitError("Файл больше допустимого размера"));
      hash.update(chunk);
      cb(null, chunk);
    },
  });
  try {
    await pipeline(src, meter, createWriteStream(dest));
  } catch (e) {
    await rm(dest, { force: true });
    throw e;
  }
  return { size, sha256: hash.digest("hex") };
}

/** Directories where `telegram-bot-api --local` stores downloaded files (the same list as docker/bot-api/files.mjs). */
export const BOT_API_FILE_DIRS = new Set(["photos", "videos", "documents", "voice", "video_notes", "animations", "music", "thumbnails", "stickers", "temp"]);

/** Where the own server's file is, as seen from THIS process (shared volume, docker-compose): `<dir>/<token>/<rel>` or the same absolute path. */
export function mapLocalPath(remote: string, dir: string, token: string): string {
  const rel = remote.includes(`/${token}/`) ? remote.slice(remote.indexOf(`/${token}/`) + token.length + 2) : remote.replace(/^\/+/, "");
  const full = path.resolve(dir, token, rel);
  const base = path.resolve(dir, token);
  if (full !== base && !full.startsWith(base + path.sep)) throw new Error("Путь файла вне каталога Bot API");
  // only `<dir>/<file>` of the file directories: never `td.binlog` (the bot's keys) or the server's own data, which `release()` would delete
  const parts = path.relative(base, full).split(path.sep);
  if (parts.length < 2 || !BOT_API_FILE_DIRS.has(parts[parts.length - 2]) || /\.binlog$/i.test(full)) throw new Error("Путь файла вне каталога Bot API");
  return full;
}

function fileServiceCall(method: "GET" | "DELETE", remote: string) {
  const e = env();
  const url = `${e.TELEGRAM_FILE_SERVICE_URL!.replace(/\/+$/, "")}/files?path=${encodeURIComponent(remote)}`;
  return fetchImpl(url, { method, headers: { authorization: `Bearer ${e.TELEGRAM_FILE_SERVICE_TOKEN ?? ""}` } });
}

/**
 * Take a Telegram file onto a local temporary path, streaming (never the whole file in memory):
 *  - cloud API: HTTPS download from `file/bot<token>/<file_path>` (≤ 20 MB);
 *  - own server, shared volume (`TELEGRAM_LOCAL_FILES_DIR`): copy from the mounted directory;
 *  - own server on Railway (the volume belongs to the bot-api service): GET from its internal file service (`TELEGRAM_FILE_SERVICE_URL`, bearer token).
 * `file_size` from the update is checked by the caller BEFORE this; here the real size is enforced again while streaming.
 */
export async function fetchTelegramFile(fileId: string, opts: { maxBytes?: number } = {}): Promise<FetchedFile> {
  const e = env();
  const token = e.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN не задан");
  const max = opts.maxBytes ?? maxDownloadBytes();
  const info = await getFileInfo(fileId);
  if (info.file_size && info.file_size > max) throw new LimitError("Файл больше допустимого размера");
  const remote = info.file_path;
  const dest = tempFile();
  let got: { size: number; sha256: string };
  let release: () => Promise<boolean> = async () => true;
  if (!localApi()) {
    const res = await fetchImpl(`https://api.telegram.org/file/bot${token}/${remote}`);
    if (!res.ok || !res.body) throw new Error(`Telegram file download ${res.status}`);
    got = await streamTo(Readable.fromWeb(res.body as never), dest, max);
  } else if (e.TELEGRAM_LOCAL_FILES_DIR) {
    const local = mapLocalPath(remote, e.TELEGRAM_LOCAL_FILES_DIR, token);
    got = await streamTo(createReadStream(local), dest, max);
    release = async () => unlink(local).then(() => true, () => false);
  } else if (e.TELEGRAM_FILE_SERVICE_URL) {
    const res = await fileServiceCall("GET", remote);
    if (!res.ok || !res.body) throw new Error(`Файловая служба Bot API: ${res.status}`);
    got = await streamTo(Readable.fromWeb(res.body as never), dest, max);
    release = async () => {
      try { return (await fileServiceCall("DELETE", remote)).ok; } catch { return false; }
    };
  } else {
    throw new Error("Свой Bot API server задан, но нет ни TELEGRAM_LOCAL_FILES_DIR, ни TELEGRAM_FILE_SERVICE_URL: воркер не видит файлов сервера.");
  }
  return { path: dest, ...got, remotePath: remote, cleanup: () => rm(dest, { force: true }), release };
}

/**
 * Small files into memory (voice notes, receipts, attachments). Own server: the copy on the server is deleted after reading
 * (a small file can be fetched again by `file_id`). Anything larger than {@link BUFFER_DOWNLOAD_LIMIT} is refused: use `fetchTelegramFile`.
 */
export async function downloadFile(fileId: string): Promise<{ buf: Buffer; path: string }> {
  const f = await fetchTelegramFile(fileId, { maxBytes: Math.min(maxDownloadBytes(), BUFFER_DOWNLOAD_LIMIT) });
  try {
    const st = await stat(f.path);
    if (st.size > BUFFER_DOWNLOAD_LIMIT) throw new Error("Файл слишком большой для обработки в памяти");
    const buf = await readFile(f.path);
    await f.release();
    return { buf, path: f.remotePath };
  } finally {
    await f.cleanup();
  }
}

/** Own server only: leave the cloud (`logOut`), once, before `setWebhook` on the own server. Runbook: docs/runbooks/telegram-bot-api.md. */
export const logOut = () => tg<boolean>("logOut", {});
export const getWebhookInfo = () => tg<{ url: string; pending_update_count: number; last_error_message?: string; last_error_date?: number }>("getWebhookInfo", {});
export const getMe = () => tg<{ id: number; username?: string }>("getMe", {});

/** Updates the work bot receives: messages, buttons, posts of the materials channel, the bot added to a group. */
export const BOT_UPDATES = ["message", "callback_query", "channel_post", "my_chat_member"] as const;

export function editText(chatId: string | number, messageId: number, html: string, keyboard?: Keyboard | null) {
  return tg("editMessageText", { chat_id: chatId, message_id: messageId, text: html, parse_mode: "HTML", reply_markup: keyboard ? kb(keyboard) : { inline_keyboard: [] } });
}

export function setWebhook(url: string, secret: string) {
  return tg("setWebhook", { url, secret_token: secret, allowed_updates: [...BOT_UPDATES], drop_pending_updates: false });
}

export function allowedChat(chatId: string | number) {
  const list = env().TELEGRAM_ALLOWED_CHAT_IDS.split(",").map((s) => s.trim()).filter(Boolean);
  return list.includes(String(chatId));
}

export function escapeHtml(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
