/**
 * Автоответ ночью и в выходной (16.12, «Распределение»): клиент пишет, когда бизнес закрыт → один раз за закрытый период
 * (ночь, выходной) текст из настроек бизнеса на языке клиента. Шаблон владельца, не ИИ.
 *
 * Никогда: в режиме истории (quiet), в ручном диалоге, клиенту, который попросил не писать, при паузе исходящих, если канал не
 * подключён, если окно 24 ч WhatsApp/Instagram закрыто (на входящем оно всегда открыто), если на сообщение уже ответили.
 * Отправка — обычным путём `sendMessage` (журнал, статус доставки).
 */
import { and, eq, gt } from "drizzle-orm";
import { db, schema } from "../db";
import { isOutboundPaused } from "../autopilot/pause";
import { channelReady } from "./channels";
import { claim, unclaim } from "./claims";
import { routingSettings } from "./routing";
import { closedPeriodKey } from "./working-hours";

export type AutoReplyOutcome = { status: "sent" | "skipped"; reason?: string };

export async function routingAutoReply(conversationId: string, at: Date): Promise<AutoReplyOutcome> {
  const { isManualConversation, sendMessage } = await import("./service");
  const [conv] = await db().select().from(schema.conversations).where(eq(schema.conversations.id, conversationId));
  if (!conv) return { status: "skipped", reason: "диалог не найден" };
  const cfg = await routingSettings(conv.business);
  if (!cfg.autoReplyOn) return { status: "skipped", reason: "автоответ выключен" };
  const period = closedPeriodKey(at, cfg.hours);
  if (!period) return { status: "skipped", reason: "рабочее время" };
  if (isManualConversation(conv) || conv.channel === "phone" || conv.channel === "web") return { status: "skipped", reason: "ручной диалог" };
  if ((conv.channel === "whatsapp" || conv.channel === "instagram") && conv.windowEndsAt && conv.windowEndsAt < new Date()) return { status: "skipped", reason: "окно 24 ч закрыто" };
  const [contact] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, conv.contactId));
  if (!contact) return { status: "skipped", reason: "клиент не найден" };
  if (contact.unsubscribedAt) return { status: "skipped", reason: "клиент попросил не писать" };
  // 16.12: первый ответ новой заявке пишет ИИ («Распределение» → ИИ-ответ): шаблон «закрыты, ответим утром» не уходит вторым
  if (await (await import("../messaging/first-reply")).firstReplyCase(conv.id)) return { status: "skipped", reason: "первый ответ пишет ИИ" };
  const text = (contact.language === "lv" ? cfg.autoReply.lv || cfg.autoReply.ru : cfg.autoReply.ru || cfg.autoReply.lv).trim();
  if (!text) return { status: "skipped", reason: "текст автоответа не задан" };
  const [answered] = await db().select({ id: schema.messages.id }).from(schema.messages)
    .where(and(eq(schema.messages.conversationId, conv.id), eq(schema.messages.direction, "out"), gt(schema.messages.createdAt, new Date(at.getTime() - 1000)))).limit(1);
  if (answered) return { status: "skipped", reason: "на сообщение уже ответили" };
  if (await isOutboundPaused()) return { status: "skipped", reason: "пауза исходящих" };
  if (!(await channelReady(conv.business, conv.channel))) return { status: "skipped", reason: "канал не подключён" };
  const ref = `autoreply:${conv.id}:${period}`;
  if (!(await claim(ref))) return { status: "skipped", reason: "автоответ за эту ночь уже отправлен" };
  const r = await sendMessage(conv.id, text, { actor: "automation" });
  if (r.message.delivery === "failed") { await unclaim(ref); return { status: "skipped", reason: r.message.error ?? "канал вернул ошибку" }; }
  // Автоответ не снимает «ждёт ответа»: таймер первого ответа ждёт открытия.
  return { status: "sent" };
}
