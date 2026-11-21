/**
 * S14 + ИИ (вынесено из `consent/`: код согласий не импортирует модуль ИИ, страж 4C): серые случаи отписки (правила не уверены, `classifyUnsubscribe` → gray) для HomeStory разбирает быстрая модель.
 * Только через общий контур ИИ: `runAgent` → шлюз (пауза, ключ, бюджет месяца и агента, журнал `ai_runs`, маскирование имён и телефонов).
 *
 * Polar: модель НЕ вызывается никогда, при любом флаге (`ai.polar_triage_text` здесь не действует): отписка Polar решается только правилами.
 * Проверка здесь жёсткая (бизнес диалога + `hasPolarClient`), поверх неё шлюз и `runAgent` ещё раз проверяют `polarTextBlocked`.
 *
 * Модель недоступна (выключена, бюджет, сбой, неверный ответ) → null: вызывающий ведёт себя как без ИИ (решение человеку).
 */
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import { withTx } from "../mutate";
import { deliverMany } from "../notify";
import { logActivity } from "../crm/activity";
import { classifyUnsubscribe } from "../consent/unsubscribe-intent";
import { unsubAiForbidden, stopAutoMessages, feed, askHuman, type UnsubGrayJob, type UnsubOutcome } from "../consent/unsubscribe";
import { defineAgent } from "../ai/define-agent";
import { runAgent } from "../ai/run-agent";
import { t } from "@/i18n";

/** Порог: ниже — ИИ не уверен, решает человек. */
export const UNSUB_AI_MIN_CONFIDENCE = 0.8;
/** Клиентский текст в модель — не длиннее (хвост длинного письма не нужен для решения). */
const MAX_TEXT = 1000;

export const UnsubAiInput = z.object({ contactId: z.string().uuid(), messageId: z.string().uuid(), text: z.string().min(1).max(MAX_TEXT) });
export type UnsubAiInput = z.infer<typeof UnsubAiInput>;

export const UnsubAiOutput = z.object({
  unsubscribe: z.boolean(),
  confidence: z.number().min(0).max(1),
  reason: z.string().max(200),
});
export type UnsubAiOutput = z.infer<typeof UnsubAiOutput>;

const RULES = [
  "Decide if a client's message (Russian, Latvian or English) asks the business to stop sending automatic messages, reminders, mailings or ads.",
  "unsubscribe=true only for a request to stop messages in general. Cancelling an order or a visit, declining one offer, asking to use another channel or another time, complaints about a product — unsubscribe=false.",
  "confidence: 0..1, how sure you are. reason: one short phrase in English, no quotes from the client.",
].join("\n");

export const unsubscribeIntentAgent = defineAgent<UnsubAiInput, UnsubAiOutput>({
  key: "unsubscribe_intent", version: 1,
  get title() { return t("decisions.unsub.agentTitle"); },
  get purpose() { return t("decisions.unsub.agentPurpose"); },
  input: UnsubAiInput, output: UnsubAiOutput, model: "fast", feature: "unsubscribe", manualStep: false,
  instructions: RULES,
  budgetHint: { maxOutputTokens: 120, timeoutMs: 12_000 },
  context: (_e, input) => ({
    facts: {}, untrusted: [{ source: "client_message", text: input.text }],
    contactIds: [input.contactId], business: "homestory", classes: ["C1"],
  }),
});

export { unsubAiForbidden };

export type UnsubAiVerdict = UnsubAiOutput & { runId: string };

/** Спросить модель. null — модели нет (выключена, бюджет, ошибка, неверный ответ) или вызывать нельзя. Не бросает. */
export async function askUnsubAi(p: { business: Business; contactId: string; messageId: string; text: string }): Promise<UnsubAiVerdict | null> {
  try {
    if (await unsubAiForbidden(p.business, p.contactId)) return null;
    const r = await runAgent<UnsubAiInput, UnsubAiOutput>("unsubscribe_intent", { type: "contact", id: p.contactId },
      { contactId: p.contactId, messageId: p.messageId, text: p.text.trim().slice(0, MAX_TEXT) }, { kind: "system" },
      { business: p.business, idempotencyKey: `unsub:${p.messageId}` });
    if (r.mode !== "ai" || !r.output) return null;
    return { ...r.output, runId: r.runId };
  } catch (e) {
    console.error("[unsubscribe-ai]", (e as Error).message);
    return null;
  }
}

/**
 * Обработчик задания `unsub-gray` (воркер): модель → отписка (≥ 0,8) / уверенное «нет» — ничего / иначе решение человеку.
 * Идемпотентен: решение по этому сообщению уже есть — ни модели, ни второго решения; запуск модели с тем же ключом не повторяется.
 */
export async function handleUnsubGray(job: UnsubGrayJob): Promise<UnsubOutcome> {
  const [msg] = await db().select({ text: schema.messages.text }).from(schema.messages).where(eq(schema.messages.id, job.messageId));
  const text = msg?.text?.trim();
  if (!text || classifyUnsubscribe(text).kind !== "gray") return "none";
  const [contact] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, job.contactId));
  if (!contact || contact.unsubscribedAt) return "none";
  // Polar ещё раз (клиент мог стать клиентом Polar, пока задание ждало): модель не зовём, решение не создаём — только правила.
  if (await unsubAiForbidden(job.business, job.contactId)) return "none";
  const [asked] = await db().select({ id: schema.approvals.id }).from(schema.approvals).where(eq(schema.approvals.dedupeKey, `unsub_ask:${job.messageId}`));
  if (asked) return "asked";
  const name = contact.name?.trim() || "—";
  const c = classifyUnsubscribe(text);
  const ai = await askUnsubAi({ business: job.business, contactId: job.contactId, messageId: job.messageId, text });
  if (ai && ai.unsubscribe && ai.confidence >= UNSUB_AI_MIN_CONFIDENCE) {
    let stopped = false;
    const ids = await withTx(async (tx) => {
      stopped = await stopAutoMessages(tx, job.contactId, `ai:${c.lang ?? "ru"}`, { channel: job.channel, messageId: job.messageId, aiRunId: ai.runId, confidence: ai.confidence }, { kind: "integration" });
      return stopped ? feed(tx, job.business, job.contactId, name, true, job.messageId) : [];
    });
    if (stopped) await logActivity(job.contactId, "consent", t("decisions.unsub.activityAi"), { business: job.business, actor: "system" }).catch(() => undefined);
    await deliverMany(ids);
    return stopped ? "unsubscribed" : "none";
  }
  if (ai && !ai.unsubscribe && ai.confidence >= UNSUB_AI_MIN_CONFIDENCE) return "none";
  const ap = await withTx((tx) => askHuman(tx, { business: job.business, contactId: job.contactId, messageId: job.messageId, channel: job.channel, name, aiRunId: ai?.runId ?? null, rule: c.rule }));
  await deliverMany(ap.notificationIds);
  return "asked";
}
