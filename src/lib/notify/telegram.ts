/**
 * Telegram delivery of personal notifications (1C.4).
 *
 *   deliverTelegram(notificationId) — sends one notification to the user's linked chat, respecting notify_mode
 *                                     (instant / important / hourly) and quiet hours (Europe/Riga). Idempotent.
 *   flushDeferred(now)              — sends what was held back (quiet hours over, hourly digest). Worker: every 15 min
 *                                     (scheduling requested from the integrator, see docs/council/requests-w1.md).
 *
 * The network goes through a replaceable transport: without TELEGRAM_BOT_TOKEN there is no transport and nothing is
 * sent (the web shows «Telegram не подключён»); tests install a fake with setTelegramTransport().
 */
import { and, asc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { formatInTimeZone } from "date-fns-tz";
import { db, schema } from "../db";
import type { NotificationKind, User } from "../db/schema";
import { env } from "../env";
import { entityHref, isEntityType } from "../entities";
import { TZ } from "../time";
import * as tgm from "../telegram";
import { telegramSafe } from "./pii";
import { normalizeLocale } from "../locale";

type Notification = typeof schema.notifications.$inferSelect;

export type TgKeyboard = tgm.Keyboard;
export type TgTransport = {
  send(chatId: string, html: string, keyboard?: TgKeyboard): Promise<{ message_id: number }>;
  answer(callbackId: string, text?: string): Promise<void>;
  clearKeyboard(chatId: string, messageId: number): Promise<void>;
  /** Replace the buttons under a message (the brief keeps the cards that are still open). Optional: a transport without it clears the keyboard. */
  editKeyboard?(chatId: string, messageId: number, keyboard: TgKeyboard): Promise<void>;
  /** Delete a message in the chat (the PIN the user typed, S13). Returns false when Telegram refuses. Optional: a transport without it cannot delete. */
  deleteMessage?(chatId: string, messageId: number): Promise<boolean>;
  /** Send a picture with a short caption (the frame of a montaged video under «Опубликовать ролик?»). Optional: a transport without it sends text only. */
  sendPhoto?(chatId: string, jpeg: Buffer, caption: string): Promise<{ message_id: number }>;
};

const realTransport: TgTransport = {
  send: (chatId, html, keyboard) => tgm.sendText(chatId, html, keyboard),
  answer: async (id, text) => { await tgm.answerCallback(id, text); },
  clearKeyboard: async (chatId, messageId) => { await tgm.editKeyboard(chatId, messageId, null); },
  editKeyboard: async (chatId, messageId, keyboard) => { await tgm.editKeyboard(chatId, messageId, keyboard.length ? keyboard : null); },
  deleteMessage: async (chatId, messageId) => { try { return (await tgm.tg<boolean>("deleteMessage", { chat_id: chatId, message_id: messageId })) === true; } catch { return false; } },
  sendPhoto: (chatId, jpeg, caption) => tgm.sendPhotoBuffer(chatId, jpeg, caption),
};

let override: TgTransport | null | undefined;
/** Tests and scripts: install a fake transport (or `null` = «not configured»); `undefined` restores the default. */
export function setTelegramTransport(t: TgTransport | null | undefined) { override = t; }
/** The transport in use, or null when the bot has no token. */
export function telegramTransport(): TgTransport | null {
  if (override !== undefined) return override;
  return env().TELEGRAM_BOT_TOKEN ? realTransport : null;
}
export const telegramConfigured = () => telegramTransport() !== null;

/** Bot username for t.me links: TELEGRAM_BOT_USERNAME, or getMe once per process. */
let botName: string | null | undefined;
export async function botUsername(): Promise<string | null> {
  const fromEnv = env().TELEGRAM_BOT_USERNAME?.replace(/^@/, "").trim();
  if (fromEnv) return fromEnv;
  if (botName !== undefined) return botName;
  if (!env().TELEGRAM_BOT_TOKEN) return null;
  try { botName = (await tgm.tg<{ username?: string }>("getMe", {})).username ?? null; } catch { botName = null; }
  return botName;
}

// ------------------------------------------------------------------ policy

/** «Только упоминания и назначения» (important) still gets these. */
export const IMPORTANT_KINDS: NotificationKind[] = ["assigned", "mentioned", "review_requested", "review_done", "approval_requested", "run_failed", "ops_alert", "lead_unrouted", "security_alert", "client_unsubscribed", "conversation_assigned"];
/**
 * 16.12 «Входящие»: every client message / new request is a phone push (web push), never a Telegram message — Telegram stays for
 * the important kinds (assignment, unrouted lead…). These rows are not sent, not deferred and not put in the hourly digest.
 */
export const PUSH_ONLY_KINDS: NotificationKind[] = ["new_message", "lead", "ai_reply"];
/** Critical kinds (critic P1-22; M1-10 marketing alarms 2, 3, 6, 7): never skipped by the notify mode, never held back by quiet hours or the hourly digest. */
export const CRITICAL_KINDS: NotificationKind[] = ["ops_alert", "mkt_alarm", "mkt_autopause", "mkt_connection", "mkt_killswitch"];
export type NotifyMode = "instant" | "important" | "hourly";
export const NOTIFY_MODES: { value: NotifyMode; label: string; hint: string }[] = [
  { value: "instant", label: "Сразу", hint: "Каждое уведомление приходит сразу" },
  { value: "important", label: "Только упоминания и назначения", hint: "Комментарии и сводки остаются в «Решениях»" },
  { value: "hourly", label: "Раз в час", hint: "Одно сообщение со всем, что накопилось" },
];

const minutes = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return (h || 0) * 60 + (m || 0); };
/** Quiet hours in Riga time; a window may cross midnight (22:00–08:00). */
export function inQuietHours(q: { from: string; to: string } | null | undefined, now: Date): boolean {
  if (!q?.from || !q?.to) return false;
  const cur = minutes(formatInTimeZone(now, TZ, "HH:mm"));
  const a = minutes(q.from), b = minutes(q.to);
  if (a === b) return false;
  return a < b ? cur >= a && cur < b : cur >= a || cur < b;
}

