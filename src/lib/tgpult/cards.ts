/**
 * Telegram-карточки решений: связь «сообщение бота → решение» и ответ на сообщение как комментарий (03-spec §4.3, §7.2).
 *
 * Глеб отвечает на карточку (или на «Комментарий» под ней, или на «Одобрено / Отклонено») текстом или голосом. Пока карточка ждёт —
 * ответ закрывает её как «Нет» с его текстом (так же, как «Комментарий» на сайте). Уже решённую — ответ добавляет пожелание к решению
 * («Да» + комментарий). Всё идёт через `approval.decide` и `onApprovalDecided`, оттуда комментарий попадает к агенту `feedback_to_rule`.
 * Связь хранится в `settings` (`tg.card:<чат>:<сообщение>`), 14 дней.
 */
import { sql } from "drizzle-orm";
import { db } from "../db";
import type { Session } from "../auth";
import type { User } from "../db/schema";
import type { Locale } from "../locale";
import { esc, linkLine, row, say, urlButton } from "./io";
import { chatRoute } from "./money";
import { moneyLimitCents } from "./pin";
import { approvalsPort, type ApprovalView } from "./ports";
import { safeTexts } from "./pii";
import { localeOf, tr } from "./strings";

export type CardRef = { approvalId: string; mode: "card" | "comment" | "after"; at: number };
const key = (chatId: string, messageId: number) => `tg.card:${chatId}:${messageId}`;
const TTL_DAYS = 14;

export async function rememberCard(chatId: string, messageId: number | null, ref: Omit<CardRef, "at">): Promise<void> {
  if (messageId == null) return;
  await db().execute(sql`
    insert into settings (key, business, value, updated_at) values (${key(chatId, messageId)}, null, ${JSON.stringify({ ...ref, at: Date.now() })}::jsonb, now())
    on conflict (key, (coalesce(business, ''))) do update set value = excluded.value, updated_at = now()`);
}

export async function cardRefOf(chatId: string, messageId: number): Promise<CardRef | null> {
  const r = await db().execute(sql`select value from settings where key = ${key(chatId, messageId)} and coalesce(business, '') = '' limit 1`);
  const v = (r as unknown as { value: CardRef }[])[0]?.value;
  return v && Date.now() - v.at < TTL_DAYS * 86_400_000 ? v : null;
}

/** Старые связи не нужны: чистим раз в тик. */
export async function pruneCards(now = new Date()): Promise<number> {
  const r = await db().execute(sql`delete from settings where key like 'tg.card:%' and updated_at < ${new Date(now.getTime() - TTL_DAYS * 86_400_000).toISOString()}::timestamptz returning 1`);
  return (r as unknown as unknown[]).length;
}

/** Заголовок решения для сообщения в Telegram без клиента Polar (S7). */
export const tgTitle = (a: Pick<ApprovalView, "business" | "kind" | "title" | "summary">, locale: Locale = "ru") => safeTexts(a, locale).title;

/** Голос не принимаем, если ответ относится к решению с клиентом Polar: внешний сервис распознавания не должен слышать о клиентах (S10). */
export async function voiceAllowedFor(chatId: string, replyTo: number | undefined, session: Session): Promise<boolean> {
  if (replyTo == null) return true;
  const ref = await cardRefOf(chatId, replyTo);
  if (!ref) return true;
  const a = await approvalsPort()?.get(ref.approvalId, session);
  return !a || !safeTexts({ business: a.business, kind: a.kind, title: a.title }).hidden;
}

/**
 * Ответ на сообщение бота. Возвращает true, если это было решение (комментарий принят или отказано словами).
 * `canDecide` приходит от вызывающего (права решать: свои или делегат).
 */
export async function handleCardReply(chatId: string, user: User, session: Session, replyTo: number, text: string, canDecide: (a: ApprovalView) => Promise<boolean>): Promise<boolean> {
  const ref = await cardRefOf(chatId, replyTo);
  if (!ref) return false;
  const L = localeOf(user);
  const port = approvalsPort();
  if (!port) return void await say(chatId, esc(tr(L, "card.comment.late"))), true;
  const a = await port.get(ref.approvalId, session);
  if (!a) return void await say(chatId, "Решение не найдено: возможно, его удалили."), true;
  const comment = text.trim().slice(0, 2000);
  if (!comment) return true;
  const path = a.href || `/decisions?open=${a.id}`;
  if (a.status === "pending") {
    if (chatRoute(a, await moneyLimitCents()).mode === "panel" || !(await canDecide(a))) {
      await say(chatId, `${esc(tr(L, "card.openonly"))}${linkLine(path)}`, [row(urlButton(tr(L, "btn.open"), path))]);
      return true;
    }
    try {
      await port.decide(session, a.id, "reject", { via: "telegram", comment, reason: "Нужна правка" });
      const { aiWillLearn } = await import("../ai/loop");
      await say(chatId, `${esc(tr(L, "card.comment.saved"))}${aiWillLearn(a.kind) ? ` ${esc(tr(L, "card.comment.learn"))}` : ""}`);
    } catch (e) {
      await say(chatId, `⚠️ ${esc((e as Error).message.slice(0, 180))}`);
    }
    return true;
  }
  const r = (await port.addComment?.(session, a.id, comment, "telegram")) ?? "none";
  await say(chatId, esc(tr(L, r === "added" ? "card.comment.added" : "card.comment.late")));
  return true;
}
