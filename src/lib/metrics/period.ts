/**
 * ОДНА функция чисел: `metricPeriod()` / `metricSeries()`.
 * Её вызывают «Сегодня» (светофоры целей), цели и baseline лаборатории (SPEC §4.8, критерий 3C): три потребителя не могут
 * разойтись, потому что считают не «похоже», а одним кодом.
 *
 * Откуда берутся дни:
 *  • последние `LIVE_DAYS` дней (включая сегодня) считаются заново из источников — поэтому правка платежа задним числом
 *    за эту неделю сразу видна и на «Сегодня», и в цели, и в baseline;
 *  • более старые дни читаются из `metric_daily` (ночной расчёт); если строки нет — считаются на лету, но не записываются
 *    (чтение ничего не пишет);
 *  • «моментальные» метрики (долг, загрузка) за прошлое восстановить нельзя: берутся из `metric_daily`, сегодняшнее — живьём.
 */
import { and, eq, gte, lte } from "drizzle-orm";
import { db, schema } from "../db";
import { ymd, addRigaDays } from "../time";
import { mustMetric, type MetricDef } from "./registry";
import { resolveDay as resolveDayRaw, type DayValue, type Memo } from "./resolve";

/** День одной метрики считается один раз на общий `memo`: окно «28 дней» и окно «обычно» перекрываются, а «Аналитика» считает десятки метрик подряд. */
const resolveDay = (key: string, day: string, memo: Memo): Promise<DayValue> => {
  const k = `day:${key}:${day}`;
  const hit = memo.get(k);
  if (hit) return hit as Promise<DayValue>;
  const p = resolveDayRaw(key, day, memo);
  memo.set(k, p);
  return p;
};

export const LIVE_DAYS = 8;

export type DayRow = { day: string; value: number; n: number; source: "live" | "cache" };
export type PeriodValue = {
  key: string;
  business: MetricDef["business"];
  from: string;
  to: string;
  /** null — данных нет ни за один день периода. */
  value: number | null;
  /** Сумма весов дней (знаменатель долей / число наблюдений). */
  n: number;
  /** Дней в запрошенном периоде, не позже сегодня. */
  days: number;
  daysWithData: number;
  series: DayRow[];
};

const MS = 86_400_000;
const parse = (day: string) => new Date(`${day}T00:00:00Z`).getTime();
const fmtDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Все календарные дни от `from` до `to` включительно (строки `YYYY-MM-DD`). */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = parse(from); t <= parse(to); t += MS) out.push(fmtDay(t));
  return out;
}
export const addDays = (day: string, n: number) => fmtDay(parse(day) + n * MS);
export const todayOf = (now: Date) => ymd(now);
const round4 = (v: number) => Math.round(v * 10_000) / 10_000;

export type PeriodOpts = { now?: Date; memo?: Memo };

/** Значения дней периода (без будущего). */
export async function metricSeries(key: string, from: string, to: string, opts: PeriodOpts = {}): Promise<DayRow[]> {
  const def = mustMetric(key);
  const now = opts.now ?? new Date();
  const today = todayOf(now);
  const liveFrom = ymd(addRigaDays(now, -(LIVE_DAYS - 1)));
  const last = to > today ? today : to;
  if (from > last) return [];
  const days = daysBetween(from, last);
  const memo = opts.memo ?? new Map();

  const cached = new Map<string, DayValue>();
  const needCache = days.filter((d) => def.agg === "snapshot" ? d !== today : d < liveFrom);
  if (needCache.length) {
    const rows = await db().select().from(schema.metricDaily).where(and(
      eq(schema.metricDaily.metricKey, key), eq(schema.metricDaily.business, def.business),
      gte(schema.metricDaily.day, needCache[0]), lte(schema.metricDaily.day, needCache[needCache.length - 1])));
    for (const r of rows) cached.set(r.day, { value: Number(r.value), n: r.n });
  }

  const out = await Promise.all(days.map(async (day): Promise<DayRow | null> => {
    if (def.agg === "snapshot") {
      if (day === today) { const v = await resolveDay(key, day, memo); return { day, value: round4(v.value), n: v.n, source: "live" }; }
      const c = cached.get(day);
      return c ? { day, value: c.value, n: c.n, source: "cache" } : null;
    }
    if (day >= liveFrom) { const v = await resolveDay(key, day, memo); return { day, value: round4(v.value), n: v.n, source: "live" }; }
    const c = cached.get(day);
    if (c) return { day, value: c.value, n: c.n, source: "cache" };
    const v = await resolveDay(key, day, memo);
    return { day, value: round4(v.value), n: v.n, source: "live" };
  }));
  return out.filter((r): r is DayRow => r !== null);
}

/** Сложить дни в значение периода по правилу `agg` метрики. Чистая функция. */
export function aggregate(def: Pick<MetricDef, "agg">, series: { value: number; n: number }[]): { value: number | null; n: number } {
  if (!series.length) return { value: null, n: 0 };
  const n = series.reduce((s, r) => s + r.n, 0);
  if (def.agg === "snapshot") { const l = series[series.length - 1]; return { value: l.value, n: l.n }; }
  if (def.agg === "sum") return { value: round4(series.reduce((s, r) => s + r.value, 0)), n };
  const w = series.reduce((s, r) => s + r.value * r.n, 0);
  return { value: n ? round4(w / n) : null, n };
}

/** Значение метрики за период `[from, to]` (включительно, дни по Риге). */
export async function metricPeriod(key: string, range: { from: string; to: string }, opts: PeriodOpts = {}): Promise<PeriodValue> {
  const def = mustMetric(key);
  const series = await metricSeries(key, range.from, range.to, opts);
  const a = aggregate(def, series);
  const today = todayOf(opts.now ?? new Date());
  const last = range.to > today ? today : range.to;
  return { key, business: def.business, from: range.from, to: range.to, value: a.value, n: a.n, days: range.from > last ? 0 : daysBetween(range.from, last).length, daysWithData: series.length, series };
}
