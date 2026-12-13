/**
 * Content autopilot in the owner's private bot chat (01.12: the SMM left, the panel is the whole content service).
 *  - Evening digest (19:00 Riga): every post of tomorrow with its preview and the buttons «Одобрить на HH:MM» / «Исправить» /
 *    «Отклонить» / «Открыть»; posts not ready yet and an empty week are said plainly.
 *  - Reminder (hourly, 08–21): a post due within 3 h and still without «Да» — once per post.
 *  - Missed slot: a post whose time passed without «Да» moves to the next free slot (its card follows), never published late by itself.
 * Never into the team group: only `users.telegramChatId` of owners. Nothing is published without the owner's button.
 */
import { t } from "@/i18n";
import { reelNeedsMontage } from "../reel-state";
import { and, asc, eq, gte, inArray, lt } from "drizzle-orm";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { db, schema } from "@/lib/db";
import type { Business, Post } from "@/lib/db/schema";
import { env } from "@/lib/env";
import * as tgm from "@/lib/telegram";
import { FORMAT_LABEL, logEvent, nextSlot, sendPreview } from "@/lib/posts";
import { livePost } from "@/lib/content/live-posts";

const BRAND: Record<Business, string> = { homestory: "HomeStory", polar: "Polar" };
const WAITING = ["draft", "ready", "pending_approval"] as const;
const H = 3_600_000;

export async function ownerChats(): Promise<string[]> {
  const rows = await db().select({ chat: schema.users.telegramChatId }).from(schema.users).where(and(eq(schema.users.role, "owner"), eq(schema.users.active, true)));
  return [...new Set(rows.map((r) => r.chat).filter((c): c is string => !!c))];
}

const tz = () => env().TZ_BUSINESS;
const hhmm = (d: Date) => formatInTimeZone(d, tz(), "HH:mm");
const dayLabel = (d: Date) => formatInTimeZone(d, tz(), "dd.MM");

export function digestKeyboard(postId: string, at: Date | null): tgm.Keyboard {
  return [
    [{ text: at ? `✅ Одобрить на ${hhmm(at)}` : "✅ Одобрить в слот", callback_data: `slot:${postId}` }, { text: "✏️ Исправить", callback_data: `edit:${postId}` }],
    [{ text: "❌ Отклонить", callback_data: `rej:${postId}` }, { text: "🖥 Открыть", url: `${env().APP_URL}/content/posts/${postId}` }],
  ];
}

/** Riga day [start, end) that is `offset` days from `now`. */
export function rigaDay(now: Date, offset: number): { start: Date; end: Date; ymd: string } {
  const ymd0 = formatInTimeZone(now, tz(), "yyyy-MM-dd");
  const base = new Date(`${ymd0}T12:00:00Z`);
  base.setUTCDate(base.getUTCDate() + offset);
  const ymd = base.toISOString().slice(0, 10);
  const next = new Date(base); next.setUTCDate(next.getUTCDate() + 1);
  return { start: fromZonedTime(`${ymd}T00:00:00`, tz()), end: fromZonedTime(`${next.toISOString().slice(0, 10)}T00:00:00`, tz()), ymd };
}

const isReady = (p: Post) => p.outputAssetIds.length > 0 && (p.status === "ready" || p.status === "pending_approval");

/** A post whose time passed without «Да»: next free slot, the pending card follows. Returns the new time or null. */
export async function moveMissed(p: Post, now = new Date()): Promise<Date | null> {
  if (!p.scheduledAt || p.scheduledAt.getTime() > now.getTime() || !(WAITING as readonly string[]).includes(p.status)) return null;
  const at = await nextSlot(p.format, now, p.business).catch(() => null);
  if (!at) return null;
  await db().update(schema.posts).set({ scheduledAt: at, updatedAt: new Date() }).where(eq(schema.posts.id, p.id));
  const [ap] = await db().select().from(schema.approvals).where(and(eq(schema.approvals.kind, "post.publish"), eq(schema.approvals.entityId, p.id), eq(schema.approvals.status, "pending")));
  if (ap) {
    const pl = { ...((ap.payload ?? {}) as Record<string, unknown>), when: at.toISOString() };
    await db().update(schema.approvals).set({ payload: pl }).where(eq(schema.approvals.id, ap.id));
  }
  await logEvent(p.id, "slot_moved", `Время прошло без «Да» → ${at.toISOString()}`);
  return at;
}

export type DigestResult = { chats: number; previews: number; notReady: number; moved: number; empty: Business[] };

