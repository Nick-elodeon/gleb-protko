/**
 * Levels → what a run produces (automation-architecture §0, SPEC §6).
 *   0 «Вручную»              nothing is created (run `skipped`)
 *   1 «Только напомнить»     a task without the ready text
 *   2 «Подготовить по кнопке» / 3 «Спросить меня»   a task «Отправить вручную» with the ready text (approval of messages
 *                            through `approvals(kind='message.send')` arrives in wave 5; until then «Отправить вручную» is the check)
 *   4 «Сам»                  internal actions apply; a message is sent when the channel is connected, otherwise it falls back
 *                            to «Отправить вручную» (effective level 3, reason «канал не подключён»).
 */
import { eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business, RuleLevel, Task } from "../db/schema";
import { isOutboundPaused } from "../autopilot/pause";
import { channelConfigured } from "../crm/channels";
import { claim, unclaim } from "../crm/claims";
import { closeTasks, setTaskStatus } from "../crm/tasks";
import { checkSend, type SendCheck, type SendIntent } from "../consent/gate";
import { isMarketingRef } from "../consent/purposes";
import type { RunOutcome } from "./registry";
import type { RuleResult } from "../crm/rules";
import { SYSTEM, withTx } from "../mutate";

export type Plan = { mode: "skip" | "remind" | "task" | "auto"; reason?: string };

export const LEVEL_WORDS: Record<RuleLevel, string> = { 0: "Вручную", 1: "Только напомнить", 2: "Подготовить по кнопке", 3: "Спросить меня", 4: "Сам" };

/** The plan for an outbound-message rule at `level`. */
export function messagePlan(level: RuleLevel): Plan {
  if (level <= 0) return { mode: "skip", reason: "Режим «Вручную»: процесс ничего не делает сам" };
  if (level === 1) return { mode: "remind" };
  if (level <= 3) return { mode: "task" };
  return { mode: "auto" };
}

/** The plan for an internal (task / notification) rule. */
export function internalPlan(level: RuleLevel): Plan {
  if (level <= 0) return { mode: "skip", reason: "Режим «Вручную»: процесс ничего не делает сам" };
  return { mode: level === 1 ? "remind" : "task" };
}

/**
 * Consent gate of the `message.send` step (4C, D-47): a marketing message goes out only with a marketing consent for the channel;
 * a service message always passes. Rules call it before sending and write `reason` to the run journal.
 */
export const gateMessage = (i: SendIntent): Promise<SendCheck> => checkSend(i);

export const skipped = (reason: string, extra: Partial<RunOutcome> = {}): RunOutcome => ({ status: "skipped", reason, ...extra });

/** Journal outcome of a crm/rules builder. */
export function fromRuleResult(r: RuleResult, action: string, level: RuleLevel, extra: Partial<RunOutcome> = {}): RunOutcome {
  if ("skipped" in r) return skipped(r.skipped, extra);
  return {
    status: "succeeded", effectiveLevel: level, contactId: r.contactId ?? null,
    entity: r.task ? { type: "task", id: r.task.id } : extra.entity ?? null,
    steps: [{ action, status: r.task ? "ok" : "skipped", output: { refKey: r.refKey, taskId: r.task?.id ?? null, existed: !r.task } }],
    ...extra,
  };
}

/**
 * Level 4 for a draft task: send its text through the connected channel and close the task. The claim on the task's refKey
 * (the same claim the legacy automations use) makes a retry or a second run never send twice.
 * Returns null when it cannot send (no channel / no address): the task stays in «Отправить вручную».
 */
export async function sendDraftTask(task: Task | null, business: Business): Promise<{ sent: boolean; reason?: string; blocked?: boolean }> {
  if (!task?.draft || !task.contactId) return { sent: false, reason: "нет текста или клиента" };
  if (await isOutboundPaused()) return { sent: false, reason: "пауза исходящих — текст в «Отправить вручную»" };
  const { preferredConversation, ensureConversation, sendMessage } = await import("../crm/service");
  const [contact] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, task.contactId));
  if (!contact) return { sent: false, reason: "клиент не найден" };
  const real = await preferredConversation(contact.id, business);
  const channel = real?.channel ?? task.channel ?? (contact.phone ? "whatsapp" : contact.email ? "email" : null);
  // Consent gate (4C): a marketing text without consent is not sent and not left in «Отправить вручную» either.
  const gate = await gateMessage({ contactId: contact.id, channel, marketing: isMarketingRef(task.refKey) });
  if (!gate.ok) {
    await withTx((tx) => setTaskStatus(tx, task.id, "cancelled", SYSTEM, { onlyIfOpen: true }));
    return { sent: false, blocked: true, reason: gate.reason };
  }
  if (!channel || !channelConfigured(business, channel)) return { sent: false, reason: "канал не подключён — текст в «Отправить вручную»" };
  const conv = real ?? (await ensureConversation(contact, business, channel));
  if (!conv) return { sent: false, reason: "у клиента нет адреса для этого канала" };
  const key = `send:${task.refKey ?? task.id}`;
  if (!(await claim(key))) return { sent: true, reason: "уже отправлено" };
  const r = await sendMessage(conv.id, task.draft, { actor: "automation" });
  if (r.message.delivery === "failed") { await unclaim(key); throw new Error(`Канал вернул ошибку: ${r.message.error ?? "неизвестно"}`); }
  await closeTasks([task.id], SYSTEM);
  return { sent: true };
}
