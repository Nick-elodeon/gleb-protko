/**
 * Everything the pult sends goes through the replaceable transport of notify/telegram (no token = nothing is sent,
 * tests install a fake). Files are fetched through a replaceable downloader for the same reason.
 */
import { env } from "../env";
import * as tgm from "../telegram";
import { telegramTransport } from "../notify/telegram";

export type Keyboard = tgm.Keyboard;
export type Button = tgm.InlineButton;

export const appUrl = () => env().APP_URL.replace(/\/$/, "");
/** Telegram accepts only public https URLs in buttons; on localhost the link goes into the text instead. */
export const publicUrl = () => /^https:\/\//.test(appUrl()) && !/localhost|127\.0\.0\.1/.test(appUrl());

/** `[Открыть]` as a URL button when possible; otherwise null (use {@link linkLine}). */
export function urlButton(label: string, path: string): Button | null {
  return publicUrl() ? { text: label, url: `${appUrl()}${path}` } : null;
}
/** The link as a text line for non-public hosts (empty string on public hosts: the button carries it). */
export const linkLine = (path: string) => (publicUrl() ? "" : `\n${tgm.escapeHtml(`${appUrl()}${path}`)}`);
export const row = (...b: (Button | null | false | undefined)[]): Button[] => b.filter((x): x is Button => Boolean(x));

export async function say(chatId: string, html: string, keyboard?: Keyboard): Promise<number | null> {
  const t = telegramTransport();
  if (!t) return null;
  const rows = keyboard?.filter((r) => r.length);
  try {
    const m = await t.send(chatId, html, rows?.length ? rows : undefined);
    return m.message_id;
  } catch (e) {
    console.error("[pult]", (e as Error).message);
    return null;
  }
}
export async function answer(callbackId: string, text?: string) {
  await telegramTransport()?.answer(callbackId, text).catch(() => undefined);
}
export async function clearKeyboard(chatId: string, messageId?: number) {
  if (messageId == null) return;
  await telegramTransport()?.clearKeyboard(chatId, messageId).catch(() => undefined);
}

/** Delete a message of the chat (the PIN the user typed). False when the transport cannot or Telegram refused. */
export async function deleteMessage(chatId: string, messageId: number | undefined): Promise<boolean> {
  if (messageId == null) return false;
  const t = telegramTransport();
  if (!t?.deleteMessage) return false;
  return t.deleteMessage(chatId, messageId).catch(() => false);
}

type Downloader = (fileId: string) => Promise<{ buf: Buffer; path: string }>;
const realDownloader: Downloader = (id) => tgm.downloadFile(id);
let downloader: Downloader = realDownloader;
/** Tests: a fake file source (`undefined` restores the real one). */
export function setFileDownloader(d: Downloader | undefined) { downloader = d ?? realDownloader; }
export const download: Downloader = (id) => downloader(id);

export const esc = tgm.escapeHtml;
