/**
 * Levels → what a run produces (automation-architecture §0, SPEC §6).
 *   0 «Вручную»              nothing is created (run `skipped`)
 *   1 «Только напомнить»     a task without the ready text
 *   2 «Подготовить по кнопке» / 3 «Спросить меня»   a task «Отправить вручную» with the ready text (approval of messages
 *                            through `approvals(kind='message.send')` arrives in wave 5; until then «Отправить вручную» is the check)
 *   4 «Сам»                  internal actions apply; a message is sent when the channel is connected, otherwise it falls back
 *                            to «Отправить вручную» (effective level 3, reason «канал не подключён»).
 */
import { and, eq, gt, isNotNull, isNull, lte, sql } from "drizzle-orm";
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
import { checkAutonomy } from "../ai/loop/autonomy";
import { nextSendingTime } from "../time";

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
export const gateMessage = (i: SendIntent): Promise<SendCheck> => checkSend({ auto: true, ...i });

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
 * Level 4 for a draft task (S4, 03-spec §7.4): the text is not sent at once — it is put into the outbox with `tasks.send_after`
 * = now + the undo window («Лимиты автономии», 5 min by default; outside 09:00–20:00 Riga — the next window start). Until then
 * «Отменить» in the journal (`cancelScheduledSend`) leaves the task in «Отправить вручную». The worker (`ai-loop` / `outbox`,
 * every minute) sends what is due through `deliverScheduledTask` with every gate checked again.
 * Returns `sent: true, scheduled: true` when it is queued; `sent: false` when it cannot go by itself (the task stays manual).
 */
export async function sendDraftTask(task: Task | null, business: Business, now = new Date()): Promise<{ sent: boolean; reason?: string; blocked?: boolean; scheduled?: boolean; undoUntil?: Date }> {
  const pre = await sendGates(task, business);
  if (!pre.ok) return pre.result;
  const t = pre.task;
  const auto = await checkAutonomy("message", { business, contactId: t.contactId, now: nextSendingTime(now, await messageWindow()) });
  if (!auto.ok) return { sent: false, reason: `${auto.reason} — текст в «Отправить вручную»` };
  const at = nextSendingTime(now, await messageWindow());
  const undoUntil = new Date(Math.max(at.getTime(), auto.undoUntil?.getTime() ?? now.getTime()));
  const [row] = await db().update(schema.tasks).set({ sendAfter: undoUntil, updatedAt: now })
    .where(and(eq(schema.tasks.id, t.id), isNull(schema.tasks.sendAfter), eq(schema.tasks.done, false))).returning({ id: schema.tasks.id });
  if (!row) return { sent: true, scheduled: true, reason: "уже в очереди на отправку" };
  return { sent: true, scheduled: true, undoUntil, reason: `уйдёт ${hmRiga(undoUntil)}, до этого можно отменить` };
}

async function messageWindow(): Promise<{ fromHour: number; toHour: number }> {
  const { getAutonomyLimits } = await import("../ai/loop/autonomy");
  const m = (await getAutonomyLimits()).messages;
  return { fromHour: m.fromHour, toHour: m.toHour };
}

const hmRiga = (d: Date) => new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Riga", hour: "2-digit", minute: "2-digit" }).format(d);

type Gate = { ok: true; task: Task & { draft: string; contactId: string } } | { ok: false; result: { sent: false; reason?: string; blocked?: boolean } };

/** Everything that must hold to send a draft task by itself (checked when it is queued AND again when it is sent). */
async function sendGates(task: Task | null, business: Business): Promise<Gate> {
  if (!task?.draft || !task.contactId) return { ok: false, result: { sent: false, reason: "нет текста или клиента" } };
  if (await isOutboundPaused()) return { ok: false, result: { sent: false, reason: "пауза исходящих — текст в «Отправить вручную»" } };
  const { preferredConversation } = await import("../crm/service");
  const [contact] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, task.contactId));
  if (!contact) return { ok: false, result: { sent: false, reason: "клиент не найден" } };
  const real = await preferredConversation(contact.id, business);
  const channel = real?.channel ?? task.channel ?? (contact.phone ? "whatsapp" : contact.email ? "email" : null);
  // Consent gate (4C): a marketing text without consent is not sent and not left in «Отправить вручную» either.
  const gate = await gateMessage({ contactId: contact.id, channel, marketing: isMarketingRef(task.refKey) });
  if (!gate.ok) {
    await withTx((tx) => setTaskStatus(tx, task.id, "cancelled", SYSTEM, { onlyIfOpen: true }));
    return { ok: false, result: { sent: false, blocked: true, reason: gate.reason } };
  }
  if (!channel || !channelConfigured(business, channel)) return { ok: false, result: { sent: false, reason: "канал не подключён — текст в «Отправить вручную»" } };
  return { ok: true, task: task as Task & { draft: string; contactId: string } };
}

