/**
 * Rules moved from the legacy bus and `automations` (ROADMAP 2A «перевод 5 правил + 5 автосообщений по одному»).
 * Each starts in legacy mode (`automation_rules.engine = false`); `setRuleEngine(key, true)` hands it to the engine and the legacy
 * handler goes silent. Both paths call the same builders with the same refKeys / claims.
 */
import { and, eq, gte, lt, lte, gt, sql } from "drizzle-orm";
import { db, schema } from "../../db";
import type { Automation, Business, RuleLevel, Task } from "../../db/schema";
import { defineRule, type RuleConfig, type RunOutcome } from "../registry";
import { fromRuleResult, messagePlan, internalPlan, sendDraftTask, skipped, gateMessage } from "../actions";
import {
  quoteFollowupTask, measureReminderTask, debtAfterDeliveryTask, manualDebtReminderTask, noShowTask, closeDebtIfPaid,
  closeLeadTasks, bookingConfirmTask, closeBookingConfirmTasks, contactOf, type RuleResult,
} from "../../crm/rules";
import { newLeadTask } from "../../crm/tasks";
import { bookingConfirmation } from "../../crm/bookings";
import { deliver, bookingUrl, inSendingHours, type DeliverMode } from "../../crm/automations";
import { fmt } from "../../format";

const H = 3600_000, D = 24 * H;
const num = (v: unknown, d: number) => (Number.isFinite(Number(v)) && String(v ?? "").trim() !== "" ? Number(v) : d);
const str = (v: unknown, d: string) => (typeof v === "string" && v ? v : d);
const ruleCfg = (c: RuleConfig, d: { offsetMin: number; text: string }) => ({ offsetMin: num(c.params.offsetMin, d.offsetMin), text: str(c.params.text, d.text) });

async function taskByRef(refKey: string): Promise<Task | null> {
  const [t] = await db().select().from(schema.tasks).where(eq(schema.tasks.refKey, refKey));
  return t ?? null;
}

/** Draft-producing builder at a level: 0 skip, 1 no text, 2–3 draft, 4 draft + send when the channel is connected. */
async function draftAtLevel(level: RuleLevel, action: string, business: Business, build: (draft: boolean) => Promise<RuleResult>): Promise<RunOutcome> {
  const plan = messagePlan(level);
  if (plan.mode === "skip") return skipped(plan.reason!);
  const r = await build(plan.mode !== "remind");
  const out = fromRuleResult(r, action, level);
  if (plan.mode !== "auto" || "skipped" in r) return out;
  const task = r.task ?? (await taskByRef(r.refKey));
  const s = await sendDraftTask(task, business);
  if (!s.sent) {
    const steps = s.blocked ? [...(out.steps ?? []), { action: "message.send", status: "skipped" as const, output: { blocked: "consent", reason: s.reason ?? null } }] : out.steps;
    return { ...out, effectiveLevel: 3, reason: s.reason, steps };
  }
  return { ...out, steps: [...(out.steps ?? []), { action: "message.send", status: "ok", output: { reason: s.reason ?? null } }] };
}

// ------------------------------------------------------------------ settings.rules

defineRule({
  key: "crm.new_lead", title: "Первый ответ на заявку", business: null, legacy: "new_lead",
  on: ["conversation.message_received"], defaultLevel: 1, maxLevel: 4, staleAfterMin: 24 * 60,
  match: (ev) => (ev.payload as { first?: boolean }).first === true,
  idempotencyKey: (ev) => `crm.new_lead:${(ev.payload as { conversationId: string }).conversationId}`,
  run: async ({ cfg, event }) => {
    if (internalPlan(cfg.level).mode === "skip") return skipped("Режим «Вручную»");
    const p = event.payload as { conversationId: string };
    const [conv] = await db().select().from(schema.conversations).where(eq(schema.conversations.id, p.conversationId));
    if (!conv) return skipped("диалог не найден");
    const contact = await contactOf(conv.contactId);
    if (!contact) return skipped("клиент не найден");
    // newLeadTask reads settings.rules.new_lead itself (enabled / offset / text): the adapter of the transition period.
    const task = await newLeadTask({ conversationId: conv.id, contactId: contact.id, contactName: contact.name, business: conv.business, at: event.occurredAt });
    return fromRuleResult({ task, refKey: `rule:new_lead:${conv.id}`, contactId: contact.id }, "task.create", cfg.level);
  },
});