export type Decision = "send" | "defer" | "skip";
export function deliveryDecision(u: Pick<User, "notifyMode" | "quietHours">, kind: NotificationKind, now: Date): Decision {
  if (CRITICAL_KINDS.includes(kind)) return "send";
  if (PUSH_ONLY_KINDS.includes(kind)) return "skip";
  const mode = (u.notifyMode as NotifyMode) || "instant";
  if (CRITICAL_KINDS.includes(kind)) return "send";
  if (mode === "important" && !IMPORTANT_KINDS.includes(kind)) return "skip";
  if (inQuietHours(u.quietHours, now)) return "defer";
  if (mode === "hourly") return "defer";
  return "send";
}

// ------------------------------------------------------------------ message

const appUrl = () => env().APP_URL.replace(/\/$/, "");
/** Telegram accepts only public http(s) URLs in buttons: on localhost the link goes into the text instead. */
const publicUrl = () => /^https:\/\//.test(appUrl()) && !/localhost|127\.0\.0\.1/.test(appUrl());

export function notificationHref(n: Pick<Notification, "entityType" | "entityId" | "dedupeKey" | "kind">): string {
  // «Передайте дела» (0026): ключ `handover:<id человека>:<время>`; человека открывает экран «Команда».
  const who = n.kind === "team_handover" ? /^handover:([0-9a-f-]{36}):/.exec(n.dedupeKey ?? "")?.[1] : null;
  if (who) return `/settings/team?handover=${who}`;
  // 0062 «Ждёт доработки»: the queue tab of «Правила расчёта»
  if (n.kind === "estimate_method_request") return "/orders/estimates/rules?tab=queue";
  if (n.entityType && n.entityId && isEntityType(n.entityType)) {
    try { return entityHref(n.entityType, n.entityId); } catch { /* fall through */ }
  }
  return "/decisions";
}

/** Text and keyboard of one notification. Callback data carries only the notification id (rights are checked on press). */
export function renderNotification(n: Notification): { html: string; keyboard: TgKeyboard } {
  const url = `${appUrl()}${notificationHref(n)}`;
  const lines = [`<b>${tgm.escapeHtml(n.title)}</b>`];
  if (n.body) lines.push(tgm.escapeHtml(n.body));
  if (n.kind === "mentioned" || n.kind === "commented") lines.push("<i>Ответьте на это сообщение — ответ станет комментарием.</i>");
  if (!publicUrl()) lines.push(tgm.escapeHtml(url));
  const row: tgm.InlineButton[] = [];
  for (const a of n.actions ?? []) {
    if (a.key === "open") { if (publicUrl()) row.push({ text: a.label, url }); continue; }
    row.push({ text: a.label, callback_data: `n:${n.id}:${a.key}` });
  }
  return { html: lines.join("\n"), keyboard: row.length ? [row] : [] };
}

export type DeliveryResult = "sent" | "already" | "no_chat" | "not_configured" | "deferred" | "skipped" | "missing" | "error";

