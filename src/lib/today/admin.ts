/**
 * День администратора Polar (SPEC §3.1, §3.11): полоса состояния ресурсов, «Нужно решить сейчас», лента записей с «Пришёл» в 1 тап,
 * блок «Смена». Только чтение: действия идут через `arrive()` и `closeDay()`.
 */
import { and, eq, gte, isNull, lt, sql } from "drizzle-orm";
import { db, schema } from "../db";
import { bookingEnd, bookingsForDay, type DayBooking, type PolarConfig } from "../crm/bookings";
import { loadChecklist } from "../crm/tasks";
import { dayBounds } from "../overview";
import { ymd } from "../time";
import { t as tl } from "@/i18n";

export type ResourceState = { key: string; name: string; capacity: number; busy: number; nextInMin: number | null };
export type DecisionNow = { kind: "unmarked" | "pass_ending" | "unpaid"; bookingId: string; title: string; text: string };
export type ShiftState = {
  open: { id: string; done: boolean } | null;
  close: { id: string; done: boolean; checklist: { done: number; total: number } } | null;
};
export type AdminDay = {
  day: string;
  now: Date;
  resources: ResourceState[];
  nextSessionInMin: number | null;
  rows: DayBooking[];
  needNow: DecisionNow[];
  shift: ShiftState;
  outboxOpen: number;
  cfg: PolarConfig;
};

/** Статусы, которые занимают место на ресурсе. */
const BUSY = new Set(["booked", "attended"]);

export function resourceStates(rows: DayBooking[], cfg: Pick<PolarConfig, "resources">, now: Date): { resources: ResourceState[]; nextSessionInMin: number | null } {
  let nextAny: number | null = null;
  const resources = cfg.resources.map((r) => {
    const mine = rows.filter((b) => b.resourceKey === r.key && BUSY.has(b.status));
    const busy = mine.filter((b) => b.startsAt <= now && b.endsAt > now).reduce((s, b) => s + b.guests, 0);
    const nxt = mine.filter((b) => b.startsAt > now).sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())[0];
    const nextInMin = nxt ? Math.max(0, Math.round((nxt.startsAt.getTime() - now.getTime()) / 60_000)) : null;
    if (nextInMin !== null && (nextAny === null || nextInMin < nextAny)) nextAny = nextInMin;
    return { key: r.key, name: r.name, capacity: r.capacity, busy, nextInMin };
  });
  return { resources, nextSessionInMin: nextAny };
}

/** «Нужно решить сейчас»: визит прошёл, а отметки нет; сеанс по абонементу, который почти закончился; визит без оплаты. */
export function needNow(rows: DayBooking[], now: Date): DecisionNow[] {
  const out: DecisionNow[] = [];
  for (const b of rows) {
    const who = b.name ?? tl("today.common.gost");
    if (b.status === "booked" && b.endsAt <= now) out.push({ kind: "unmarked", bookingId: b.id, title: who, text: tl("today.admin.vizitProshelAOtmetki", { who }) });
    else if (b.status === "booked" && b.startsAt <= now && b.passId === null && b.paidCents <= 0 && b.expectCents > 0 && b.payMode !== "pass") out.push({ kind: "unpaid", bookingId: b.id, title: who, text: tl("today.admin.vizitIdetOplatyNet", { who }) });
    if (b.status === "booked" && b.passId && b.passLeft !== null && b.passLeft <= 1) out.push({ kind: "pass_ending", bookingId: b.id, title: who, text: tl("today.admin.naAbonemente", { who, passLeft: b.passLeft === 0 ? tl("today.admin.etoPosledniySeans") : tl("today.admin.ostalsyaOdinSeans") }) });
  }
  return out;
}

async function shiftState(day: string): Promise<ShiftState> {
  const t = schema.tasks;
  const { from, to } = dayBounds(new Date(`${day}T12:00:00Z`));
  const rows = await db().select().from(t).where(and(sql`${t.templateKey} in ('polar.shift_open','polar.shift_close')`, gte(t.createdAt, from), lt(t.createdAt, to), isNull(t.archivedAt)));
  const find = (k: string) => rows.filter((r) => r.templateKey === k).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()).at(-1);
  const o = find("polar.shift_open"), c = find("polar.shift_close");
  const cl = c ? await loadChecklist(db(), c.id) : [];
  return {
    open: o ? { id: o.id, done: o.done } : null,
    close: c ? { id: c.id, done: c.done, checklist: { done: cl.filter((i) => i.done).length, total: cl.length } } : null,
  };
}

export async function adminDay(now = new Date(), day = ymd(now)): Promise<AdminDay> {
  const [{ rows, cfg }, shift, [ob]] = await Promise.all([
    bookingsForDay(day), shiftState(day),
    db().select({ n: sql<number>`count(*)::int` }).from(schema.tasks).where(and(eq(schema.tasks.kind, "outbox"), eq(schema.tasks.done, false), eq(schema.tasks.business, "polar"), isNull(schema.tasks.archivedAt))),
  ]);
  return { day, now, ...resourceStates(rows, cfg, now), rows, needNow: needNow(rows, now), shift, outboxOpen: ob.n, cfg };
}

export { bookingEnd };
