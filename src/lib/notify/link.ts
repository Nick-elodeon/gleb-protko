/**
 * «Привязать Telegram» (1C.3): a one-time code, 10 minutes, shown in Profile as `t.me/<bot>?start=<code>` and as text.
 * The bot calls consumeLinkCode() on `/start <code>`. A used code is cleared, so the second use is «unknown».
 */
import { randomInt } from "node:crypto";
import { and, eq, ne } from "drizzle-orm";
import { db, schema } from "../db";
import { mutate, userActor, withTx } from "../mutate";

export const LINK_TTL_MS = 10 * 60_000;
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I

export function newLinkCode(len = 8): string {
  return Array.from({ length: len }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
}

/** Issue a fresh code for the user (the previous one stops working). */
export async function createLinkCode(userId: string, now = new Date()): Promise<{ code: string; expiresAt: Date }> {
  const code = newLinkCode();
  const expiresAt = new Date(now.getTime() + LINK_TTL_MS);
  await db().update(schema.users).set({ telegramLinkCode: code, telegramLinkExpires: expiresAt }).where(eq(schema.users.id, userId));
  return { code, expiresAt };
}

export type LinkResult =
  | { status: "ok"; userId: string; name: string }
  | { status: "expired" }
  | { status: "unknown" };

/** Bind `chatId` to the owner of `code`. One chat belongs to one user: it is taken away from anyone else. */
export async function consumeLinkCode(code: string, chatId: string, now = new Date()): Promise<LinkResult> {
  const c = code.trim().toUpperCase();
  if (!/^[A-Z0-9]{4,16}$/.test(c)) return { status: "unknown" };
  // Critic P0-4: only a private chat is linked (group and channel ids are negative): a group must never act as a user.
  if (String(chatId).trim().startsWith("-")) return { status: "unknown" };
  const u = schema.users;
  return withTx(async (tx) => {
    const [row] = await tx.select().from(u).where(and(eq(u.telegramLinkCode, c), eq(u.active, true))).for("update");
    if (!row) return { status: "unknown" } as const;
    if (!row.telegramLinkExpires || row.telegramLinkExpires.getTime() < now.getTime()) {
      await tx.update(u).set({ telegramLinkCode: null, telegramLinkExpires: null }).where(eq(u.id, row.id));
      return { status: "expired" } as const;
    }
    await tx.update(u).set({ telegramChatId: null }).where(and(eq(u.telegramChatId, chatId), ne(u.id, row.id)));
    // S13: a (new) chat has not typed the PIN yet.
    await tx.update(u).set({ telegramChatId: chatId, telegramLinkCode: null, telegramLinkExpires: null, tgPinVerifiedAt: null }).where(eq(u.id, row.id));
    await mutate(tx, { entityType: "user", entityId: row.id, actor: userActor(row.id), changes: { telegram: [row.telegramChatId ? "linked" : null, "linked"] } });
    return { status: "ok", userId: row.id, name: row.name } as const;
  });
}

export async function unlinkTelegram(userId: string, actorId: string = userId): Promise<void> {
  await withTx(async (tx) => {
    await tx.update(schema.users).set({ telegramChatId: null, telegramLinkCode: null, telegramLinkExpires: null, tgPinVerifiedAt: null }).where(eq(schema.users.id, userId));
    await mutate(tx, { entityType: "user", entityId: userId, actor: userActor(actorId), changes: { telegram: ["linked", null] } });
  });
}