defineRule({
  key: "hs.measure_reminder", title: "Напоминание о замере", business: "homestory", legacy: "measure_reminder",
  on: ["order.stage_changed"], defaultLevel: 1, maxLevel: 4,
  match: (ev) => (ev.payload as { to: string }).to === "measure",
  run: async ({ cfg, event, now }) => {
    if (internalPlan(cfg.level).mode === "skip") return skipped("Режим «Вручную»");
    const r = await measureReminderTask(event.entityId!, ruleCfg(cfg, { offsetMin: -24 * 60, text: "Напомнить о замере: {имя}, {дата}" }), now);
    return fromRuleResult(r, "task.create", cfg.level);
  },
});

defineRule({
  key: "hs.quote_followup", title: "Напоминание по КП", business: "homestory", legacy: "quote_followup",
  on: ["quote.sent"], defaultLevel: 3, maxLevel: 4, requires: ["канал"],
  idempotencyKey: (ev) => `hs.quote_followup:${(ev.payload as { quoteId: string }).quoteId}`,
  run: async ({ cfg, event }) => draftAtLevel(cfg.level, "message.draft", "homestory", (draft) =>
    quoteFollowupTask((event.payload as { quoteId: string }).quoteId, ruleCfg(cfg, { offsetMin: 3 * 24 * 60, text: "" }), { draft })),
});

defineRule({
  key: "polar.no_show", title: "Неявка", business: "polar", legacy: "no_show",
  on: ["booking.no_show"], defaultLevel: 3, maxLevel: 4, requires: ["канал"],
  idempotencyKey: (ev) => `polar.no_show:${ev.entityId}`,
  run: async ({ cfg, event }) => draftAtLevel(cfg.level, "message.draft", "polar", (draft) =>
    noShowTask(event.entityId!, null, ruleCfg(cfg, { offsetMin: 30, text: "" }), { draft, at: event.occurredAt })),
});

defineRule({
  key: "money.debt_reminder", title: "Напоминание о долге", business: "homestory", legacy: "debt",
  on: ["order.stage_changed", "debt.reminder_requested"], runsWhenDisabled: ["debt.reminder_requested"], defaultLevel: 3, maxLevel: 3, requires: ["канал"],
  match: (ev) => ev.name === "debt.reminder_requested" || (ev.payload as { to: string }).to === "delivery",
  run: async ({ cfg, event }) => {
    if (event.name === "debt.reminder_requested") {
      // The button is a person's explicit request: it works at any level and even when the automatic rule is off.
      const p = event.payload as { orderId: string; text?: string };
      return fromRuleResult(await manualDebtReminderTask(p.orderId, p.text, ruleCfg(cfg, { offsetMin: 0, text: "" }), event.occurredAt), "message.draft", cfg.level);
    }
    return draftAtLevel(cfg.level, "message.draft", "homestory", (draft) =>
      debtAfterDeliveryTask(event.entityId!, ruleCfg(cfg, { offsetMin: 3 * 24 * 60, text: "" }), { draft }));
  },
});

// ------------------------------------------------------------------ legacy bus handlers without settings

defineRule({
  key: "crm.close_by_ref", title: "Закрыть ненужные автозадачи", business: null, legacy: "close_by_ref",
  on: ["payment.recorded", "booking.created", "booking.moved", "booking.cancelled", "booking.attended", "booking.no_show"], defaultLevel: 4, maxLevel: 4,
  run: async ({ cfg, event }) => {
    if (internalPlan(cfg.level).mode === "skip") return skipped("Режим «Вручную»");
    if (event.name === "booking.cancelled" || event.name === "booking.attended" || event.name === "booking.no_show" || event.name === "booking.moved") {
      let keep: string | null = null;
      if (event.name === "booking.moved") {
        const [b] = await db().select({ status: schema.bookings.status }).from(schema.bookings).where(eq(schema.bookings.id, event.entityId!));
        if (b?.status === "booked") keep = (await bookingConfirmation(event.entityId!))?.refKey ?? null;
      }
      const ids = await closeBookingConfirmTasks(event.entityId!, keep);
      return ids.length ? { status: "succeeded", steps: [{ action: "task.complete", status: "ok", output: { ids } }] } : skipped("открытых подтверждений записи нет");
    }
    if (event.name === "payment.recorded") {
      const closed = await closeDebtIfPaid((event.payload as { orderId?: string | null }).orderId);
      return closed ? { status: "succeeded", steps: [{ action: "task.complete", status: "ok", output: { refKey: "rule:debt" } }] } : skipped("долг ещё не погашен");
    }
    const [b] = await db().select({ contactId: schema.bookings.contactId }).from(schema.bookings).where(eq(schema.bookings.id, event.entityId!));
    const ids = await closeLeadTasks(b?.contactId);
    return ids.length ? { status: "succeeded", contactId: b?.contactId, steps: [{ action: "task.complete", status: "ok", output: { ids } }] } : skipped("открытых задач «ответить на заявку» нет");
  },
});