/**
 * Send one queued task now (the worker, after `send_after`). Gates are checked again: a pause, a withdrawn consent or «Стоп всё»
 * set during the window stop the message and leave the task in «Отправить вручную».
 */
export async function deliverScheduledTask(taskId: string, business: Business, now = new Date()): Promise<{ sent: boolean; reason?: string }> {
  const [task] = await db().select().from(schema.tasks).where(eq(schema.tasks.id, taskId));
  if (!task || task.done || !task.sendAfter || task.sendAfter > now) return { sent: false, reason: "не в очереди" };
  const unqueue = () => db().update(schema.tasks).set({ sendAfter: null, updatedAt: now }).where(eq(schema.tasks.id, taskId));
  const stop = (await import("../ai/loop/autonomy")).checkAutonomy;
  const st = await stop("message", { business, now: new Date(Math.max(now.getTime(), task.sendAfter.getTime())) });
  // «Стоп всё» или режим «Осторожно», включённые, пока сообщение ждало: не уходит, задача остаётся в «Отправить вручную».
  if (!st.ok && (st.code === "stop" || st.code === "preset")) { await unqueue(); return { sent: false, reason: st.reason }; }
  const pre = await sendGates(task, business);
  if (!pre.ok) { await unqueue(); return { sent: false, reason: pre.result.reason }; }
  const { preferredConversation, ensureConversation, sendMessage } = await import("../crm/service");
  const [contact] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, pre.task.contactId));
  const real = await preferredConversation(contact.id, business);
  const channel = real?.channel ?? task.channel ?? (contact.phone ? "whatsapp" : contact.email ? "email" : null);
  const conv = real ?? (await ensureConversation(contact, business, channel!));
  if (!conv) { await unqueue(); return { sent: false, reason: "у клиента нет адреса для этого канала" }; }
  const key = `send:${task.refKey ?? task.id}`;
  if (!(await claim(key))) { await unqueue(); return { sent: true, reason: "уже отправлено" }; }
  const r = await sendMessage(conv.id, pre.task.draft, { actor: "automation" });
  if (r.message.delivery === "failed") { await unclaim(key); await unqueue(); throw new Error(`Канал вернул ошибку: ${r.message.error ?? "неизвестно"}`); }
  await unqueue();
  await closeTasks([task.id], SYSTEM);
  return { sent: true };
}

/** Queued tasks whose time has come (worker, every minute). */
export async function deliverDueScheduled(now = new Date()): Promise<{ sent: number; kept: number; failed: number }> {
  const due = await db().select({ id: schema.tasks.id, business: schema.tasks.business }).from(schema.tasks)
    .where(and(isNotNull(schema.tasks.sendAfter), lte(schema.tasks.sendAfter, now), eq(schema.tasks.done, false))).limit(50);
  const out = { sent: 0, kept: 0, failed: 0 };
  for (const d of due) {
    try {
      const r = await deliverScheduledTask(d.id, (d.business ?? "homestory") as Business, now);
      if (r.sent) out.sent++; else out.kept++;
    } catch (e) { out.failed++; console.error("[outbox]", (e as Error).message); }
  }
  return out;
}

/**
 * «Отменить» в окне (S4): снять автоотправку, задача остаётся в «Отправить вручную». После `send_after` — false (уже ушло
 * или уходит). Запуск процесса в журнале помечается: отменено человеком.
 */
export async function cancelScheduledSend(taskId: string, by: string | null, now = new Date()): Promise<boolean> {
  const r = await db().update(schema.tasks).set({ sendAfter: null, updatedAt: now })
    .where(and(eq(schema.tasks.id, taskId), isNotNull(schema.tasks.sendAfter), gt(schema.tasks.sendAfter, now), eq(schema.tasks.done, false)))
    .returning({ id: schema.tasks.id });
  if (!r.length) return false;
  const R = schema.automationRuns;
  await db().update(R).set({
    undoUntil: null, effectiveLevel: 3, reason: "Автоотправку отменили — текст в «Отправить вручную»",
    steps: sql`${R.steps} || ${JSON.stringify([{ action: "message.send", status: "skipped", output: { cancelledBy: by }, at: now.toISOString() }])}::jsonb`,
  }).where(and(sql`${R.steps} @> ${JSON.stringify([{ output: { taskId } }])}::jsonb`, isNotNull(R.undoUntil)));
  return true;
}
