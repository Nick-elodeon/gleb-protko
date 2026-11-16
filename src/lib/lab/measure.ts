/** Measurements of a running test: automatic days from metric_daily (3C), hand-typed days, excluded days, and the code's verdict. */
import { and, asc, eq, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { LabItem, LabMeasurement } from "../db/schema";
import { UserError } from "../crm/errors";
import { mutate, withTx, type Actor, type Tx } from "../mutate";
import { addRigaDays, ymd } from "../time";
import { expData, getItem, lockItem, writeItem } from "./core";
import { dailyRows, labMetric } from "./metrics";
import { computeVerdict, dayDiff, type MeasurementRow, type VerdictResult } from "./verdict";
import { evaluateContentAb, syncContentAb } from "./content-ab";

const M = schema.labMeasurements;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export async function measurementsOf(itemId: string): Promise<LabMeasurement[]> {
  return db().select().from(M).where(eq(M.itemId, itemId)).orderBy(asc(M.day), asc(M.source));
}

const toRows = (rows: LabMeasurement[]): MeasurementRow[] =>
  rows.map((r) => ({ day: r.day, value: Number(r.value), n: r.n, excluded: r.excluded, source: r.source, variant: r.variant }));

export const startedDayOf = (item: Pick<LabItem, "startedAt">) => (item.startedAt ? ymd(item.startedAt) : null);

/** The verdict of a card at `now`. A finished test (term over, or step beyond «Идёт») never says «подождите» but «продлить». */
export async function evaluate(item: LabItem, now = new Date(), rows?: LabMeasurement[]): Promise<VerdictResult | null> {
  if (item.kind !== "experiment") return null;
  const d = expData(item);
  const metric = labMetric(d.metric_key);
  if (!metric) return null;
  const all = rows ?? (await measurementsOf(item.id));
  // content A/B (wave 5, package F): two posts, the verdict is the code's comparison of their statistics
  if (d.content_ab) return evaluateContentAb(item, all, now);
  const over = item.step !== "running" && item.step !== "hypothesis" && item.step !== "plan";
  return computeVerdict({
    metric, baseline: d.baseline ?? null, successRule: d.success_rule ?? null, stopRule: d.stop_rule ?? null,
    durationDays: d.duration_days ?? null, startedDay: startedDayOf(item), today: ymd(now), rows: toRows(all),
    finished: over || (!!item.endsAt && now.getTime() >= item.endsAt.getTime()),
  });
}

/** Store the code's verdict on the card (one audit row, only when it changed). */
export async function refreshVerdict(tx: Tx, id: string, now: Date, actor: Actor): Promise<VerdictResult | null> {
  const cur = await lockItem(tx, id);
  const rows = await tx.select().from(M).where(eq(M.itemId, id));
  const v = await evaluate(cur, now, rows);
  if (v && v.verdict !== cur.verdict) await writeItem(tx, cur, { verdict: v.verdict }, actor, { audit: { verdict: [cur.verdict, v.verdict] } });
  return v;
}

// ------------------------------------------------------------------ typing numbers

export type MeasurementInput = { itemId: string; day: string; value: number; n?: number | null; note?: string; variant?: string };

/** «Внести число»: one day, by hand. A share needs how many observations stand behind it. */
export async function recordMeasurement(tx: Tx, inp: MeasurementInput, actor: Actor, now = new Date()): Promise<LabMeasurement> {
  const item = await lockItem(tx, inp.itemId);
  if (item.kind !== "experiment" || (item.step !== "running" && item.step !== "result")) throw new UserError("Числа вносят, пока тест идёт или сразу после его конца.");
  const metric = labMetric(expData(item).metric_key);
  if (!metric) throw new UserError("У эксперимента нет метрики из каталога: числа не к чему привязать.");
  if (!ISO_DAY.test(inp.day)) throw new UserError("Укажите день.");
  const start = startedDayOf(item);
  if (start && inp.day < start) throw new UserError("Это число раньше старта теста: его нельзя засчитать.");
  if (inp.day > ymd(now)) throw new UserError("Это число из будущего: внесите его, когда день пройдёт.");
  // Same days as the automatic sync: only finished days of the term. Today is not over yet (it would count towards
  // min_days with a partial number), and a day after the term is not part of the test.
  if (inp.day === ymd(now)) throw new UserError("Сегодняшний день ещё не закончился: внесите число завтра.");
  if (item.endsAt && inp.day > ymd(addRigaDays(item.endsAt, -1))) throw new UserError("Этот день уже после срока теста: его нельзя засчитать.");
  if (!Number.isFinite(inp.value) || inp.value < 0) throw new UserError("Число должно быть нулём или больше.");
  if (metric.unit === "ratio" && (inp.value > 1)) throw new UserError("Доля — число от 0 до 1 (например, 0,35 для 35 %).");
  const needsN = metric.agg === "ratio";
  if (needsN && !(inp.n && inp.n > 0)) throw new UserError("Для доли укажите, из скольки наблюдений она посчитана.");
  const variant = inp.variant?.trim() || "all";
  const [row] = await tx.insert(M).values({
    itemId: item.id, variant, metricKey: metric.key, day: inp.day, value: String(inp.value), n: inp.n ?? null, source: "manual",
    note: (inp.note ?? "").slice(0, 300), createdBy: actor.kind === "user" ? actor.id ?? null : null,
  }).onConflictDoUpdate({ target: [M.itemId, M.variant, M.metricKey, M.day, M.source], set: { value: String(inp.value), n: inp.n ?? null, note: (inp.note ?? "").slice(0, 300) } }).returning();
  await mutate(tx, { entityType: "lab_item", entityId: item.id, actor, changes: { [`число ${inp.day}`]: [null, `${inp.value}${inp.n ? ` из ${inp.n}` : ""}`] } });
  return row;
}

/** Days are taken out or back only while the numbers still matter: after the report is accepted the data is frozen. */
function assertNumbersOpen(item: LabItem): void {
  if (item.kind !== "experiment" || (item.step !== "running" && item.step !== "result")) throw new UserError("Данные теста уже приняты в итог: дни больше не исключают и не возвращают.");
}

/** Take a day out of the count (a holiday, a broken counter), with a reason. */
export async function excludeDay(tx: Tx, itemId: string, day: string, reason: string, actor: Actor): Promise<number> {
  const item = await lockItem(tx, itemId);
  assertNumbersOpen(item);
  if (reason.trim().length < 3) throw new UserError("Напишите причину: почему этот день не считаем.");
  const rows = await tx.update(M).set({ excluded: true, excludedReason: reason.trim().slice(0, 300) }).where(and(eq(M.itemId, itemId), eq(M.day, day))).returning({ id: M.id });
  if (!rows.length) throw new UserError("За этот день нет чисел: исключать нечего.");
  await mutate(tx, { entityType: "lab_item", entityId: item.id, actor, changes: { [`день ${day}`]: ["считался", `исключён: ${reason.trim().slice(0, 100)}`] } });
  return rows.length;
}

export async function restoreDay(tx: Tx, itemId: string, day: string, actor: Actor): Promise<number> {
  assertNumbersOpen(await lockItem(tx, itemId));
  const rows = await tx.update(M).set({ excluded: false, excludedReason: null }).where(and(eq(M.itemId, itemId), eq(M.day, day))).returning({ id: M.id });
  if (rows.length) await mutate(tx, { entityType: "lab_item", entityId: itemId, actor, changes: { [`день ${day}`]: ["исключён", "считается"] } });
  return rows.length;
}

// ------------------------------------------------------------------ automatic days

/** Pull the finished days of the test from metric_daily (process 29). Returns the days that have no number at all. */
export async function syncAuto(itemId: string, now = new Date(), actor: Actor = { kind: "automation", id: "lab.measure" }): Promise<{ written: number; missing: string[] }> {
  const item = await getItem(itemId);
  if (item.kind !== "experiment" || (item.step !== "running" && item.step !== "result") || !item.startedAt) return { written: 0, missing: [] };
  if (expData(item).content_ab) { const r = await syncContentAb(itemId, now, actor); return { written: r.written, missing: r.missing.map((v) => `пост ${v}`) }; }
  const metric = labMetric(expData(item).metric_key);
  if (!metric) return { written: 0, missing: [] };
  const from = ymd(item.startedAt);
  const yesterday = ymd(addRigaDays(now, -1));
  const termLast = item.endsAt ? ymd(addRigaDays(item.endsAt, -1)) : yesterday;
  const last = termLast < yesterday ? termLast : yesterday;
  if (last < from) return { written: 0, missing: [] };
  const series = await dailyRows(metric.key, from, last, now);
  const have = await db().select({ day: M.day }).from(M).where(and(eq(M.itemId, itemId), eq(M.metricKey, metric.key)));
  const got = new Set([...series.map((r) => r.day), ...have.map((h) => h.day)]);
  const missing: string[] = [];
  for (let i = 0; i <= dayDiff(from, last); i++) {
    const d = ymd(addRigaDays(new Date(`${from}T12:00:00Z`), i));
    if (!got.has(d)) missing.push(d);
  }
  if (!series.length) return { written: 0, missing };
  await withTx(async (tx) => {
    await tx.insert(M).values(series.map((r) => ({ itemId, variant: "all", metricKey: metric.key, day: r.day, value: String(r.value), n: r.n ?? null, source: "auto" as const })))
      .onConflictDoUpdate({ target: [M.itemId, M.variant, M.metricKey, M.day, M.source], set: { value: sql`excluded.value`, n: sql`excluded.n` } });
    await refreshVerdict(tx, itemId, now, actor);
  });
  return { written: series.length, missing };
}

