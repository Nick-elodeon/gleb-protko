/**
 * Processes 36 and 37 (SPEC §6, D-48). Registered by `src/lib/engine/index.ts` (import «../feedback/rules», requests-w4.md).
 *
 *   36 polar.feedback / hs.feedback — a closed Polar visit / a handed-over HomeStory order, `delayHours` later (default 3,
 *      never at night: nothing between 21:00 and 09:00 Riga, the morning sweep picks it up): a link `/f/<token>` is issued and a
 *      message asking to rate goes to «К отправке» (a task with the ready text; the channel sends it at level 4, otherwise it
 *      stays a manual task). The Google link is NOT here: every client gets it after the rating (D-48, no review-gating).
 *   37 feedback.low_score — rating ≤ 3: at once a task «Позвонить» for the responsible person with a call script, and a
 *      notification to the owner. Rating ≥ 4: nothing but the record.
 *
 * Both are idempotent: a run per hit/feedback (engine key) and a task per `refKey`.
 */
import { and, eq, gte, isNotNull, lte, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business, Contact, Task } from "../db/schema";
import { defineRule, type RuleDef } from "../engine/registry";
import { internalPlan, messagePlan, sendDraftTask, skipped } from "../engine/actions";
import { notifyNow, ownerIds } from "../engine/consumers";
import { createAutoTask, createTask, inWindow } from "../crm/tasks";
import { channelOf, contactOf } from "../crm/rules";
import { fillTemplate } from "../crm/constants";
import { SYSTEM, withTx } from "../mutate";
import { FEEDBACK_RECEIVED } from "./events";
import { issueFeedbackLink } from "./service";
import { firstName, isLow, isQuietHour } from "./types";
import { revokeLink } from "../links";

const H = 3_600_000, D = 24 * H;
const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : Number.isFinite(Number(v)) && v !== "" && v !== null ? Number(v) : d);
const hourRiga = (d: Date) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Riga", hour: "2-digit", hourCycle: "h23" }).format(d));
const lang = (c: Contact) => (c.language === "lv" || c.language === "en" ? c.language : "ru") as "ru" | "lv" | "en";

export const POLAR_ASK = "{имя}, спасибо, что заглянули в Polar! Оцените визит одним нажатием, это займёт полминуты: {ссылка}";
export const HOMESTORY_ASK = "{имя}, спасибо, что выбрали HomeStory! Как вам заказ? Оцените одним нажатием: {ссылка}";

/** A client is not asked again within this time (several visits in a week = one request). */
const ASK_EVERY_DAYS = 30;

async function askedRecently(contactId: string, now: Date): Promise<boolean> {
  const since = new Date(now.getTime() - ASK_EVERY_DAYS * D);
  const [l] = await db().select({ id: schema.clientLinks.id }).from(schema.clientLinks).where(and(
    eq(schema.clientLinks.contactId, contactId), eq(schema.clientLinks.purpose, "feedback"), gte(schema.clientLinks.createdAt, since), sql`${schema.clientLinks.revokedAt} is null`,
  )).limit(1);
  if (l) return true;
  // «Только напомнить» issues no link: the reminder task itself is the mark.
  const [t] = await db().select({ id: schema.tasks.id }).from(schema.tasks).where(and(
    eq(schema.tasks.contactId, contactId), sql`${schema.tasks.refKey} like 'rule:feedback_ask:%'`, gte(schema.tasks.createdAt, since),
  )).limit(1);
  return Boolean(t);
}

type AskInput = { business: Business; ref: { type: "booking" | "order"; id: string }; contactId: string; level: 0 | 1 | 2 | 3 | 4; text: string; now: Date };

/** Issue the link and put the request into «К отправке». Returns the journal outcome. */
async function ask(a: AskInput): Promise<import("../engine/registry").RunOutcome> {
  const plan = messagePlan(a.level);
  if (plan.mode === "skip") return skipped(plan.reason!);
  const contact = await contactOf(a.contactId);
  if (!contact) return skipped("клиент не найден");
  if (await askedRecently(contact.id, a.now)) return skipped(`клиента уже просили оценить за последние ${ASK_EVERY_DAYS} дн.`);
  const refKey = `rule:feedback_ask:${a.ref.type}:${a.ref.id}`;
  const [exists] = await db().select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.refKey, refKey));
  if (exists) return skipped("просьба об оценке уже подготовлена");
  const title = `Попросить оценить ${a.business === "homestory" ? "заказ" : "визит"}: ${contact.name}`.slice(0, 300);
  const base = { refKey, title, dueAt: await inWindow(a.now), business: a.business, contactId: contact.id, channel: channelOf(contact) };
  // «Только напомнить»: a task without text and without a link (nothing is issued that nobody will send).
  if (plan.mode === "remind") {
    const task = await createAutoTask(base);
    return { status: "succeeded", effectiveLevel: a.level, contactId: contact.id, entity: a.ref, steps: [{ action: "task.create", status: task ? "ok" : "skipped", output: { taskId: task?.id ?? null } }] };
  }
  const link = await withTx((tx) => issueFeedbackLink(tx, { ref: a.ref, contactId: contact.id, business: a.business, lang: lang(contact), actor: SYSTEM, now: a.now }));
  const text = fillTemplate(a.text, { имя: firstName(contact.name) || "Здравствуйте", ссылка: link.url });
  const task = await createAutoTask({ ...base, draft: text });
  if (!task) {
    await withTx((tx) => revokeLink(tx, link.id, SYSTEM)); // a parallel run won: its link is the one that was sent
    return skipped("просьба об оценке уже подготовлена");
  }
  const out = { status: "succeeded" as const, effectiveLevel: a.level, contactId: contact.id, entity: a.ref, steps: [{ action: "link.create", status: "ok" as const }, { action: "message.draft", status: "ok" as const, output: { taskId: task.id } }] };
  if (plan.mode !== "auto") return out;
  const s = await sendDraftTask(task as Task, a.business);
  return s.sent ? out : { ...out, effectiveLevel: 3, reason: s.reason };
}

