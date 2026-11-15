/** Engine-only rules of wave 2 (SPEC §6: 2, 3, 16, 18, 19). They have no legacy twin and start with `engine = true`. */
import { and, eq, notInArray } from "drizzle-orm";
import { db, schema } from "../../db";
import type { Task } from "../../db/schema";
import { defineRule } from "../registry";
import { internalPlan, messagePlan, sendDraftTask, skipped, fromRuleResult } from "../actions";
import { notifyNow, ownerIds } from "../consumers";
import { createAutoTask, createTask, CLOSED_STATUSES, inWindow } from "../../crm/tasks";
import { contactOf, channelOf } from "../../crm/rules";
import { fillTemplate } from "../../crm/constants";
import { getPassView } from "../../crm/passes";
import { withTx } from "../../mutate";

const AUTOMATION = (key: string) => `automation:${key}`;

async function openTask(id: string | null): Promise<Task | null> {
  if (!id) return null;
  const [t] = await db().select().from(schema.tasks).where(and(eq(schema.tasks.id, id), notInArray(schema.tasks.status, CLOSED_STATUSES)));
  return t ?? null;
}

defineRule({
  key: "team.task_due_reminder", title: "Напоминание о сроке задачи", business: null,
  on: ["task.due_soon"], defaultLevel: 4, maxLevel: 4, staleAfterMin: 6 * 60,
  idempotencyKey: (ev) => `team.task_due_reminder:${ev.dedupeKey ?? ev.id}`,
  run: async ({ cfg, event }) => {
    if (internalPlan(cfg.level).mode === "skip") return skipped("Режим «Вручную»");
    const t = await openTask(event.entityId);
    if (!t?.assigneeId) return skipped("задача закрыта или без исполнителя");
    const ids = await notifyNow({
      to: t.assigneeId, kind: "due_soon", entity: { type: "task", id: t.id }, title: `Скоро срок: T-${t.number} ${t.title}`,
      body: t.dueAt ? `Срок: ${t.dueAt.toISOString()}` : "", actorId: AUTOMATION("team.task_due_reminder"),
      actions: [{ key: "done", label: "Готово" }, { key: "tomorrow", label: "Завтра" }, { key: "open", label: "Открыть" }],
      dedupeKey: `due_soon:${event.dedupeKey ?? event.id}`,
    });
    return { status: "succeeded", entity: { type: "task", id: t.id }, steps: [{ action: "notify", status: ids.length ? "ok" : "skipped", output: { ids } }] };
  },
});

defineRule({
  key: "team.task_overdue", title: "Просроченная задача", business: null,
  on: ["task.overdue"], defaultLevel: 4, maxLevel: 4,
  idempotencyKey: (ev) => `team.task_overdue:${ev.dedupeKey ?? ev.id}`,
  run: async ({ cfg, event }) => {
    if (internalPlan(cfg.level).mode === "skip") return skipped("Режим «Вручную»");
    const t = await openTask(event.entityId);
    if (!t) return skipped("задача уже закрыта");
    const p = event.payload as { hoursOverdue: number; escalate?: boolean };
    const to = p.escalate ? await ownerIds() : t.assigneeId ? [t.assigneeId] : [];
    if (!to.length) return skipped("некого уведомить");
    const ids = await notifyNow({
      to, kind: "overdue", entity: { type: "task", id: t.id },
      title: `${p.escalate ? "Просрочено больше суток" : "Просрочено"}: T-${t.number} ${t.title}`, body: `${Math.round(p.hoursOverdue)} ч`,
      actorId: AUTOMATION("team.task_overdue"), actions: [{ key: "done", label: "Готово" }, { key: "open", label: "Открыть" }],
      dedupeKey: `overdue:${event.dedupeKey ?? event.id}`,
    });
    return { status: "succeeded", entity: { type: "task", id: t.id }, steps: [{ action: "notify", status: ids.length ? "ok" : "skipped", output: { ids, escalate: Boolean(p.escalate) } }] };
  },
});

defineRule({
  key: "crm.sla_escalation", title: "Клиент ждёт ответа", business: null,
  on: ["conversation.sla_breached"], defaultLevel: 4, maxLevel: 4, staleAfterMin: 12 * 60,
  idempotencyKey: (ev) => `crm.sla_escalation:${ev.dedupeKey ?? ev.id}`,
  run: async ({ cfg, event }) => {
    if (internalPlan(cfg.level).mode === "skip") return skipped("Режим «Вручную»");
    const [c] = await db().select().from(schema.conversations).where(eq(schema.conversations.id, event.entityId!));
    if (!c || c.status !== "open" || !c.slaDueAt) return skipped("клиенту уже ответили");
    const p = event.payload as { minutes: number; level: 1 | 2 };
    const contact = await contactOf(c.contactId);
    const to = p.level === 2 || !c.assigneeId ? await ownerIds() : [c.assigneeId];
    const ids = await notifyNow({
      to, kind: "overdue", entity: { type: "conversation", id: c.id },
      title: `Клиент ждёт ответа ${p.minutes} мин: ${contact?.name ?? "без имени"}`, body: c.lastPreview,
      actorId: AUTOMATION("crm.sla_escalation"), actions: [{ key: "open", label: "Открыть" }], dedupeKey: `sla:${event.dedupeKey ?? event.id}`,
    });
    return { status: "succeeded", contactId: c.contactId, steps: [{ action: "notify", status: ids.length ? "ok" : "skipped", output: { ids, level: p.level } }] };
  },
});

