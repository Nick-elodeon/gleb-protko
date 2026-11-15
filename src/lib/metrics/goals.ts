/**
 * Цели и светофоры (SPEC §3.1, §4.8). Шесть плиток «Сегодня» по умолчанию; цель не задана — серый светофор, цель задаётся по клику.
 * Числа берутся из `metricPeriod()` — той же функции, что у baseline лаборатории.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business, Goal } from "../db/schema";
import { ymd } from "../time";
import { formatMetric, mustMetric, type MetricDef } from "./registry";
import { addDays, daysBetween, metricPeriod, todayOf } from "./period";
import type { Memo } from "./resolve";

export type GoalPeriod = "week" | "month";
export type SlotKind = GoalPeriod | "now";
export type GoalSlot = { business: Business; key: string; kind: SlotKind; title: string };

/** Шесть светофоров «Сегодня» (по умолчанию). */
export const GOAL_SLOTS: GoalSlot[] = [
  { business: "polar", key: "polar.revenue", kind: "week", title: "Выручка за неделю" },
  { business: "polar", key: "polar.load_tomorrow", kind: "now", title: "Загрузка завтра" },
  { business: "polar", key: "polar.first_visits", kind: "week", title: "Первые визиты за неделю" },
  { business: "homestory", key: "hs.paid_orders", kind: "week", title: "Оплаченные заказы за неделю" },
  { business: "homestory", key: "hs.quotes_unanswered", kind: "now", title: "КП без ответа" },
  { business: "homestory", key: "money.debt", kind: "now", title: "Долг клиентов" },
];

export type Light = "green" | "yellow" | "red" | "gray";

/** Календарная неделя (понедельник–воскресенье) и месяц, в которых лежит `today`. */
export function periodBounds(kind: GoalPeriod, today: string): { start: string; end: string } {
  if (kind === "month") {
    const [y, m] = today.split("-").map(Number);
    const end = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    return { start: `${today.slice(0, 7)}-01`, end };
  }
  const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7; // понедельник = 0
  const start = addDays(today, -dow);
  return { start, end: addDays(start, 6) };
}

/**
 * Цвет светофора. Поток (визиты, деньги): сравниваем с равномерным темпом к цели — «на пути» зелёный (≥90 % темпа или цель
 * уже достигнута), жёлтый от 60 %, ниже красный. «Лучше меньше» и «на сейчас»: у цели зелёный, до +25 % (или до −30 % для «больше
 * лучше») жёлтый, дальше красный. Нет цели или нет данных — серый.
 */
export function trafficLight(def: Pick<MetricDef, "agg" | "direction">, value: number | null, target: number | null, pace: { elapsed: number; total: number } | null): Light {
  if (target === null || value === null) return "gray";
  if (def.direction === "down") {
    if (value <= target) return "green";
    return value <= target * 1.25 ? "yellow" : "red";
  }
  if (target <= 0) return "green";
  if (def.agg === "snapshot" || !pace) {
    if (value >= target) return "green";
    return value >= target * 0.7 ? "yellow" : "red";
  }
  if (value >= target) return "green";
  const expected = target * Math.max(pace.elapsed, 1) / Math.max(pace.total, 1);
  if (value >= expected * 0.9) return "green";
  return value >= expected * 0.6 ? "yellow" : "red";
}

/** Цель слота: за текущий период; нет — последняя заданная раньше («перенесена»). */
export async function goalFor(business: string, key: string, period: GoalPeriod, periodStart: string): Promise<{ goal: Goal; carried: boolean } | null> {
  const g = schema.goals;
  const [exact] = await db().select().from(g).where(and(eq(g.business, business), eq(g.metricKey, key), eq(g.period, period), eq(g.periodStart, periodStart)));
  if (exact) return { goal: exact, carried: false };
  const [prev] = await db().select().from(g).where(and(eq(g.business, business), eq(g.metricKey, key), eq(g.period, period), sql`${g.periodStart} < ${periodStart}`)).orderBy(desc(g.periodStart)).limit(1);
  return prev ? { goal: prev, carried: true } : null;
}

