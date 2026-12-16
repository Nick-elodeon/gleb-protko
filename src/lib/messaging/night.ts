/**
 * Night auto-reply (package 5A, SPEC §6 #39, D-29): a client writes in the quiet window (default 22:00–08:00, Riga) → ONE template
 * «получили, ответим утром» in the client's language. The text is a template (never AI text, no prices, no promises of a time
 * other than «утром») and it says plainly that it is an auto-reply. Off by default (level 0); the owner turns it on in «Автопилот».
 * Levels: 0/1 — nothing; 2–3 — the text waits in «Отправить вручную»; 4 — sent through the connected channel (else the same task).
 * Once per dialog per night; never when a person already answered.
 */
import { and, eq, gt } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business, RuleLevel } from "../db/schema";
import { isOutboundPaused } from "../autopilot/pause";
import { channelReady } from "../crm/channels";
import { claim, unclaim } from "../crm/claims";
import { createAutoTask, inWindow } from "../crm/tasks";
import { isManualConversation, sendMessage } from "../crm/service";
import { addRigaDays, ymd } from "../time";
import { fmt } from "../format";

type Lang = "ru" | "lv" | "en";
const BRAND: Record<Business, string> = { polar: "Polar Recovery Club", homestory: "HomeStory" };

/** The templates: no ИИ, no prices. The first sentence is the disclosure. */
export const NIGHT_TEXTS: Record<Lang, string> = {
  ru: "Это автоответ {бренд}: мы получили ваше сообщение и ответим утром. Автоответ отправлен системой, а не человеком.",
  lv: "Šī ir {бренд} automātiskā atbilde: mēs saņēmām jūsu ziņu un atbildēsim no rīta. Automātisko atbildi nosūtīja sistēma, nevis cilvēks.",
  en: "This is an automatic reply from {бренд}: we received your message and will answer in the morning. It was sent by a system, not by a person.",
};

export const nightText = (lang: string, business: Business, override?: string): string =>
  (override && override.trim() ? override : NIGHT_TEXTS[(lang as Lang) in NIGHT_TEXTS ? (lang as Lang) : "ru"]).replace(/\{бренд\}/g, BRAND[business]);

/** Is `at` inside the quiet window [from, to) in Riga hours (from > to wraps midnight)? */
export function inQuietWindow(at: Date, from = 22, to = 8): boolean {
  const h = Number(fmt(at, "H"));
  return from > to ? h >= from || h < to : h >= from && h < to;
}

/** The night an instant belongs to: the Riga date on which the window started (00:00–07:59 belongs to the previous date). */
export function nightKey(at: Date, from = 22, to = 8): string {
  const h = Number(fmt(at, "H"));
  return from > to && h < to ? ymd(addRigaDays(at, -1)) : ymd(at);
}

export type NightOutcome = { status: "sent" | "task" | "skipped"; reason?: string };

export async function nightAutoreply(conversationId: string, level: RuleLevel, at: Date, params: { quietFrom?: number; quietTo?: number; text?: string } = {}): Promise<NightOutcome> {
  if (level <= 1) return { status: "skipped", reason: level === 0 ? "Режим «Вручную»: автоответ выключен" : "Режим «Только напомнить»: автоответ не отправляется" };
  const from = Number.isFinite(Number(params.quietFrom)) ? Number(params.quietFrom) : 22, to = Number.isFinite(Number(params.quietTo)) ? Number(params.quietTo) : 8;
  if (!inQuietWindow(at, from, to)) return { status: "skipped", reason: "сообщение пришло вне окна тишины" };
  const [conv] = await db().select().from(schema.conversations).where(eq(schema.conversations.id, conversationId));
  if (!conv) return { status: "skipped", reason: "диалог не найден" };
  if (isManualConversation(conv)) return { status: "skipped", reason: "ручной диалог (записанный звонок)" };
  const [contact] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, conv.contactId));
  if (!contact) return { status: "skipped", reason: "клиент не найден" };
  if (contact.unsubscribedAt) return { status: "skipped", reason: "клиент попросил не писать: автоответ не отправляется" };
  // 16.12: автоответ по рабочим часам бизнеса («Настройки → Распределение») заменяет ночной; два автоответа клиенту не уходят.
  if ((await (await import("../crm/routing")).routingSettings(conv.business)).autoReplyOn) return { status: "skipped", reason: "включён автоответ в «Распределении»" };
  if (await (await import("./first-reply")).firstReplyCase(conv.id)) return { status: "skipped", reason: "первый ответ пишет ИИ" };
  // A person (or an earlier auto-reply) already answered after this message: nothing to say.
  const [answered] = await db().select({ id: schema.messages.id }).from(schema.messages)
    .where(and(eq(schema.messages.conversationId, conv.id), eq(schema.messages.direction, "out"), gt(schema.messages.createdAt, new Date(at.getTime() - 1000)))).limit(1);
  if (answered) return { status: "skipped", reason: "на сообщение уже ответили" };
  const ref = `night:${conv.id}:${nightKey(at, from, to)}`;
  const text = nightText(contact.language, conv.business, params.text);
  const task = async (why: string): Promise<NightOutcome> => {
    const t = await createAutoTask({
      refKey: ref, title: `Автоответ на ночное сообщение: ${contact.name || "клиент"}`, dueAt: await inWindow(at), business: conv.business,
      contactId: contact.id, draft: text, channel: conv.channel,
    });
    if (!t) return { status: "skipped", reason: "автоответ на эту ночь уже есть" };
    await claim(ref);
    return { status: "task", reason: why };
  };
  if (level < 4) return task("уровень «Спросить меня»: текст в «Отправить вручную»");
  if (await isOutboundPaused()) return task("пауза исходящих: текст в «Отправить вручную»");
  if (!(await channelReady(conv.business, conv.channel))) return task("канал не подключён: текст в «Отправить вручную»");
  if (!(await claim(ref))) return { status: "skipped", reason: "автоответ на эту ночь уже отправлен" };
  const r = await sendMessage(conv.id, text, { actor: "automation" });
  if (r.message.delivery === "failed") { await unclaim(ref); throw new Error(`Канал вернул ошибку: ${r.message.error ?? "неизвестно"}`); }
  return { status: "sent" };
}
