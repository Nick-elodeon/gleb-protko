/**
 * Автоматика КП (4A): уведомления «клиент принял КП», «КП открыто 3 раза», «вопрос клиента» и процесс `hs.quote_hot`
 * («горячее» КП → задача «Позвонить» с заготовкой разговора). Файл подключается из src/lib/engine/index.ts.
 * Все потребители идемпотентны: ключи дедупликации уведомлений и `idempotencyKey` процесса.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "./db";
import type { Quote } from "./db/schema";
import { defineRule } from "./engine/registry";
import { defineConsumer, notifyNow, ownerIds } from "./engine/consumers";
import { internalPlan, skipped } from "./engine/actions";
import { createTask } from "./crm/tasks";
import { fmtMoney } from "./money";
import { withTx } from "./mutate";
import { computeTotals } from "./quote";
import { QUOTE_HOT_WINDOW_HOURS, QUOTE_VIEWS_THRESHOLD, responsibleOf } from "./quote-public";

const quoteOf = async (id: string | null): Promise<Quote | null> => {
  if (!id) return null;
  const [q] = await db().select().from(schema.quotes).where(eq(schema.quotes.id, id));
  return q ?? null;
};
/** Ответственный (если есть) + владельцы: «Глебу в Telegram» приходит всегда. */
async function recipients(q: Pick<Quote, "orderId" | "dealId">): Promise<string[]> {
  const r = await responsibleOf(q);
  return [...new Set([...(r ? [r] : []), ...(await ownerIds())])];
}
const EXT_ACTOR = "client_link";

defineConsumer({
  key: "notify.quote_accepted", on: ["quote.accepted"],
  run: async (ev) => {
    const p = ev.payload as { quoteId: string; number: string; acceptedBy: string; totalCents: number };
    const q = await quoteOf(p.quoteId);
    if (!q) return;
    await notifyNow({
      to: await recipients(q), kind: "watcher_update", entity: { type: "quote", id: q.id },
      title: `Клиент принял КП №${p.number}`, body: `${p.acceptedBy} · ${fmtMoney(p.totalCents, { decimals: "always" })}. Дальше: предоплата.`, actorId: EXT_ACTOR,
      actions: [{ key: "open", label: "Открыть" }], dedupeKey: `quote_accepted:${q.id}`,
    });
  },
});

defineConsumer({
  key: "notify.quote_question", on: ["quote.question_asked", "order.question_asked"],
  run: async (ev) => {
    const p = ev.payload as { quoteId?: string; orderId?: string | null; number?: string; commentId: string };
    const [c] = await db().select({ body: schema.comments.body }).from(schema.comments).where(eq(schema.comments.id, p.commentId));
    const q = await quoteOf(p.quoteId ?? null);
    let to: string[] = await ownerIds();
    let what = "";
    if (q) { to = await recipients(q); what = `по КП №${q.number}`; }
    else if (p.orderId) {
      const [o] = await db().select({ number: schema.orders.number, a: schema.orders.assigneeId }).from(schema.orders).where(eq(schema.orders.id, p.orderId));
      if (o?.a) to = [...new Set([o.a, ...to])];
      what = o ? `по заказу №${o.number}` : "";
    }
    const text = (c?.body ?? "").split("\n\n").slice(1).join("\n\n") || (c?.body ?? "");
    await notifyNow({
      to, kind: "commented", entity: q ? { type: "quote", id: q.id } : p.orderId ? { type: "order", id: p.orderId } : null,
      title: `Вопрос клиента ${what}`.trim(), body: text.slice(0, 300), actorId: EXT_ACTOR,
      actions: [{ key: "open", label: "Открыть" }], dedupeKey: `client_question:${p.commentId}`,
    });
  },
});

/** «КП открыто 3 раза»: один раз на ссылку, пока клиент не принял и не отказался. */
defineConsumer({
  key: "notify.quote_views", on: ["link.viewed"],
  run: async (ev) => {
    const p = ev.payload as { linkId: string; purpose: string; views: number };
    if (p.purpose !== "quote" || p.views !== QUOTE_VIEWS_THRESHOLD) return;
    const q = await quoteOf(ev.entityId);
    if (!q || q.status !== "sent") return;
    await notifyNow({
      to: await recipients(q), kind: "watcher_update", entity: { type: "quote", id: q.id },
      title: `КП №${q.number} открыто ${QUOTE_VIEWS_THRESHOLD} раза`, body: "Клиент смотрит предложение, но ещё не ответил.", actorId: EXT_ACTOR,
      actions: [{ key: "open", label: "Открыть" }], dedupeKey: `quote_views:${p.linkId}`,
    });
  },
});