defineRule({
  key: "polar.booking_confirm", title: "Подтверждение записи", business: "polar", legacy: "booking_confirm",
  on: ["booking.created", "booking.moved"], defaultLevel: 3, maxLevel: 4, requires: ["канал"],
  match: (ev) => (ev.payload as { origin?: string }).origin === "manual",
  run: async ({ cfg, event, now }) => {
    const [b] = await db().select().from(schema.bookings).where(eq(schema.bookings.id, event.entityId!));
    if (!b || b.status !== "booked") return skipped("запись отменена или уже прошла");
    if (b.startsAt.getTime() <= now.getTime()) return skipped("визит уже начался — подтверждать поздно");
    return draftAtLevel(cfg.level, "message.draft", "polar", async (draft) => {
      const r = await bookingConfirmTask(b.id, b.contactId);
      if (!draft && !("skipped" in r) && r.task?.draft) await db().update(schema.tasks).set({ draft: null, kind: "normal" }).where(eq(schema.tasks.id, r.task.id));
      return r;
    });
  },
});

// ------------------------------------------------------------------ automations (sweeps with an age limit)

async function automation(key: string): Promise<Automation | null> {
  const [a] = await db().select().from(schema.automations).where(eq(schema.automations.key, key));
  return a ?? null;
}

const modeOf = (level: RuleLevel): DeliverMode | null => {
  const p = messagePlan(level);
  return p.mode === "skip" ? null : p.mode === "remind" ? "remind" : p.mode === "task" ? "task" : "auto";
};

/** Deliver one automessage hit; outcome for the journal. */
async function deliverHit(level: RuleLevel, a: Automation, contactId: string, ref: string, vars: Record<string, string>, marketing: boolean, now: Date): Promise<RunOutcome> {
  let mode = modeOf(level);
  if (!mode) return skipped("Режим «Вручную»");
  // Never send at night: outside 09:00–20:00 the text waits in «Отправить вручную» (due at the start of the window).
  const night = mode === "auto" && !inSendingHours(now);
  if (night) mode = "task";
  const contact = await contactOf(contactId);
  if (!contact) return skipped("клиент не найден");
  // Consent gate (4C): the journal shows why a marketing message did not go out.
  if (marketing) {
    const g = await gateMessage({ contactId, channel: a.channel, marketing: true });
    if (!g.ok) return skipped(g.reason, { contactId, steps: [{ action: "message.send", status: "skipped", output: { blocked: g.code } }] });
  }
  const r = await deliver(a, contact, ref, vars, marketing, mode);
  if (!r) return skipped(marketing ? "нет согласия или уже отправлено" : "нет адреса или уже отправлено", { contactId });
  return {
    status: "succeeded", contactId, effectiveLevel: r === "task" && level === 4 ? 3 : level,
    reason: r === "task" && level === 4 ? (night ? "вне окна отправки — текст в «Отправить вручную»" : "канал не подключён — текст в «Отправить вручную»") : undefined,
    steps: [{ action: r === "sent" ? "message.send" : "message.draft", status: "ok", output: { ref } }],
  };
}

/**
 * Visit reminder. Collector instead of a time window: every booked visit that starts within the next `hours` and has not started
 * yet. A worker that was down for 3 hours still reminds about visits that are ahead, never about visits already past.
 */
defineRule({
  key: "polar.reminder_24h", title: "Напоминание о визите", business: "polar", legacy: "reminder_24h",
  on: ["booking.upcoming"], defaultLevel: 3, maxLevel: 4, requires: ["канал"], staleAfterMin: 24 * 60,
  idempotencyKey: (ev) => `polar.reminder_24h:${ev.entityId}:${(ev.payload as { startsAt: string }).startsAt}`,
  run: async ({ cfg, event, now }) => {
    const a = await automation("reminder_24h");
    if (!a) return skipped("автосообщение не найдено");
    const [b] = await db().select().from(schema.bookings).where(eq(schema.bookings.id, event.entityId!));
    // guard at execution time: still booked, same time, not started
    if (!b || b.status !== "booked" || !b.contactId) return skipped("запись отменена или без клиента");
    if (b.startsAt.toISOString() !== (event.payload as { startsAt: string }).startsAt) return skipped("запись перенесена — напомним о новом времени");
    if (b.startsAt.getTime() <= now.getTime()) return skipped("визит уже начался — напоминать поздно");
    return deliverHit(cfg.level, a, b.contactId, `auto:${a.key}:${b.id}`, { дата: fmt(b.startsAt, "d MMMM, HH:mm"), ссылка: await bookingUrl() }, false, now);
  },
});

