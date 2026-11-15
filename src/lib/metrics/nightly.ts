/**
 * Ночной расчёт `metric_daily` и бэкфилл 90 дней. Идемпотентно: строка пишется `on conflict do update`, повторный запуск
 * даёт те же числа и ни одной новой строки. Окно пересчёта — последние `RECOMPUTE_DAYS` дней (платёж задним числом); старше —
 * только недостающие дни. «Моментальные» метрики (долг, загрузка завтра) пишутся только за сегодня: прошлое не восстановить.
 */
import { sql } from "drizzle-orm";
import { db, schema } from "../db";
import { ymd, addRigaDays } from "../time";
import { METRICS, mustMetric } from "./registry";
import { resolveDay, type Memo } from "./resolve";
import { addDays, daysBetween } from "./period";

export const BACKFILL_DAYS = 90;
export const RECOMPUTE_DAYS = 7;

export async function storeDay(key: string, day: string, v: { value: number; n: number }, now = new Date()): Promise<void> {
  const def = mustMetric(key);
  await db().insert(schema.metricDaily).values({ business: def.business, metricKey: key, day, value: String(Math.round(v.value * 10_000) / 10_000), n: v.n, computedAt: now })
    .onConflictDoUpdate({ target: [schema.metricDaily.business, schema.metricDaily.metricKey, schema.metricDaily.day], set: { value: sql`excluded.value`, n: sql`excluded.n`, computedAt: sql`excluded.computed_at` } });
}

export type NightlyResult = { written: number; keys: number; from: string; to: string };

export async function runMetricsNightly(now = new Date(), opts: { backfillDays?: number; recomputeDays?: number; keys?: string[] } = {}): Promise<NightlyResult> {
  const today = ymd(now);
  const from = addDays(today, -((opts.backfillDays ?? BACKFILL_DAYS) - 1));
  const recomputeFrom = addDays(today, -((opts.recomputeDays ?? RECOMPUTE_DAYS) - 1));
  const memo: Memo = new Map();
  let written = 0;
  const defs = METRICS.filter((m) => !opts.keys || opts.keys.includes(m.key));
  for (const def of defs) {
    const have = new Set<string>();
    const rows = await db().select({ day: schema.metricDaily.day }).from(schema.metricDaily)
      .where(sql`${schema.metricDaily.metricKey} = ${def.key} and ${schema.metricDaily.business} = ${def.business} and ${schema.metricDaily.day} >= ${from}`);
    for (const r of rows) have.add(r.day);
    const todo = def.agg === "snapshot" ? [today] : daysBetween(from, today).filter((d) => d >= recomputeFrom || !have.has(d));
    for (let i = 0; i < todo.length; i += 8) {
      await Promise.all(todo.slice(i, i + 8).map(async (day) => { await storeDay(def.key, day, await resolveDay(def.key, day, memo), now); written++; }));
    }
  }
  return { written, keys: defs.length, from, to: today };
}

/** Для тестов и мастера «пересчитать»: удалить кэш метрики (после этого её читают живьём). */
export async function dropMetricCache(key: string) {
  await db().delete(schema.metricDaily).where(sql`${schema.metricDaily.metricKey} = ${key}`);
}
export { addRigaDays };
