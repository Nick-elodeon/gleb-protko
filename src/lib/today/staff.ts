/**
 * «Мой день» сотрудника (SPEC §3.1, телефон): выезды по времени с кнопкой по состоянию («Я выехал» → «Я на месте» → «Готово»),
 * задачи, упоминания, «Закрыть день» после 17:30. Менеджер HomeStory и мастер видят один и тот же экран.
 */
import { and, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Session } from "../auth";
import { mutate, withTx, type Tx } from "../mutate";
import { loadChecklist, setTaskStatus } from "../crm/tasks";
import { NotFound, UserError } from "../crm/errors";
import { dayBounds } from "../overview";
import { t as tl } from "@/i18n";

export type TripStep = "left" | "arrived" | "done";
export type TripState = "planned" | "left" | "arrived";
export const TRIP_TEMPLATES = ["hs.measure", "hs.install"] as const;

/** Главная кнопка выезда по состоянию. */
export const TRIP_BUTTON: Record<TripState, { step: TripStep; label: string }> = {
  planned: { step: "left", label: "Я выехал" },
  left: { step: "arrived", label: "Я на месте" },
  arrived: { step: "done", label: "Готово" },
};

export type TripItem = {
  taskId: string; title: string; at: Date | null; kind: "measure" | "install"; state: TripState;
  address: string | null; contactName: string | null; phone: string | null; orderId: string | null;
  checklist: { done: number; total: number }; photosMissing: string[];
};
export type MyTask = { id: string; title: string; dueAt: Date | null; overdue: boolean };
export type MyDay = {
  trips: TripItem[]; tasks: MyTask[]; mentions: number; closeDayFrom: string;
  /** Кнопка «Закрыть день» видна после 17:30 по Риге. */
  canCloseDay: boolean;
};

export const CLOSE_DAY_FROM_MIN = 17 * 60 + 30;
export const tripState = (data: Record<string, unknown>): TripState => (data.trip === "left" || data.trip === "arrived" ? data.trip : "planned");

function minutesRiga(d: Date): number {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Riga", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  return Number(p.find((x) => x.type === "hour")!.value) * 60 + Number(p.find((x) => x.type === "minute")!.value);
}

export async function myDay(s: Pick<Session, "userId" | "role">, now = new Date()): Promise<MyDay> {
  const t = schema.tasks;
  const { to } = dayBounds(now);
  const mine = s.role === "owner" || s.role === "manager" ? or(eq(t.assigneeId, s.userId), isNull(t.assigneeId)) : eq(t.assigneeId, s.userId);
  const open = await db().select({ t, address: schema.orders.address, name: schema.contacts.name, phone: schema.contacts.phone }).from(t)
    .leftJoin(schema.orders, eq(schema.orders.id, t.orderId))
    .leftJoin(schema.contacts, eq(schema.contacts.id, sql`coalesce(${t.contactId}, ${schema.orders.contactId})`))
    .where(and(eq(t.done, false), isNull(t.archivedAt), isNull(t.parentId), mine, or(isNull(t.dueAt), lt(t.dueAt, to)), sql`${t.kind} <> 'outbox'`))
    .orderBy(sql`${t.dueAt} asc nulls last`).limit(60);
  const trips: TripItem[] = [], tasks: MyTask[] = [];
  for (const r of open) {
    const key = r.t.templateKey;
    if (key && (TRIP_TEMPLATES as readonly string[]).includes(key) && r.t.dueAt) {
      const cl = await loadChecklist(db(), r.t.id);
      trips.push({
        taskId: r.t.id, title: r.t.title, at: r.t.dueAt, kind: key === "hs.measure" ? "measure" : "install", state: tripState(r.t.data),
        address: r.address, contactName: r.name, phone: r.phone, orderId: r.t.orderId,
        checklist: { done: cl.filter((i) => i.done).length, total: cl.length },
        photosMissing: cl.filter((i) => i.valueType === "photo" && i.required && !i.done).map((i) => i.text),
      });
    } else tasks.push({ id: r.t.id, title: r.t.title, dueAt: r.t.dueAt, overdue: !!r.t.dueAt && r.t.dueAt < now });
  }
  const [m] = await db().select({ n: sql<number>`count(*)::int` }).from(schema.notifications)
    .where(and(eq(schema.notifications.userId, s.userId), inArray(schema.notifications.kind, ["mentioned", "assigned"]), isNull(schema.notifications.resolvedAt)));
  return { trips, tasks, mentions: m.n, closeDayFrom: "17:30", canCloseDay: minutesRiga(now) >= CLOSE_DAY_FROM_MIN };
}

/** Следующий шаг выезда. Нельзя перескочить («Я на месте» без «Я выехал»); «Готово» требует обязательные фото чек-листа. */
export async function advanceTrip(tx: Tx, s: Pick<Session, "userId" | "role">, taskId: string, step: TripStep): Promise<TripState | "done"> {
  const t = schema.tasks;
  const [cur] = await tx.select().from(t).where(eq(t.id, taskId)).for("update");
  if (!cur) throw new NotFound(tl("today.staff.vyezdNeNaydenObnovite"));
  const isMine = cur.assigneeId === s.userId || s.role === "owner" || s.role === "manager";
  if (!isMine) throw new UserError(tl("today.staff.etoVyezdDrugogoSotrudnika"), 409);
  const state = tripState(cur.data);
  if (TRIP_BUTTON[state].step !== step) throw new UserError(tl("today.staff.seychasDostupno", { label: TRIP_BUTTON[state].label }), 409);
  const actor = { kind: "user" as const, id: s.userId };
  if (step === "done") { await setTaskStatus(tx, taskId, "done", actor); return "done"; }
  await tx.update(t).set({ data: { ...cur.data, trip: step, [`${step}At`]: new Date().toISOString() }, status: "in_progress", updatedAt: new Date() }).where(eq(t.id, taskId));
  await mutate(tx, { entityType: "task", entityId: taskId, actor, changes: { trip: [state, step] } });
  return step;
}

export const advanceTripTx = (s: Pick<Session, "userId" | "role">, taskId: string, step: TripStep) => withTx((tx) => advanceTrip(tx, s, taskId, step));