defineRule({
  key: "polar.after_visit", title: "Как самочувствие после визита", business: "polar", legacy: "after_visit",
  defaultLevel: 3, maxLevel: 4, requires: ["канал"], defaultParams: { maxAgeHours: 24 },
  sweep: async ({ cfg, now }) => {
    if (!inSendingHours(now)) return []; // a message rule: collected again at 09:00, the age limit keeps yesterday's visits in
    const p = num(cfg.params.param, 3);
    const maxAge = num(cfg.params.maxAgeHours, 24);
    const rows = await db().select({ id: schema.bookings.id, contactId: schema.bookings.contactId }).from(schema.bookings)
      .where(and(eq(schema.bookings.status, "attended"), lte(schema.bookings.startsAt, new Date(now.getTime() - p * H)),
        gte(schema.bookings.startsAt, new Date(now.getTime() - (p + maxAge) * H)), sql`${schema.bookings.contactId} is not null`));
    return rows.map((r) => ({ key: r.id, entity: { type: "booking", id: r.id }, contactId: r.contactId }));
  },
  runHit: async ({ cfg, now }, hit) => {
    const a = await automation("after_visit");
    if (!a) return skipped("автосообщение не найдено");
    return deliverHit(cfg.level, a, hit.contactId!, `auto:${a.key}:${hit.entity!.id}`, { ссылка: await bookingUrl() }, false, now);
  },
});

defineRule({
  key: "polar.winback", title: "Возврат: давно не был", business: "polar", legacy: "winback_30",
  on: ["contact.inactive"], defaultLevel: 3, maxLevel: 3, requires: ["согласие маркетинг", "канал"],
  idempotencyKey: (ev) => `polar.winback:${ev.dedupeKey ?? ev.id}`,
  run: async ({ cfg, event, now }) => {
    const a = await automation("winback_30");
    if (!a) return skipped("автосообщение не найдено");
    const c = await contactOf(event.entityId);
    if (!c?.lastVisitAt) return skipped("клиент не найден");
    return deliverHit(cfg.level, a, c.id, `auto:${a.key}:${c.id}:${c.lastVisitAt.toISOString().slice(0, 10)}`, { ссылка: await bookingUrl() }, true, now);
  },
});

defineRule({
  key: "hs.lead_reply", title: "Ответ на новую заявку HomeStory", business: "homestory", legacy: "lead_reply",
  on: ["conversation.message_received"], defaultLevel: 0, maxLevel: 4, requires: ["канал"], staleAfterMin: 6 * 60,
  match: (ev) => (ev.payload as { first?: boolean }).first === true && ev.business === "homestory",
  idempotencyKey: (ev) => `hs.lead_reply:${(ev.payload as { conversationId: string }).conversationId}`,
  run: async ({ cfg, event, now }) => {
    const a = await automation("lead_reply");
    if (!a) return skipped("автосообщение не найдено");
    const [conv] = await db().select().from(schema.conversations).where(eq(schema.conversations.id, (event.payload as { conversationId: string }).conversationId));
    if (!conv) return skipped("диалог не найден");
    return deliverHit(cfg.level, a, conv.contactId, `auto:${a.key}:${conv.contactId}`, {}, false, now);
  },
});

defineRule({
  key: "hs.clean_again", title: "Пора почистить шторы", business: "homestory", legacy: "clean_again",
  defaultLevel: 3, maxLevel: 3, requires: ["согласие маркетинг", "канал"], defaultParams: { windowDays: 30 },
  sweep: async ({ cfg, now }) => {
    if (!inSendingHours(now)) return [];
    const p = num(cfg.params.param, 330);
    const win = num(cfg.params.windowDays, 30);
    const rows = await db().select({ id: schema.orders.id, contactId: schema.orders.contactId }).from(schema.orders)
      .where(and(eq(schema.orders.stage, "done"), eq(schema.orders.kind, "cleaning"),
        lt(schema.orders.stageChangedAt, new Date(now.getTime() - p * D)), gt(schema.orders.stageChangedAt, new Date(now.getTime() - (p + win) * D))));
    return rows.map((r) => ({ key: r.id, entity: { type: "order", id: r.id }, contactId: r.contactId }));
  },
  runHit: async ({ cfg, now }, hit) => {
    const a = await automation("clean_again");
    if (!a) return skipped("автосообщение не найдено");
    return deliverHit(cfg.level, a, hit.contactId!, `auto:${a.key}:${hit.entity!.id}`, {}, true, now);
  },
});
