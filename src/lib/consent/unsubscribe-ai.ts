/**
 * S14 + ИИ: серые случаи отписки (правила не уверены, `classifyUnsubscribe` → gray) для HomeStory разбирает быстрая модель.
 * Только через общий контур ИИ: `runAgent` → шлюз (пауза, ключ, бюджет месяца и агента, журнал `ai_runs`, маскирование имён и телефонов).
 *
 * Polar: модель НЕ вызывается никогда, при любом флаге (`ai.polar_triage_text` здесь не действует): отписка Polar решается только правилами.
 * Проверка здесь жёсткая (бизнес диалога + `hasPolarClient`), поверх неё шлюз и `runAgent` ещё раз проверяют `polarTextBlocked`.
 *
 * Модель недоступна (выключена, бюджет, сбой, неверный ответ) → null: вызывающий ведёт себя как без ИИ (решение человеку).
 */
import { z } from "zod";
import type { Business } from "../db/schema";
import { defineAgent } from "../ai/define-agent";
import { runAgent } from "../ai/run-agent";
import { hasPolarClient } from "../ai/polar-text";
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

/** Polar или клиент Polar (диалог, сделка, отметка): модель не зовём. Флаг `ai.polar_triage_text` здесь не учитывается. */
export async function unsubAiForbidden(business: Business, contactId: string): Promise<boolean> {
  if (business !== "homestory") return true;
  return hasPolarClient([contactId]);
}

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