/** The sweep window: visits that ended `delayHours`..`delayHours + maxAgeHours` ago; nothing at night. */
function window(cfg: { params: Record<string, unknown> }, now: Date): { from: Date; to: Date } | null {
  if (isQuietHour(hourRiga(now), num(cfg.params.quietFrom, 21), num(cfg.params.quietTo, 9))) return null;
  const delay = Math.max(0, num(cfg.params.delayHours, 3));
  const maxAge = Math.max(1, num(cfg.params.maxAgeHours, 36));
  return { from: new Date(now.getTime() - (delay + maxAge) * H), to: new Date(now.getTime() - delay * H) };
}

const PARAMS = { delayHours: 3, maxAgeHours: 36, quietFrom: 21, quietTo: 9 };

export const polarFeedback = defineRule({
  key: "polar.feedback", title: "Просьба оценить визит", business: "polar",
  defaultLevel: 3, maxLevel: 4, requires: ["канал"], defaultParams: { ...PARAMS, text: POLAR_ASK },
  sweep: async ({ cfg, now }) => {
    const w = window(cfg, now);
    if (!w) return [];
    const B = schema.bookings;
    const end = sql`coalesce(${B.endsAt}, ${B.startsAt})`;
    const rows = await db().select({ id: B.id, contactId: B.contactId }).from(B)
      .where(and(eq(B.status, "attended"), isNotNull(B.contactId), sql`${end} <= ${w.to.toISOString()}::timestamptz`, sql`${end} >= ${w.from.toISOString()}::timestamptz`));
    return rows.map((r) => ({ key: r.id, entity: { type: "booking", id: r.id }, contactId: r.contactId }));
  },
  runHit: async ({ cfg, now }, hit) => {
    const [b] = await db().select().from(schema.bookings).where(eq(schema.bookings.id, hit.entity!.id));
    if (!b || b.status !== "attended" || !b.contactId) return skipped("визит уже не «Пришёл» или без клиента");
    return ask({ business: "polar", ref: { type: "booking", id: b.id }, contactId: b.contactId, level: cfg.level, text: String(cfg.params.text || POLAR_ASK), now });
  },
});

export const homestoryFeedback = defineRule({
  key: "hs.feedback", title: "Просьба оценить заказ", business: "homestory",
  defaultLevel: 3, maxLevel: 4, requires: ["канал"], defaultParams: { ...PARAMS, text: HOMESTORY_ASK },
  sweep: async ({ cfg, now }) => {
    const w = window(cfg, now);
    if (!w) return [];
    const O = schema.orders;
    const at = sql`coalesce(${O.completedAt}, ${O.stageChangedAt})`;
    const rows = await db().select({ id: O.id, contactId: O.contactId }).from(O)
      .where(and(eq(O.stage, "done"), sql`${at} <= ${w.to.toISOString()}::timestamptz`, sql`${at} >= ${w.from.toISOString()}::timestamptz`));
    return rows.map((r) => ({ key: r.id, entity: { type: "order", id: r.id }, contactId: r.contactId }));
  },
  runHit: async ({ cfg, now }, hit) => {
    const [o] = await db().select().from(schema.orders).where(eq(schema.orders.id, hit.entity!.id));
    if (!o || o.stage !== "done") return skipped("заказ уже не «Выдан»");
    return ask({ business: "homestory", ref: { type: "order", id: o.id }, contactId: o.contactId, level: cfg.level, text: String(cfg.params.text || HOMESTORY_ASK), now });
  },
});

// ------------------------------------------------------------------ 37