defineRule({
  key: "crm.deal_stale", title: "Сделка без движения", business: null,
  on: ["deal.stale"], defaultLevel: 1, maxLevel: 4, defaultParams: { staleDays: 7 },
  idempotencyKey: (ev) => `crm.deal_stale:${ev.dedupeKey ?? ev.id}`,
  run: async ({ cfg, event }) => {
    if (internalPlan(cfg.level).mode === "skip") return skipped("Режим «Вручную»");
    const [d] = await db().select().from(schema.deals).where(eq(schema.deals.id, event.entityId!));
    if (!d || d.status !== "open") return skipped("сделка закрыта");
    const days = (event.payload as { days: number }).days;
    if (Date.now() - d.stageChangedAt.getTime() < days * 86_400_000 - 60_000) return skipped("сделка сдвинулась");
    const contact = await contactOf(d.contactId);
    const refKey = `rule:deal_stale:${d.id}:${d.stageChangedAt.getTime()}`;
    const [existing] = await db().select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.refKey, refKey));
    if (existing) return fromRuleResult({ task: null, refKey, contactId: d.contactId }, "task.create", cfg.level);
    try {
      const task = await withTx((tx) => createTask(tx, {
        title: `Следующий шаг по сделке «${d.title}»${contact ? `: ${contact.name}` : ""}`.slice(0, 300), business: d.business,
        assigneeId: d.ownerId, contactId: d.contactId, dealId: d.id, refKey, dueAt: new Date(), description: `Сделка без движения ${days} дн.`,
      }, { kind: "automation", id: "crm.deal_stale" }));
      return fromRuleResult({ task, refKey, contactId: d.contactId }, "task.create", cfg.level);
    } catch (e) {
      if ((e as { code?: string; cause?: { code?: string } }).code === "23505" || (e as { cause?: { code?: string } }).cause?.code === "23505") {
        return fromRuleResult({ task: null, refKey, contactId: d.contactId }, "task.create", cfg.level); // a parallel run won
      }
      throw e;
    }
  },
});

defineRule({
  key: "polar.pass_expiring", title: "Абонемент заканчивается", business: "polar",
  on: ["pass.expiring"], defaultLevel: 3, maxLevel: 4, requires: ["канал"],
  defaultParams: { text: "{имя}, ваш абонемент «{абонемент}» скоро закончится ({осталось}). Продлим? Ответьте на это сообщение — оформим." },
  idempotencyKey: (ev) => `polar.pass_expiring:${ev.entityId}`,
  run: async ({ cfg, event }) => {
    const plan = messagePlan(cfg.level);
    if (plan.mode === "skip") return skipped(plan.reason!);
    const pass = await getPassView(event.entityId!);
    if (!pass || pass.status !== "ending") return skipped("абонемент уже продлён или закрыт");
    const contact = await contactOf(pass.contactId);
    if (!contact) return skipped("клиент не найден");
    const left = [pass.remaining !== null ? `осталось сеансов: ${pass.remaining}` : null, pass.daysLeft !== null ? `дней: ${pass.daysLeft}` : null].filter(Boolean).join(", ");
    const text = fillTemplate(String(cfg.params.text ?? ""), { имя: contact.name.split(" ")[0], абонемент: pass.title, осталось: left });
    const refKey = `rule:pass_expiring:${pass.id}`;
    const task = await createAutoTask({
      refKey, title: `Предложить продление абонемента: ${contact.name}`.slice(0, 300), dueAt: await inWindow(new Date()), business: "polar",
      contactId: contact.id, draft: plan.mode === "remind" ? null : text, channel: channelOf(contact),
    });
    const out = fromRuleResult({ task, refKey, contactId: contact.id }, "message.draft", cfg.level, { entity: { type: "pass", id: pass.id } });
    if (plan.mode !== "auto") return out;
    const t = task ?? (await db().select().from(schema.tasks).where(eq(schema.tasks.refKey, refKey)))[0] ?? null;
    const s = await sendDraftTask(t, "polar");
    return s.sent ? out : { ...out, effectiveLevel: 3, reason: s.reason };
  },
});
