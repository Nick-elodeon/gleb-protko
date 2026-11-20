/**
 * Digests 08:00 / 19:00 and the evening «Закрыть день»: `botTick(now)` is called by the worker every ~10 minutes and is
 * idempotent (one message per user per kind per day, claimed in `settings` as `tg.sent:<kind>:<day>:<userId>`).
 * The numbers come from 2C `digest()` through the port (the same fact list as the panel); the counts of the buttons from
 * `decisionsCount` and the approvals port. No port → nothing is sent (no invented numbers).
 */
import { and, eq, sql } from "drizzle-orm";
import { formatInTimeZone } from "date-fns-tz";
import { db, schema } from "../db";
import { sessionFromUser, type Session } from "../auth";
import type { User } from "../db/schema";
import { decisionsCount, decisionsFeed } from "../decisions/feed";
import { inQuietHours } from "../notify/telegram";
import { TZ, ymd } from "../time";
import { answer, esc, linkLine, row, say, urlButton } from "./io";
import { digestPort, type DigestKind } from "./ports";
import { greenFor } from "./approvals";
import { renderBrief, renderDigest } from "./render";
import { localeOf } from "./strings";
import { loadFeatureFlags } from "../auth/flags";
import { pruneCards } from "./cards";
import type { TgCallback } from "./types";

export const DIGEST_HOURS = { daily: 8, evening: 19, weekly: 9 } as const;
/** A tick later than this after the nominal time does not send (a morning digest at 15:00 is noise). */
const WINDOW_HOURS = 4;

async function claim(key: string): Promise<boolean> {
  const r = await db().execute(sql`
    insert into settings (key, business, value, updated_at) values (${key}, null, 'true'::jsonb, now())
    on conflict (key, (coalesce(business, ''))) do nothing returning 1`);
  return (r as unknown as unknown[]).length > 0;
}
const unclaim = (key: string) => db().execute(sql`delete from settings where key = ${key} and coalesce(business, '') = ''`);

export type DigestResult = "sent" | "no_chat" | "no_digest" | "empty" | "already";

/** Не больше двух сообщений-сводок в день владельцу (03-spec §10.3 П6): утренний бриф и вечерний итог. */
export const MAX_DIGESTS_PER_DAY = 2;

async function digestsToday(user: User, now: Date): Promise<number> {
  const r = await db().execute(sql`select count(*)::int as n from settings where coalesce(business, '') = ''
    and key in (${`tg.sent:daily:${ymd(now)}:${user.id}`}, ${`tg.sent:evening:${ymd(now)}:${user.id}`}, ${`tg.sent:weekly:${ymd(now)}:${user.id}`})`);
  return Number((r as unknown as { n: number }[])[0]?.n ?? 0);
}

/** The owner's brief of the new panel (`ui.owner_v2`): one message with numbers, top cards, what the AI did and the shadow line. */
async function sendBrief(user: User, kind: "daily" | "evening", now: Date, opts: { force?: boolean }): Promise<DigestResult> {
  const claimKey = `tg.sent:${kind}:${ymd(now)}:${user.id}`;
  if (!opts.force) {
    if ((await digestsToday(user, now)) >= MAX_DIGESTS_PER_DAY) return "already";
    if (!(await claim(claimKey))) return "already";
  }
  try {
    const { buildBrief } = await import("../digest/brief");
    const b = await buildBrief(user, kind, localeOf(user), now);
    const m = renderBrief(b, formatInTimeZone(now, TZ, "d.MM"));
    if (!(await say(user.telegramChatId!, m.html, m.keyboard))) { await unclaim(claimKey); return "no_chat"; }
    return "sent";
  } catch (e) {
    console.error("[pult] brief", (e as Error).message);
    await unclaim(claimKey);
    return "empty";
  }
}

/** The digest of the owner (or any user) now; `force` skips the daily claim. */
export async function sendDigest(user: User, kind: DigestKind, now = new Date(), opts: { force?: boolean } = {}): Promise<DigestResult> {
  if (!user.telegramChatId || !user.active) return "no_chat";
  // New panel: the owner gets the brief and the short evening summary (the weekly digest takes the place of the evening one on Sunday).
  if (user.role === "owner" && (kind === "daily" || kind === "evening" || kind === "weekly") && (await loadFeatureFlags())["ui.owner_v2"] === true) {
    if (kind === "weekly") return await sendWeeklyV2(user, now, opts);
    return sendBrief(user, kind, now, opts);
  }
  const port = digestPort();
  if (!port) return "no_digest";
  const claimKey = `tg.sent:${kind}:${ymd(now)}:${user.id}`;
  if (!opts.force && !(await claim(claimKey))) return "already";
  try {
    const s = await sessionFromUser(user);
    const facts = await port.build(kind, s);
    if (!facts?.lines.length) { await unclaim(claimKey); return "empty"; }
    const [decisions, green] = await Promise.all([decisionsCount(s), greenFor(s).then((l) => l.length)]);
    const m = renderDigest(kind, formatInTimeZone(now, TZ, "d.MM"), facts.lines, { decisions, green });
    if (!(await say(user.telegramChatId, m.html, m.keyboard))) { await unclaim(claimKey); return "no_chat"; }
    return "sent";
  } catch (e) {
    console.error("[pult] digest", (e as Error).message);
    await unclaim(claimKey);
    return "empty";
  }
}

