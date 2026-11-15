/**
 * «Закрыть день» (SPEC §3.12): конец смены за ≤3 минуты. `closeDayPlan()` предзаполняет всё, что можно решить за человека;
 * `closeDay()` применяет исключения одной транзакцией и записывает итог задачей из шаблона `polar.shift_close`
 * (для HomeStory — обычной задачей «Закрытие дня»).
 */
import { and, eq, gte, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import { mutate, emit, withTx, type Tx } from "../mutate";
import type { Session } from "../auth";
import { notify, deliverMany } from "../notify";
import { addRigaDays, tomorrowInWindow, ymd } from "../time";
import { getSetting } from "../settings";
import { bookingsForDay, dayRange, type DayBooking } from "../crm/bookings";
import { createFromTemplate, createTask, loadChecklist, postponeTask, setTaskStatus, updateChecklistItem } from "../crm/tasks";
import { recomputeContactStats } from "../crm/stats";
import { emit as emitLegacy } from "../crm/events";
import { registerRules } from "../crm/rules";
import { NotFound, UserError } from "../crm/errors";
import { arriveTx, type ArriveResult } from "./arrive";
import { HealthBlockError, HEALTH_BLOCKED } from "../health/guard";
import { fmtMoney, toCents } from "../money";
import { dayBounds } from "../overview";

export const CASH_TOLERANCE_CENTS = 500;

export type CloseVisit = { id: string; time: Date; name: string; service: string; proposed: "attend" | "no_show"; reason: string; expectCents: number; paidCents: number; pass: boolean };
/** own=false: задача без исполнителя (или чужая) — в «Закрыть день» по умолчанию остаётся как есть. */
export type CloseTask = { id: string; title: string; dueAt: Date | null; overdue: boolean; own: boolean };
export type FreeWindow = { resource: string; from: string; to: string };
export type CloseDayPlan = {
  day: string;
  business: Business;
  alreadyClosed: { taskId: string } | null;
  visits: CloseVisit[];
  cashExpectedCents: number;
  tasks: CloseTask[];
  outbox: CloseTask[];
  tomorrow: { bookings: number; free: FreeWindow[] };
  /** HomeStory: что осталось недоделанным за день. */
  hs: { stageNoMessage: { orderId: string; number: number; name: string; stage: string }[]; draftQuotes: { id: string; number: string }[]; installNoPhoto: { taskId: string; title: string }[] };
};

const mineTasks = (s: Pick<Session, "userId" | "role">, biz: Business) => {
  const t = schema.tasks;
  return and(eq(t.done, false), isNull(t.archivedAt), sql`(${t.business} is null or ${t.business} = ${biz})`,
    s.role === "owner" || s.role === "manager" ? or(eq(t.assigneeId, s.userId), isNull(t.assigneeId)) : eq(t.assigneeId, s.userId));
};

export const closeRefKey = (biz: Business, day: string, userId: string) => `dayclose:${biz}:${day}:${userId}`;

/** Свободные окна завтра по ресурсам: рабочие часы из расписания минус записи; только окна от часа. */
export function freeWindows(rows: Pick<DayBooking, "resourceKey" | "startsAt" | "endsAt" | "status">[], hours: [string, string] | null, resources: { key: string; name: string }[], dayStart: Date): FreeWindow[] {
  if (!hours) return [];
  const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  const out: FreeWindow[] = [];
  for (const r of resources) {
    const busy = rows.filter((b) => b.resourceKey === r.key && b.status !== "cancelled" && b.status !== "no_show")
      .map((b) => [Math.round((b.startsAt.getTime() - dayStart.getTime()) / 60_000), Math.round((b.endsAt.getTime() - dayStart.getTime()) / 60_000)] as const)
      .sort((a, b) => a[0] - b[0]);
    let cur = toMin(hours[0]);
    const end = toMin(hours[1]);
    const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
    for (const [s, e] of busy) {
      if (s - cur >= 60) out.push({ resource: r.name, from: hm(cur), to: hm(Math.min(s, end)) });
      cur = Math.max(cur, e);
    }
    if (end - cur >= 60) out.push({ resource: r.name, from: hm(cur), to: hm(end) });
  }
  return out;
}

export async function closeDayPlan(s: Pick<Session, "userId" | "role">, biz: Business, now = new Date(), day = ymd(now)): Promise<CloseDayPlan> {
  const [prior] = await db().select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.refKey, closeRefKey(biz, day, s.userId)));
  const plan: CloseDayPlan = {
    day, business: biz, alreadyClosed: prior ? { taskId: prior.id } : null, visits: [], cashExpectedCents: 0, tasks: [], outbox: [],
    tomorrow: { bookings: 0, free: [] }, hs: { stageNoMessage: [], draftQuotes: [], installNoPhoto: [] },
  };
  const t = schema.tasks;
  const open = await db().select().from(t).where(and(mineTasks(s, biz), or(isNull(t.dueAt), lt(t.dueAt, dayBounds(new Date(`${day}T12:00:00Z`)).to)))).orderBy(sql`${t.dueAt} asc nulls last`).limit(100);
  const view = (x: typeof open[number]): CloseTask => ({ id: x.id, title: x.title, dueAt: x.dueAt, overdue: !!x.dueAt && x.dueAt < now, own: x.assigneeId === s.userId });
  plan.tasks = open.filter((x) => x.kind !== "outbox" && !(x.refKey ?? "").startsWith("dayclose:")).map(view);
  plan.outbox = open.filter((x) => x.kind === "outbox").map(view);

  if (biz === "polar") {
    const { rows, cfg } = await bookingsForDay(day);
    for (const b of rows) {
      if (b.origin !== "manual" || b.status !== "booked" || b.startsAt > now) continue;
      const done = b.passId !== null || b.paidCents > 0 || b.payMode === "paid";
      plan.visits.push({
        id: b.id, time: b.startsAt, name: b.name ?? "Гость", service: b.serviceTitle, proposed: done ? "attend" : "no_show", expectCents: b.expectCents, paidCents: b.paidCents, pass: b.passId !== null,
        reason: done ? (b.passId ? "по абонементу" : "оплачено") : "не оплачено и не отмечено",
      });
    }
    const { from, to } = dayRange(day);
    const [cash] = await db().select({ s: sql<string>`coalesce(sum(${schema.payments.amount}), 0)::text` }).from(schema.payments)
      .where(and(eq(schema.payments.business, "polar"), eq(schema.payments.method, "cash"), gte(schema.payments.paidAt, from), lt(schema.payments.paidAt, to), isNull(schema.payments.voidedAt)));
    plan.cashExpectedCents = toCents(cash.s);
    const tomorrow = ymd(addRigaDays(from, 1));
    const tm = await bookingsForDay(tomorrow);
    plan.tomorrow.bookings = tm.rows.filter((b) => b.status !== "cancelled").length;
    const wd = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"][new Date(`${tomorrow}T12:00:00Z`).getUTCDay()] as keyof typeof cfg.hours;
    plan.tomorrow.free = freeWindows(tm.rows, cfg.hours[wd], cfg.resources, dayRange(tomorrow).from);
  } else {
    const { from, to } = dayBounds(new Date(`${day}T12:00:00Z`));
    const o = schema.orders;
    const changed = await db().select({ o, name: schema.contacts.name }).from(o).innerJoin(schema.contacts, eq(schema.contacts.id, o.contactId))
      .where(and(gte(o.stageChangedAt, from), lt(o.stageChangedAt, to), ne(o.stage, "new"), ne(o.stage, "cancelled")));
    for (const r of changed) {
      const [m] = await db().select({ n: sql<number>`count(*)::int` }).from(schema.messages).innerJoin(schema.conversations, eq(schema.conversations.id, schema.messages.conversationId))
        .where(and(eq(schema.conversations.contactId, r.o.contactId), eq(schema.messages.direction, "out"), gte(schema.messages.createdAt, r.o.stageChangedAt)));
      const [tk] = await db().select({ n: sql<number>`count(*)::int` }).from(t).where(and(eq(t.orderId, r.o.id), eq(t.kind, "outbox"), gte(t.createdAt, r.o.stageChangedAt)));
      if (!m.n && !tk.n) plan.hs.stageNoMessage.push({ orderId: r.o.id, number: r.o.number, name: r.name, stage: r.o.stage });
    }
    const q = schema.quotes;
    const drafts = await db().select({ id: q.id, number: q.number }).from(q).where(and(eq(q.status, "draft"), lt(q.createdAt, new Date(now.getTime() - 24 * 3600_000))));
    plan.hs.draftQuotes = drafts;
    const inst = await db().select({ id: t.id, title: t.title }).from(t).where(and(eq(t.templateKey, "hs.install"), gte(t.dueAt, from), lt(t.dueAt, to), isNull(t.archivedAt), ne(t.status, "cancelled")));
    for (const x of inst) {
      const cl = await loadChecklist(db(), x.id);
      if (cl.some((i) => i.valueType === "photo" && i.required && !i.done)) plan.hs.installNoPhoto.push({ taskId: x.id, title: x.title });
    }
  }
  return plan;
}

