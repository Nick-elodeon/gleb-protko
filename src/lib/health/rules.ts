/**
 * Engine rules of 4C (SPEC §6):
 *   34 `polar.waiver_request`   — a Polar visit without a valid questionnaire → a /w link in a message draft (outbox, no channel needed)
 *   35 `polar.waiver_onsite`    — 3 h before the visit there is still none → a task for the admin «Попросить заполнить на месте»
 *      `polar.waiver_review`    — a signed questionnaire with «нужно решить» / «нельзя» → a task for the owner (no details in it)
 *      `health.waiver_retention`— 12 months after the last visit the answers are wiped (idempotent)
 * Nothing here reads answers: tasks, messages and notifications carry names and times only.
 */
import { and, asc, eq, gt, lte, sql } from "drizzle-orm";
import { db, schema } from "../db";
import { defineRule } from "../engine/registry";
import { fromRuleResult, internalPlan, messagePlan, sendDraftTask, skipped } from "../engine/actions";
import { notifyNow, ownerIds } from "../engine/consumers";
import { createAutoTask, createTask, inWindow } from "../crm/tasks";
import { inSendingHours } from "../crm/automations";
import { fillTemplate } from "../crm/constants";
import { fmt } from "../format";
import { withTx } from "../mutate";
import { dueWaiverIds, healthBadges, issueWaiverLink, liveWaiverLink, purgeDueWaivers } from "./service";

const H = 3_600_000;
const AUTOMATION = (key: string) => ({ kind: "automation" as const, id: key });

/** Upcoming booked Polar visits of a known client with no waiver valid on the visit date. */
async function bookingsWithoutWaiver(from: Date, to: Date) {
  const B = schema.bookings;
  return db().select({ id: B.id, startsAt: B.startsAt, contactId: B.contactId }).from(B).where(and(
    eq(B.status, "booked"), sql`${B.contactId} is not null`, gt(B.startsAt, from), lte(B.startsAt, to),
    sql`not exists (select 1 from waivers w where w.contact_id = ${B.contactId} and w.valid_until >= (${B.startsAt} at time zone 'Europe/Riga')::date)`,
  )).orderBy(asc(B.startsAt));
}

const REQUEST_TEXT = "{имя}, ждём вас в Polar {дата}. Перед первым визитом заполните короткую анкету здоровья (около минуты): {ссылка}";