export function callScript(p: { name: string; business: Business; rating: number; text: string }): string {
  const brand = p.business === "homestory" ? "HomeStory" : "Polar Recovery Club";
  const who = firstName(p.name) || "Здравствуйте";
  return [
    `Здравствуйте, ${who}! Это ${brand}.`,
    `Вы оценили нас на ${p.rating} из 5 — спасибо, что сказали честно. Можно пару минут: что именно не получилось?`,
    p.text ? `Что написал клиент: «${p.text.replace(/\s+/g, " ").slice(0, 500)}».` : "Текста в отзыве нет: начните с вопроса «что мы могли сделать лучше?».",
    "Слушайте, не оправдывайтесь. Извинитесь за то, что было неприятно. Предложите конкретное: исправить, вернуться, компенсировать — по ситуации.",
    "После звонка: запишите, что узнали, в карточке отзыва и закройте её.",
  ].join("\n\n");
}

async function responsible(f: typeof schema.feedback.$inferSelect): Promise<{ assignee: string | null; orderId: string | null }> {
  const owners = await ownerIds();
  if (f.business === "homestory" && f.refType === "order" && f.refId) {
    const [o] = await db().select({ id: schema.orders.id, dealId: schema.orders.dealId }).from(schema.orders).where(eq(schema.orders.id, f.refId));
    if (o?.dealId) {
      const [d] = await db().select({ ownerId: schema.deals.ownerId }).from(schema.deals).where(eq(schema.deals.id, o.dealId));
      if (d?.ownerId) return { assignee: d.ownerId, orderId: o.id };
    }
    return { assignee: owners[0] ?? null, orderId: o?.id ?? null };
  }
  return { assignee: owners[0] ?? null, orderId: null };
}

export const lowScore = defineRule({
  key: "feedback.low_score", title: "Низкая оценка: позвонить клиенту", business: null,
  on: [FEEDBACK_RECEIVED], defaultLevel: 4, maxLevel: 4, staleAfterMin: 3 * 24 * 60,
  match: (ev) => isLow(Number((ev.payload as { rating?: number }).rating)),
  idempotencyKey: (ev) => `feedback.low_score:${ev.entityId}`,
  run: async ({ cfg, event, now }) => {
    const plan = internalPlan(cfg.level);
    if (plan.mode === "skip") return skipped(plan.reason!);
    const [f] = await db().select().from(schema.feedback).where(eq(schema.feedback.id, event.entityId!));
    if (!f) return skipped("отзыв не найден");
    if (!isLow(f.rating)) return skipped("оценка уже выше трёх: звонить не нужно");
    const contact = await contactOf(f.contactId);
    const { assignee, orderId } = await responsible(f);
    const refKey = `rule:feedback_low:${f.id}`;
    const entity = { type: "feedback", id: f.id };
    const [existing] = await db().select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.refKey, refKey));
    let taskId = existing?.id ?? null;
    if (!existing) {
      const dueAt = await inWindow(now);
      try {
        const t = await withTx((tx) => createTask(tx, {
          title: `Позвонить: оценка ${f.rating} из 5${contact ? ` — ${contact.name}` : ""}`.slice(0, 300), business: f.business, assigneeId: assignee,
          contactId: f.contactId, orderId, subjectType: "feedback", subjectId: f.id, refKey, priority: "high", labels: ["feedback"],
          dueAt, description: plan.mode === "remind" ? `Оценка ${f.rating} из 5. Позвоните клиенту.` : callScript({ name: contact?.name ?? "", business: f.business, rating: f.rating, text: f.text }),
        }, { kind: "automation", id: "feedback.low_score" }));
        taskId = t.id;
      } catch (e) {
        const code = (e as { code?: string; cause?: { code?: string } }).code ?? (e as { cause?: { code?: string } }).cause?.code;
        if (code !== "23505") throw e; // a parallel run made it
      }
    }
    if (taskId && !f.taskId) await db().update(schema.feedback).set({ taskId }).where(eq(schema.feedback.id, f.id));
    // The owner always hears about it (the assignee already got the «assigned» notification).
    const owners = (await ownerIds()).filter((u) => u !== assignee);
    const ids = owners.length ? await notifyNow({
      to: owners, kind: "watcher_update", entity, title: `Низкая оценка ${f.rating} из 5${contact ? `: ${contact.name}` : ""}`,
      body: f.text ? f.text.slice(0, 200) : "Без текста. Задача «Позвонить» поставлена.", actorId: "automation:feedback.low_score",
      actions: [{ key: "open", label: "Открыть" }], dedupeKey: `feedback_low:${f.id}`,
    }) : [];
    return { status: "succeeded", effectiveLevel: cfg.level, contactId: f.contactId, entity, steps: [
      { action: "task.create", status: taskId ? "ok" : "skipped", output: { taskId, existed: Boolean(existing) } },
      { action: "notify", status: ids.length ? "ok" : "skipped", output: { ids } },
    ] };
  },
});

export const FEEDBACK_RULES: RuleDef[] = [polarFeedback, homestoryFeedback, lowScore];