export type GoalLight = {
  slot: GoalSlot;
  def: MetricDef;
  label: string;
  /** Период, за который считано значение. */
  from: string;
  to: string;
  value: number | null;
  valueText: string;
  target: number | null;
  targetText: string | null;
  carried: boolean;
  light: Light;
  /** «неделя 9–15 нояб.» / «сейчас». */
  periodText: string;
  elapsed: number;
  total: number;
};

const SHORT = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short", timeZone: "UTC" });
const periodText = (kind: SlotKind, start: string, end: string) =>
  kind === "now" ? "сейчас" : `${kind === "week" ? "неделя" : "месяц"} ${SHORT.format(new Date(`${start}T00:00:00Z`))} — ${SHORT.format(new Date(`${end}T00:00:00Z`))}`;

export async function slotLight(slot: GoalSlot, now = new Date(), memo?: Memo): Promise<GoalLight> {
  const def = mustMetric(slot.key);
  const today = todayOf(now);
  const b = slot.kind === "now" ? { start: today, end: today } : periodBounds(slot.kind, today);
  const [pv, g] = await Promise.all([
    metricPeriod(slot.key, { from: b.start, to: b.end }, { now, memo }),
    goalFor(slot.business, slot.key, slot.kind === "month" ? "month" : "week", slot.kind === "now" ? periodBounds("week", today).start : b.start),
  ]);
  const target = g ? Number(g.goal.target) : null;
  const total = daysBetween(b.start, b.end).length;
  const elapsed = Math.min(total, daysBetween(b.start, today > b.end ? b.end : today).length);
  return {
    slot, def, label: slot.title, from: b.start, to: b.end, value: pv.value, valueText: formatMetric(def, pv.value),
    target, targetText: target === null ? null : formatMetric(def, target), carried: g?.carried ?? false,
    light: trafficLight(def, pv.value, target, slot.kind === "now" ? null : { elapsed, total }),
    periodText: periodText(slot.kind, b.start, b.end), elapsed, total,
  };
}

/** Светофоры «Сегодня» для бизнесов, которые видит человек. */
export async function goalLights(biz: Business[], now = new Date(), opts: { money?: boolean } = {}): Promise<GoalLight[]> {
  const memo: Memo = new Map();
  const slots = GOAL_SLOTS.filter((s) => biz.includes(s.business) && (opts.money !== false || mustMetric(s.key).unit !== "eur"));
  return Promise.all(slots.map((s) => slotLight(s, now, memo)));
}

/** Задать цель на текущий период (неделя — с понедельника). Повторный вызов обновляет цель. */
export async function setGoal(input: { business: string; key: string; period: GoalPeriod; target: number; actorId?: string | null; now?: Date }): Promise<Goal> {
  const def = mustMetric(input.key);
  if (!Number.isFinite(input.target) || input.target < 0) throw new RangeError("Цель — число не меньше нуля.");
  if (def.business !== "all" && def.business !== input.business) throw new RangeError("Эта метрика относится к другому бизнесу.");
  const start = periodBounds(input.period, todayOf(input.now ?? new Date())).start;
  const [row] = await db().insert(schema.goals).values({ business: input.business, metricKey: input.key, period: input.period, periodStart: start, target: String(input.target), createdBy: input.actorId ?? null })
    .onConflictDoUpdate({ target: [schema.goals.business, schema.goals.metricKey, schema.goals.period, schema.goals.periodStart], set: { target: String(input.target), createdBy: input.actorId ?? null } }).returning();
  return row;
}

export async function clearGoal(business: string, key: string, period: GoalPeriod): Promise<number> {
  const r = await db().delete(schema.goals).where(and(eq(schema.goals.business, business), eq(schema.goals.metricKey, key), eq(schema.goals.period, period))).returning({ id: schema.goals.id });
  return r.length;
}

export async function listGoals(): Promise<Goal[]> {
  return db().select().from(schema.goals).orderBy(desc(schema.goals.periodStart), schema.goals.metricKey);
}

export { ymd };