defineRule({
  key: "polar.waiver_request", title: "Анкета здоровья: отправить ссылку", business: "polar",
  defaultLevel: 3, maxLevel: 4, requires: ["канал"], defaultParams: { windowDays: 14, text: REQUEST_TEXT },
  sweep: async ({ cfg, now }) => {
    if (!inSendingHours(now)) return [];
    const days = Number(cfg.params.windowDays) || 14;
    const rows = await bookingsWithoutWaiver(now, new Date(now.getTime() + days * 24 * H));
    return rows.map((r) => ({ key: r.id, entity: { type: "booking", id: r.id }, contactId: r.contactId, data: { startsAt: r.startsAt.toISOString() } }));
  },
  runHit: async ({ cfg, now }, hit) => {
    const plan = messagePlan(cfg.level);
    if (plan.mode === "skip") return skipped(plan.reason!);
    const bookingId = hit.entity!.id;
    const [b] = await db().select().from(schema.bookings).where(eq(schema.bookings.id, bookingId));
    if (!b || b.status !== "booked" || !b.contactId || b.startsAt.getTime() <= now.getTime()) return skipped("запись отменена или уже прошла");
    const [contact] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, b.contactId));
    if (!contact) return skipped("клиент не найден");
    const badge = (await healthBadges([contact.id], b.startsAt)).get(contact.id);
    if (badge && badge.badge !== "none") return skipped("действующая анкета уже есть", { contactId: contact.id });
    const refKey = `rule:waiver_request:${b.id}`;
    const [existing] = await db().select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.refKey, refKey));
    if (existing) return skipped("задача по этой записи уже есть", { contactId: contact.id });
    if (await liveWaiverLink(contact.id, now)) return skipped("ссылка на анкету уже выдана и ещё действует", { contactId: contact.id });
    const when = fmt(b.startsAt, "d MMMM, HH:mm");
    if (plan.mode === "remind") {
      const task = await createAutoTask({ refKey, title: `Отправить анкету здоровья: ${contact.name || "клиент"}`.slice(0, 300), dueAt: await inWindow(now), business: "polar", contactId: contact.id });
      return fromRuleResult({ task, refKey, contactId: contact.id }, "task.create", cfg.level, { entity: { type: "booking", id: b.id } });
    }
    // The link lives until the day after the visit; its token goes only into the draft text (shown once in «Отправить вручную»).
    const ttlDays = Math.min(120, Math.max(30, Math.ceil((b.startsAt.getTime() - now.getTime()) / (24 * H)) + 2));
    const link = await withTx((tx) => issueWaiverLink(tx, { contactId: contact.id, bookingId: b.id, ttlDays, actor: AUTOMATION("polar.waiver_request"), now }));
    const text = fillTemplate(String(cfg.params.text || REQUEST_TEXT), { имя: (contact.name || "").split(" ")[0] || "Здравствуйте", дата: when, ссылка: link.url });
    const channel = contact.phone ? "whatsapp" as const : contact.email ? "email" as const : undefined;
    const task = await createAutoTask({
      refKey, title: `Отправить анкету здоровья: ${contact.name || "клиент"}`.slice(0, 300), dueAt: await inWindow(now), business: "polar",
      contactId: contact.id, draft: text, channel,
    });
    const out = fromRuleResult({ task, refKey, contactId: contact.id }, "message.draft", cfg.level, { entity: { type: "booking", id: b.id } });
    if (plan.mode !== "auto" || !task) return out;
    const s = await sendDraftTask(task, "polar");
    return s.sent ? { ...out, steps: [...(out.steps ?? []), { action: "message.send", status: "ok" as const, output: {} }] } : { ...out, effectiveLevel: 3, reason: s.reason };
  },
});

defineRule({
  key: "polar.waiver_onsite", title: "Анкеты нет за 3 часа до визита", business: "polar",
  defaultLevel: 4, maxLevel: 4, defaultParams: { hoursBefore: 3 },
  sweep: async ({ cfg, now }) => {
    const hours = Number(cfg.params.hoursBefore) || 3;
    const rows = await bookingsWithoutWaiver(now, new Date(now.getTime() + hours * H));
    return rows.map((r) => ({ key: `${r.id}:${r.startsAt.toISOString()}`, entity: { type: "booking", id: r.id }, contactId: r.contactId }));
  },
  runHit: async ({ cfg, now }, hit) => {
    if (internalPlan(cfg.level).mode === "skip") return skipped("Режим «Вручную»");
    const [b] = await db().select().from(schema.bookings).where(eq(schema.bookings.id, hit.entity!.id));
    if (!b || b.status !== "booked" || !b.contactId) return skipped("запись отменена");
    if (b.startsAt.toISOString() !== hit.key.split(":").slice(1).join(":")) return skipped("запись перенесена");
    const [contact] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, b.contactId));
    if (!contact) return skipped("клиент не найден");
    const badge = (await healthBadges([contact.id], b.startsAt)).get(contact.id);
    if (badge && badge.badge !== "none") return skipped("анкета уже есть", { contactId: contact.id });
    const [admin] = await db().select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.active, true), eq(schema.users.job, "admin"))).limit(1);
    const refKey = `rule:waiver_onsite:${b.id}`;
    const [existing] = await db().select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.refKey, refKey));
    if (existing) return fromRuleResult({ task: null, refKey, contactId: contact.id }, "task.create", cfg.level);
    const task = await withTx((tx) => createTask(tx, {
      title: `Попросить заполнить анкету на месте: ${contact.name || "гость"}, ${fmt(b.startsAt, "HH:mm")}`.slice(0, 300), business: "polar", contactId: contact.id,
      assigneeId: admin?.id ?? null, dueAt: new Date(Math.max(now.getTime(), b.startsAt.getTime() - 30 * 60_000)), priority: "high", refKey,
      subjectType: "booking", subjectId: b.id,
      description: "Анкеты здоровья нет. В карточке клиента нажмите «Ссылка на анкету» и дайте гостю заполнить её с телефона до начала.",
    }, AUTOMATION("polar.waiver_onsite")));
    return fromRuleResult({ task, refKey, contactId: contact.id }, "task.create", cfg.level, { entity: { type: "booking", id: b.id } });
  },
});