/** Deliver one notification to Telegram now (or hold it back by the user's settings). */
export async function deliverTelegram(notificationId: string, now = new Date()): Promise<DeliveryResult> {
  const n = schema.notifications;
  const [row] = await db().select({ n, u: schema.users }).from(n).innerJoin(schema.users, eq(schema.users.id, n.userId)).where(eq(n.id, notificationId));
  if (!row) return "missing";
  if (row.n.deliveredTgAt) return "already";
  if (row.n.resolvedAt) return "skipped";
  if (!row.u.telegramChatId || !row.u.active) return "no_chat";
  const t = telegramTransport();
  if (!t) return "not_configured";
  const d = deliveryDecision(row.u, row.n.kind, now);
  if (d === "skip") return "skipped";
  if (d === "defer") return "deferred";
  // Claim first: two parallel deliveries send once.
  const [claimed] = await db().update(n).set({ deliveredTgAt: now }).where(and(eq(n.id, notificationId), isNull(n.deliveredTgAt))).returning({ id: n.id });
  if (!claimed) return "already";
  try {
    const { html, keyboard } = renderNotification(await telegramSafe(row.n, normalizeLocale(row.u.locale)));
    const m = await t.send(row.u.telegramChatId, html, keyboard.length ? keyboard : undefined);
    await db().update(n).set({ tgMessageId: String(m.message_id) }).where(eq(n.id, notificationId));
    return "sent";
  } catch (e) {
    console.error("[notify] telegram", (e as Error).message);
    await db().update(n).set({ deliveredTgAt: null }).where(eq(n.id, notificationId));
    return "error";
  }
}

/** Ids of notifications about an entity created since `since` and not yet sent (written by services that call notify() directly). */
export async function undeliveredSince(entity: { type: string; id: string }, since: Date): Promise<string[]> {
  const n = schema.notifications;
  const rows = await db().select({ id: n.id }).from(n)
    .where(and(eq(n.entityType, entity.type), eq(n.entityId, entity.id), isNull(n.deliveredTgAt), gt(n.createdAt, new Date(since.getTime() - 1000))));
  return rows.map((r) => r.id);
}

/** Fire-and-forget delivery after the transaction commits. Never throws. */
export async function deliverMany(ids: string[]): Promise<DeliveryResult[]> {
  const out: DeliveryResult[] = [];
  for (const id of ids) {
    out.push(await deliverTelegram(id).catch(() => "error" as const));
    // 0058: the same notification also goes to the phone (web push) when its kind is eligible
    await (await import("../push/deliver")).deliverPush(id).catch(() => undefined);
  }
  return out;
}

/**
 * Send what was held back: individual messages after quiet hours (instant/important), one digest per user for hourly.
 * Looks back 24 hours; resolved notifications are not sent.
 */
export async function flushDeferred(now = new Date()): Promise<{ sent: number; digests: number }> {
  const t = telegramTransport();
  if (!t) return { sent: 0, digests: 0 };
  const n = schema.notifications;
  const users = await db().select().from(schema.users).where(and(eq(schema.users.active, true), sql`${schema.users.telegramChatId} is not null`));
  let sent = 0, digests = 0;
  for (const u of users) {
    if (inQuietHours(u.quietHours, now)) continue;
    const pending = await db().select().from(n).where(and(eq(n.userId, u.id), isNull(n.deliveredTgAt), isNull(n.resolvedAt), gt(n.createdAt, new Date(now.getTime() - 24 * 3600_000))))
      .orderBy(asc(n.createdAt)).limit(50);
    const mode = (u.notifyMode as NotifyMode) || "instant";
    const list = pending.filter((p) => !PUSH_ONLY_KINDS.includes(p.kind) && (mode !== "important" || IMPORTANT_KINDS.includes(p.kind)));
    if (!list.length) continue;
    if (mode !== "hourly") {
      for (const p of list) if ((await deliverTelegram(p.id, now)) === "sent") sent++;
      continue;
    }
    // Hourly digest: at most once an hour.
    const [last] = await db().select({ at: n.deliveredTgAt }).from(n).where(and(eq(n.userId, u.id), sql`${n.deliveredTgAt} is not null`)).orderBy(sql`${n.deliveredTgAt} desc`).limit(1);
    if (last?.at && now.getTime() - last.at.getTime() < 55 * 60_000) continue;
    const ids = list.map((p) => p.id);
    const claimed = await db().update(n).set({ deliveredTgAt: now }).where(and(inArray(n.id, ids), isNull(n.deliveredTgAt))).returning({ id: n.id });
    if (!claimed.length) continue;
    const items = await Promise.all(list.filter((p) => claimed.some((c) => c.id === p.id)).map((p) => telegramSafe(p, normalizeLocale(u.locale))));
    const html = [`<b>За час: ${items.length}</b>`, ...items.slice(0, 15).map((p) => `• ${tgm.escapeHtml(p.title)}`), items.length > 15 ? `…и ещё ${items.length - 15}` : "", `${appUrl()}/decisions`].filter(Boolean).join("\n");
    try { await t.send(u.telegramChatId!, html); digests++; } catch { await db().update(n).set({ deliveredTgAt: null }).where(inArray(n.id, ids)); }
  }
  return { sent, digests };
}