const when = (d: Date | null) => (d ? new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Riga", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }).format(d) : "");

defineRule({
  key: "hs.quote_hot", title: "КП открыто 3 раза — позвонить клиенту", business: "homestory",
  on: ["link.viewed"], defaultLevel: 2, maxLevel: 2, defaultParams: { windowHours: QUOTE_HOT_WINDOW_HOURS },
  staleAfterMin: 24 * 60,
  match: (ev) => { const p = ev.payload as { purpose?: string; views?: number }; return p.purpose === "quote" && (p.views ?? 0) >= QUOTE_VIEWS_THRESHOLD; },
  // Один запуск на ссылку: 4-е, 5-е открытие того же КП задачу не плодят.
  idempotencyKey: (ev) => `hs.quote_hot:${(ev.payload as { linkId: string }).linkId}`,
  run: async ({ cfg, event }) => {
    const plan = internalPlan(cfg.level);
    if (plan.mode === "skip") return skipped(plan.reason!);
    const p = event.payload as { linkId: string; views: number };
    const q = await quoteOf(event.entityId);
    if (!q) return skipped("КП не найдено");
    if (q.status !== "sent") return skipped("КП уже принято, отклонено или заменено");
    const [link] = await db().select().from(schema.clientLinks).where(eq(schema.clientLinks.id, p.linkId));
    const hours = Number(cfg.params.windowHours ?? QUOTE_HOT_WINDOW_HOURS);
    if (!link?.firstSeenAt) return skipped("нет данных о просмотрах");
    if (event.occurredAt.getTime() - link.firstSeenAt.getTime() > hours * 3_600_000) return skipped(`открытия растянулись больше чем на ${hours} ч: не «горячее» КП`);
    if (!q.orderId) return skipped("КП без заказа: некому позвонить");
    const [o] = await db().select().from(schema.orders).where(eq(schema.orders.id, q.orderId));
    if (!o) return skipped("заказ не найден");
    const [contact] = await db().select({ name: schema.contacts.name }).from(schema.contacts).where(eq(schema.contacts.id, o.contactId));
    const totals = await computeTotals(q);
    const first = (contact?.name ?? "").trim().split(/\s+/)[0] ?? "";
    const assignee = (await responsibleOf(q)) ?? (await ownerIds())[0] ?? null;
    let managerName = "";
    if (assignee) {
      const [u] = await db().select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, assignee));
      managerName = (u?.name ?? "").trim().split(/\s+/)[0] ?? "";
    }
    const script = plan.mode === "remind" ? null : [
      `Здравствуйте${first ? `, ${first}` : ""}! Это ${managerName || "менеджер"} из HomeStory.`,
      `Вы смотрели наше предложение №${q.number} на ${fmtMoney(totals.total, { decimals: "always" })}. Удобно сейчас пару минут?`,
      "Подскажу по тканям и срокам, отвечу на вопросы. Если всё устраивает, подтвердите по ссылке или прямо сейчас по телефону, и мы запустим работу.",
      totals.prepay > 0 ? `Предоплата ${fmtMoney(totals.prepay, { decimals: "always" })}.` : "",
      q.validUntil ? `Предложение действует до ${q.validUntil.split("-").reverse().join(".")}.` : "",
    ].filter(Boolean).join("\n");
    const description = [`КП №${q.number} открыто ${p.views} раза за ${hours} ч, клиент не ответил (последний раз ${when(link.lastSeenAt)}).`, script ? `\nЗаготовка разговора:\n${script}` : ""].join("\n").trim();
    const refKey = `rule:quote_hot:${q.id}`;
    const [existing] = await db().select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.refKey, refKey));
    if (existing) return skipped("задача по этому КП уже есть", { entity: { type: "task", id: existing.id } });
    try {
      const task = await withTx((tx) => createTask(tx, {
        title: `Позвонить: ${contact?.name ?? "клиент"}, КП №${q.number} открыто ${p.views} раза`.slice(0, 300), description, business: "homestory", assigneeId: assignee,
        contactId: o.contactId, orderId: o.id, dealId: o.dealId, refKey, dueAt: new Date(), priority: "high",
      }, { kind: "automation", id: "hs.quote_hot" }));
      return { status: "succeeded", effectiveLevel: cfg.level, contactId: o.contactId, entity: { type: "task", id: task.id }, steps: [{ action: "task.create", status: "ok", output: { taskId: task.id, refKey } }] };
    } catch (e) {
      const code = (e as { code?: string; cause?: { code?: string } }).code ?? (e as { cause?: { code?: string } }).cause?.code;
      if (code === "23505") return skipped("задача по этому КП уже есть (параллельный запуск)");
      throw e;
    }
  },
});