defineRule({
  key: "polar.waiver_review", title: "Анкета: решить допуск", business: "polar",
  on: ["waiver.signed"], defaultLevel: 4, maxLevel: 4,
  match: (ev) => (ev.payload as { result?: string }).result !== "ok",
  idempotencyKey: (ev) => `polar.waiver_review:${(ev.payload as { waiverId: string }).waiverId}`,
  run: async ({ cfg, event }) => {
    if (internalPlan(cfg.level).mode === "skip") return skipped("Режим «Вручную»");
    const p = event.payload as { waiverId: string; result: string };
    const [w] = await db().select({ id: schema.waivers.id, contactId: schema.waivers.contactId, bookingId: schema.waivers.bookingId, decision: schema.waivers.decision }).from(schema.waivers).where(eq(schema.waivers.id, p.waiverId));
    if (!w) return skipped("анкета не найдена");
    if (w.decision) return skipped("решение уже принято");
    const [contact] = await db().select({ name: schema.contacts.name }).from(schema.contacts).where(eq(schema.contacts.id, w.contactId));
    const [b] = w.bookingId ? await db().select({ startsAt: schema.bookings.startsAt }).from(schema.bookings).where(eq(schema.bookings.id, w.bookingId)) : [];
    const owners = await ownerIds();
    const refKey = `rule:waiver_review:${w.id}`;
    const [existing] = await db().select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.refKey, refKey));
    if (existing) return skipped("задача уже есть", { contactId: w.contactId });
    const task = await withTx((tx) => createTask(tx, {
      title: `Решить допуск по анкете: ${contact?.name || "клиент"}${b ? `, визит ${fmt(b.startsAt, "d MMM, HH:mm")}` : ""}`.slice(0, 300), business: "polar", contactId: w.contactId,
      assigneeId: owners[0] ?? null, dueAt: new Date(), priority: "high", refKey, subjectType: "contact", subjectId: w.contactId,
      description: "Ответы видны в карточке клиента, блок «Здоровье»: владельцу и после подтверждения кодом. Здесь подробностей нет.",
    }, AUTOMATION("polar.waiver_review")));
    if (owners.length) await notifyNow({ to: owners, kind: "watcher_update", entity: { type: "task", id: task.id }, title: `Анкета: нужно решить допуск, ${contact?.name || "клиент"}`, body: "", actorId: "automation:polar.waiver_review", dedupeKey: `waiver_review:${w.id}` });
    return { status: "succeeded", contactId: w.contactId, entity: { type: "task", id: task.id }, steps: [{ action: "task.create", status: "ok", output: { taskId: task.id } }] };
  },
});

defineRule({
  key: "health.waiver_retention", title: "Анкеты: удалить ответы через 12 месяцев после визита", business: null,
  defaultLevel: 4, maxLevel: 4,
  // One hit per day while something is due: the run key makes a second pass the same day a no-op.
  sweep: async ({ now }) => ((await dueWaiverIds(now)).length ? [{ key: `purge:${now.toISOString().slice(0, 10)}` }] : []),
  runHit: async ({ now }) => {
    const ids = await purgeDueWaivers(now);
    return ids.length ? { status: "succeeded", steps: [{ action: "waiver.purge", status: "ok", output: { count: ids.length } }] } : skipped("срок хранения ещё не вышел");
  },
});