export async function runEveningDigest(now = new Date()): Promise<DigestResult> {
  const chats = await ownerChats();
  const res: DigestResult = { chats: chats.length, previews: 0, notReady: 0, moved: 0, empty: [] };
  if (!chats.length) return res;
  // missed posts first (they land in the coming slots and may join tomorrow)
  const missed = await db().select().from(schema.posts).where(and(inArray(schema.posts.status, [...WAITING]), livePost(), lt(schema.posts.scheduledAt, now)));
  for (const p of missed) if (await moveMissed(p, now)) res.moved++;

  const tomorrow = rigaDay(now, 1);
  const posts = await db().select().from(schema.posts)
    .where(and(inArray(schema.posts.status, [...WAITING, "scheduled", "approved"]), livePost(), gte(schema.posts.scheduledAt, tomorrow.start), lt(schema.posts.scheduledAt, tomorrow.end)))
    .orderBy(asc(schema.posts.scheduledAt));
  const week = rigaDay(now, 7);
  const ahead = await db().select({ business: schema.posts.business }).from(schema.posts)
    .where(and(inArray(schema.posts.status, [...WAITING, "scheduled", "approved"]), livePost(), gte(schema.posts.scheduledAt, now), lt(schema.posts.scheduledAt, week.end)));
  const ideasAhead = await db().select({ business: schema.contentIdeas.business }).from(schema.contentIdeas)
    .where(and(eq(schema.contentIdeas.status, "planned"), gte(schema.contentIdeas.plannedAt, now), lt(schema.contentIdeas.plannedAt, week.end)));
  for (const b of ["homestory", "polar"] as Business[]) {
    if (ahead.filter((r) => r.business === b).length + ideasAhead.filter((r) => r.business === b).length === 0) res.empty.push(b);
  }

  const approved = posts.filter((p) => p.status === "scheduled" || p.status === "approved");
  const waiting = posts.filter((p) => !approved.includes(p));
  const lines = [`<b>Контент на завтра, ${dayLabel(tomorrow.start)}</b>`];
  if (!posts.length) lines.push("Завтра публикаций нет.");
  for (const p of approved) lines.push(`✅ ${BRAND[p.business]} · ${FORMAT_LABEL[p.format]} · ${hhmm(p.scheduledAt!)} — уже одобрен`);
  for (const p of waiting) if (!isReady(p)) lines.push(`⏳ ${BRAND[p.business]} · ${FORMAT_LABEL[p.format]} · ${hhmm(p.scheduledAt!)} — ${reelNeedsMontage(p) ? t("content.digest.needsMontage") : `ещё не готов (${tgm.escapeHtml(p.error ?? "пишется")})`}`);
  if (res.moved) lines.push(`↪️ Перенесено в ближайшие слоты (время прошло без «Да»): ${res.moved}`);
  if (res.empty.length) lines.push(`⚠️ На неделю вперёд нет ни постов, ни плана: ${res.empty.map((b) => BRAND[b]).join(", ")}. План на неделю строится по четвергам.`);
  const ready = waiting.filter(isReady);
  if (ready.length) lines.push(`Ниже ${ready.length} на одобрение — кнопка ставит пост на его время.`);

  for (const chat of chats) {
    await tgm.sendText(chat, lines.join("\n"));
    for (const p of ready) {
      try {
        await sendPreview(p.id, chat, { keyboard: digestKeyboard(p.id, p.scheduledAt), title: `<b>${BRAND[p.business]}</b> · ${dayLabel(p.scheduledAt!)} ${hhmm(p.scheduledAt!)}` });
        res.previews++;
      } catch (e) {
        console.error("[content-digest] preview", p.id, (e as Error).message);
        await tgm.sendText(chat, `Не удалось показать превью ${BRAND[p.business]} ${hhmm(p.scheduledAt!)} — откройте в панели.`, [[{ text: "🖥 Открыть", url: `${env().APP_URL}/content/posts/${p.id}` }]]).catch(() => {});
      }
    }
  }
  res.notReady = waiting.length - ready.length;
  return res;
}

/** Hourly: a ready post due within 3 h and still without «Да» — one reminder per post. Missed ones move to the next slot. */
export async function runSlotReminders(now = new Date()): Promise<{ reminded: number; moved: number }> {
  const out = { reminded: 0, moved: 0 };
  const chats = await ownerChats();
  if (!chats.length) return out;
  const missed = await db().select().from(schema.posts).where(and(inArray(schema.posts.status, [...WAITING]), livePost(), lt(schema.posts.scheduledAt, now)));
  for (const p of missed) if (await moveMissed(p, now)) out.moved++;
  const soon = await db().select().from(schema.posts)
    .where(and(inArray(schema.posts.status, ["ready", "pending_approval"]), livePost(), gte(schema.posts.scheduledAt, now), lt(schema.posts.scheduledAt, new Date(now.getTime() + 3 * H))));
  if (!soon.length) return out;
  const done = await db().select({ postId: schema.postEvents.postId }).from(schema.postEvents)
    .where(and(inArray(schema.postEvents.postId, soon.map((p) => p.id)), eq(schema.postEvents.type, "slot_reminder")));
  const seen = new Set(done.map((d) => d.postId));
  for (const p of soon.filter((x) => isReady(x) && !seen.has(x.id))) {
    for (const chat of chats) {
      await tgm.sendText(chat, `⏰ <b>${BRAND[p.business]}</b> · ${FORMAT_LABEL[p.format]} в ${hhmm(p.scheduledAt!)} ещё ждёт вашего «Да». Без него не выйдет.`, digestKeyboard(p.id, p.scheduledAt));
    }
    await logEvent(p.id, "slot_reminder", "Telegram");
    out.reminded++;
  }
  return out;
}