/** The weekly digest in the new panel replaces the evening summary of Sunday (so that the owner never gets more than two messages a day). */
async function sendWeeklyV2(user: User, now: Date, opts: { force?: boolean }): Promise<DigestResult> {
  const port = digestPort();
  if (!port) return "no_digest";
  const claimKey = `tg.sent:weekly:${ymd(now)}:${user.id}`;
  if (!opts.force) {
    if ((await digestsToday(user, now)) >= MAX_DIGESTS_PER_DAY) return "already";
    if (!(await claim(claimKey))) return "already";
  }
  try {
    const s = await sessionFromUser(user);
    const facts = await port.build("weekly", s);
    if (!facts?.lines.length) { await unclaim(claimKey); return "empty"; }
    const [decisions, green] = await Promise.all([decisionsCount(s), greenFor(s).then((l) => l.length)]);
    const m = renderDigest("weekly", formatInTimeZone(now, TZ, "d.MM"), facts.lines, { decisions, green });
    if (!(await say(user.telegramChatId!, m.html, m.keyboard))) { await unclaim(claimKey); return "no_chat"; }
    return "sent";
  } catch (e) { console.error("[pult] weekly", (e as Error).message); await unclaim(claimKey); return "empty"; }
}

/** 19:00 to an employee: one tap to the «Закрыть день» screen (SPEC §3.12). */
export async function sendCloseDay(user: User, now = new Date()): Promise<DigestResult> {
  if (!user.telegramChatId || !user.active) return "no_chat";
  const key = `tg.sent:close_day:${ymd(now)}:${user.id}`;
  if (!(await claim(key))) return "already";
  const path = "/?close=day";
  if (!(await say(user.telegramChatId, `<b>Пора закрывать день</b>\nЗаймёт до 3 минут.${linkLine(path)}`, [row(urlButton("Закрыть день", path))]))) { await unclaim(key); return "no_chat"; }
  return "sent";
}

/** Worker entry: sends what is due now. Safe to call every few minutes. */
export async function botTick(now = new Date()): Promise<{ daily: number; evening: number; closeDay: number }> {
  const out = { daily: 0, evening: 0, closeDay: 0 };
  const hour = Number(formatInTimeZone(now, TZ, "H"));
  const dailyDue = hour >= DIGEST_HOURS.daily && hour < DIGEST_HOURS.daily + WINDOW_HOURS;
  const eveningDue = hour >= DIGEST_HOURS.evening && hour < DIGEST_HOURS.evening + WINDOW_HOURS;
  if (!dailyDue && !eveningDue) return out;
  await pruneCards(now).catch(() => undefined);
  const v2 = (await loadFeatureFlags())["ui.owner_v2"] === true;
  const sunday = formatInTimeZone(now, TZ, "i") === "7";
  const u = schema.users;
  const users = await db().select().from(u).where(and(eq(u.active, true), sql`${u.telegramChatId} is not null`));
  for (const user of users) {
    if (inQuietHours(user.quietHours, now)) continue;
    if (user.role === "owner") {
      if (dailyDue && (await sendDigest(user, "daily", now)) === "sent") out.daily++;
      if (eveningDue && (await sendDigest(user, v2 && sunday ? "weekly" : "evening", now)) === "sent") out.evening++;
    } else if (eveningDue && (user.role === "staff" || user.role === "manager")) {
      if ((await sendCloseDay(user, now)) === "sent") out.closeDay++;
    }
  }
  return out;
}

/** Weekly digest (2C `digest("weekly")`): Monday 09:00–13:00 Riga, owners only, once a week. Called by the worker next to `botTick`. */
export async function weeklyTick(now = new Date()): Promise<number> {
  const hour = Number(formatInTimeZone(now, TZ, "H"));
  if ((await loadFeatureFlags())["ui.owner_v2"] === true) return 0; // new panel: the weekly digest goes on Sunday evening instead of the evening summary
  if (formatInTimeZone(now, TZ, "i") !== "1" || hour < DIGEST_HOURS.weekly || hour >= DIGEST_HOURS.weekly + WINDOW_HOURS) return 0;
  const u = schema.users;
  const owners = await db().select().from(u).where(and(eq(u.active, true), eq(u.role, "owner"), sql`${u.telegramChatId} is not null`));
  let n = 0;
  for (const user of owners) {
    if (inQuietHours(user.quietHours, now)) continue;
    if ((await sendDigest(user, "weekly", now)) === "sent") n++;
  }
  return n;
}

/** `dg:dec` — «Решения (N)»: the top of «Ждут меня» in the chat, the rest in the panel. */
export async function handleDecisionsCallback(q: TgCallback, chatId: string, session: Session) {
  await answer(q.id);
  const items = (await decisionsFeed(session, "mine")).slice(0, 5);
  const total = await decisionsCount(session);
  if (!items.length) return void await say(chatId, "Ждущих решений нет ✅");
  const lines = items.map((i) => `• ${esc(i.title)}`);
  if (total > items.length) lines.push(`…и ещё ${total - items.length}`);
  await say(chatId, [`<b>Ждут вас: ${total}</b>`, ...lines].join("\n") + linkLine("/decisions"), [row(urlButton("Открыть «Решения»", "/decisions"))]);
}
