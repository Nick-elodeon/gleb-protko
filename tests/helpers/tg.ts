/** Fake Telegram transport + linked users for the M1-10 tests. */
import { expect } from "vitest";

export type Sent = { chatId: string; html: string; keyboard?: { text: string; callback_data?: string; url?: string }[][] };
export const sent: Sent[] = [];
export const answers: { id: string; text?: string }[] = [];
export const cleared: number[] = [];
let mid = 5000, upd = 0;
export const fake = {
  send: async (chatId: string, html: string, keyboard?: Sent["keyboard"]) => { sent.push({ chatId, html, keyboard }); return { message_id: ++mid }; },
  answer: async (id: string, text?: string) => { answers.push({ id, text }); },
  clearKeyboard: async (_c: string, m: number) => { cleared.push(m); },
};
export const resetTg = () => { sent.length = 0; answers.length = 0; cleared.length = 0; };

export async function mkUser(email: string, role: "owner" | "manager" | "staff", job: string, businesses: ("polar" | "homestory")[], extra: Record<string, unknown> = {}) {
  const { db, schema } = await import("@/lib/db");
  const [u] = await db().insert(schema.users).values({ email, name: email.split("@")[0], role, job: job as never, passwordHash: "x", businesses, ...extra } as never).returning();
  return u;
}
export async function linkChat(userId: string, chat: number) {
  const link = await import("@/lib/notify/link");
  expect((await link.consumeLinkCode((await link.createLinkCode(userId)).code, String(chat))).status).toBe("ok");
}
/** A callback press; `from` defaults to the chat (private chat: chat id = user id). */
export async function press(chat: number, data: string, o: { from?: number; type?: string } = {}) {
  const bot = await import("@/lib/bot");
  return bot.handleUpdate({ update_id: ++upd, callback_query: { id: `cb${upd}`, data, from: { id: o.from ?? chat }, message: { chat: { id: chat, type: o.type ?? "private" }, message_id: 77 } } } as never);
}