// ------------------------------------------------------------------ apply

export type CloseDayInput = {
  business: Business;
  day?: string;
  visits?: { id: string; action: "attend" | "no_show" | "skip"; amountCents?: number }[];
  /** «Наличных в кассе», центы. Нужны для Polar. */
  cashCents?: number | null;
  cashComment?: string;
  tasks?: { id: string; action: "tomorrow" | "close" | "keep"; reason?: string }[];
  outbox?: { id: string; action: "sent" | "tomorrow" | "keep" }[];
  /** «Как прошёл день» (текст; голос → текст — в волне 5). */
  note?: string;
};
export type CloseDayResult = { taskId: string; duplicate: boolean; attended: number; noShows: number; moved: number; closed: number; sent: number; cashDiffCents: number | null; needsAttention: boolean };

async function ownerIds(tx: Tx): Promise<string[]> {
  return (await tx.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.role, "owner"), eq(schema.users.active, true)))).map((u) => u.id);
}

/** Применить закрытие дня. Всё в одной транзакции: ошибка на любом шаге не оставляет день «закрытым наполовину». */
export async function closeDay(s: Pick<Session, "userId" | "name" | "role" | "job">, input: CloseDayInput, now = new Date()): Promise<CloseDayResult> {
  const day = input.day ?? ymd(now);
  const biz = input.business;
  const refKey = closeRefKey(biz, day, s.userId);
  const actor = { kind: "user" as const, id: s.userId };
  const noShows: string[] = [];
  const notifyIds: string[] = [];

  const result = await withTx(async (tx) => {
    const [prior] = await tx.select().from(schema.tasks).where(eq(schema.tasks.refKey, refKey));
    if (prior) return { taskId: prior.id, duplicate: true, attended: 0, noShows: 0, moved: 0, closed: 0, sent: 0, cashDiffCents: null as number | null, needsAttention: false };

    let expected = 0, diff: number | null = null;
    if (biz === "polar") {
      const { from, to } = dayRange(day);
      const [cash] = await tx.select({ s: sql<string>`coalesce(sum(${schema.payments.amount}), 0)::text` }).from(schema.payments)
        .where(and(eq(schema.payments.business, "polar"), eq(schema.payments.method, "cash"), gte(schema.payments.paidAt, from), lt(schema.payments.paidAt, to), isNull(schema.payments.voidedAt)));
      // Оплаты, которые создадутся этим закрытием, входят в ожидаемое: считаем после отметок (ниже).
      expected = toCents(cash.s);
    }

    // Only what the plan offers this person: visits of the day (Polar only), their own open tasks of this business.
    if (biz !== "polar" && input.visits?.some((v) => v.action !== "skip")) throw new UserError("Визиты отмечаются только при закрытии дня Polar.", 422);
    const { from: dayFrom, to: dayTo } = dayRange(day);
    const taskIds = [...(input.tasks ?? []), ...(input.outbox ?? [])].filter((x) => x.action !== "keep").map((x) => x.id);
    if (taskIds.length) {
      const t = schema.tasks;
      const mine = await tx.select({ id: t.id, kind: t.kind }).from(t).where(and(mineTasks(s, biz), inArray(t.id, taskIds)));
      const kinds = new Map(mine.map((m) => [m.id, m.kind]));
      for (const x of input.tasks ?? []) if (x.action !== "keep" && (!kinds.has(x.id) || kinds.get(x.id) === "outbox")) throw new UserError("Задача не из вашего списка на сегодня: обновите страницу.", 422);
      for (const x of input.outbox ?? []) if (x.action !== "keep" && kinds.get(x.id) !== "outbox") throw new UserError("Сообщение не из вашего списка «Отправить вручную»: обновите страницу.", 422);
    }

    let attended = 0, noShow = 0;
    for (const v of input.visits ?? []) {
      if (v.action === "skip") continue;
      const [b] = await tx.select().from(schema.bookings).where(eq(schema.bookings.id, v.id)).for("update");
      if (!b) throw new NotFound("Запись не найдена: обновите страницу.");
      if (b.origin !== "manual" || b.startsAt < dayFrom || b.startsAt >= dayTo) throw new UserError("Запись не из этого дня: обновите страницу.", 422);
      if (b.status !== "booked") continue; // уже отмечено кем-то другим
      if (v.action === "attend") {
        const r: ArriveResult = await arriveTx(tx, v.id, { id: s.userId, name: s.name }, { amountCents: v.amountCents }).catch((e) => {
          if (e instanceof HealthBlockError) throw new UserError(`«${b.serviceTitle}»: по анкете гостя допуск не подтверждён. Отметьте этот визит в карточке записи (с подтверждением) или как «не пришёл».`, 409, { code: HEALTH_BLOCKED });
          throw e;
        });
        if (r.status === "needs_payment") throw new UserError(`«${b.serviceTitle}»: укажите сумму оплаты или отметьте «не пришёл».`, 422);
        attended++;
        if (r.method === "cash") expected += r.paymentCents;
      } else {
        await tx.update(schema.bookings).set({ status: "no_show" }).where(eq(schema.bookings.id, v.id));
        if (b.contactId) {
          await recomputeContactStats(b.contactId, tx);
          await tx.insert(schema.activities).values({ contactId: b.contactId, business: "polar", kind: "visit", ref: `booking:${v.id}`, actor: s.name, text: `Не пришёл: ${b.serviceTitle}` });
        }
        await mutate(tx, { entityType: "booking", entityId: v.id, actor, changes: { status: ["booked", "no_show"] }, event: { name: "booking.no_show", data: {}, business: "polar" } });
        noShows.push(v.id);
        noShow++;
      }
    }

    if (biz === "polar") {
      if (input.cashCents == null) throw new UserError("Впишите, сколько наличных в кассе.", 422);
      diff = input.cashCents - expected;
      if (Math.abs(diff) > CASH_TOLERANCE_CENTS && !input.cashComment?.trim()) {
        throw new UserError(`Расхождение кассы ${fmtMoney(diff, { decimals: "always" })}: напишите комментарий.`, 422, { reason: "cash_comment" });
      }
    }

    let moved = 0, closed = 0, sent = 0;
    const tomorrow = { until: tomorrowInWindow(now, await getSetting("sendingWindow")) };
    for (const x of input.tasks ?? []) {
      if (x.action === "tomorrow") { await postponeTask(tx, x.id, tomorrow, actor); moved++; }
      else if (x.action === "close") {
        if (!x.reason?.trim()) throw new UserError("Чтобы закрыть задачу, укажите причину.", 422);
        await mutate(tx, { entityType: "task", entityId: x.id, actor, changes: { closeReason: [null, x.reason.trim()] } });
        await setTaskStatus(tx, x.id, "cancelled", actor);
        closed++;
      }
    }
    for (const x of input.outbox ?? []) {
      if (x.action === "sent") { await setTaskStatus(tx, x.id, "done", actor, { force: true }); sent++; }
      else if (x.action === "tomorrow") { await postponeTask(tx, x.id, tomorrow, actor); moved++; }
    }

    const data = {
      day, attended, noShow, moved, closed, sent, note: input.note?.trim() ?? "",
      ...(biz === "polar" ? { cashExpectedCents: expected, cashCents: input.cashCents, cashDiffCents: diff, cashComment: input.cashComment?.trim() ?? "" } : {}),
    };
    const base = { business: biz, assigneeId: s.userId, refKey, data, dueAt: now };
    let task;
    if (biz === "polar") {
      task = await createFromTemplate(tx, "polar.shift_close", base, actor).catch(() => null);
      if (!task) task = await createTask(tx, { ...base, title: "Закрытие смены" }, actor);
    } else task = await createTask(tx, { ...base, title: "Закрытие дня" }, actor);
    if (biz === "polar") {
      const items = await loadChecklist(tx, task.id);
      const cashItem = items.find((i) => i.valueType === "number" && /налич/i.test(i.text));
      if (cashItem && input.cashCents != null) await updateChecklistItem(tx, cashItem.id, { value: input.cashCents / 100 }, actor);
      const marked = items.find((i) => /визиты отмечены/i.test(i.text));
      if (marked) await updateChecklistItem(tx, marked.id, { done: true }, actor);
    }
    await setTaskStatus(tx, task.id, "done", actor, { force: true });

    const needsAttention = diff !== null && Math.abs(diff) > CASH_TOLERANCE_CENTS;
    if (needsAttention) {
      notifyIds.push(...await notify(tx, {
        to: await ownerIds(tx), kind: "watcher_update", entity: { type: "task", id: task.id }, actorId: s.userId,
        title: `Расхождение кассы ${fmtMoney(diff!, { decimals: "always" })}`, body: input.cashComment?.trim() ?? "", dedupeKey: `dayclose-diff:${task.id}`,
      }));
    }
    await emit(tx, "task.status_changed", { data: { from: "todo", to: "done" }, entity: { type: "task", id: task.id }, business: biz, actor });
    return { taskId: task.id, duplicate: false, attended, noShows: noShow, moved, closed, sent, cashDiffCents: diff, needsAttention };
  });

  if (!result.duplicate) {
    // Старый обработчик «неявка → написать клиенту» живёт на шине в памяти; вызываем после коммита.
    registerRules();
    for (const id of noShows) {
      const [b] = await db().select({ cid: schema.bookings.contactId }).from(schema.bookings).where(eq(schema.bookings.id, id));
      await emitLegacy("booking_no_show", { bookingId: id, contactId: b?.cid, actor: s.name });
    }
    await deliverMany(notifyIds);
  }
  return result;
}

/** «Открыть смену»: задача из шаблона `polar.shift_open` на сегодня, одна на день и человека. */
export async function openShift(s: Pick<Session, "userId">, now = new Date()): Promise<{ taskId: string; duplicate: boolean }> {
  const refKey = `shift_open:polar:${ymd(now)}:${s.userId}`;
  return withTx(async (tx) => {
    const [prior] = await tx.select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.refKey, refKey));
    if (prior) return { taskId: prior.id, duplicate: true };
    const t = await createFromTemplate(tx, "polar.shift_open", { business: "polar", assigneeId: s.userId, refKey, dueAt: now }, { kind: "user", id: s.userId });
    return { taskId: t.id, duplicate: false };
  });
}
