/**
 * Baseline для лаборатории (SPEC §4.7: «baseline из metric_daily, только чтение»). Считается той же `metricPeriod()`, что цифры
 * «Сегодня» и цели: окно — `weeks` полных недель до `asOf` (сегодняшний день не входит: он ещё идёт).
 */
import { mustMetric, formatMetric } from "./registry";
import { addDays, metricPeriod, todayOf, type PeriodOpts } from "./period";

export type Baseline = {
  key: string;
  from: string;
  to: string;
  /** Значение за всё окно по правилу метрики (сумма / взвешенная доля / последнее состояние). */
  value: number | null;
  /** В среднем за день и за 7 дней (для потоков); для долей и состояний — то же, что value. */
  perDay: number | null;
  perWeek: number | null;
  n: number;
  daysWithData: number;
  /** Хватает ли данных для сравнения: дней не меньше половины окна. */
  enough: boolean;
  text: string;
};

export async function labBaseline(key: string, opts: { asOf?: Date; weeks?: number; now?: Date; memo?: PeriodOpts["memo"] } = {}): Promise<Baseline> {
  const def = mustMetric(key);
  const now = opts.now ?? opts.asOf ?? new Date();
  const weeks = opts.weeks ?? 4;
  const to = addDays(todayOf(opts.asOf ?? now), -1);
  const from = addDays(to, -(weeks * 7 - 1));
  const p = await metricPeriod(key, { from, to }, { now, memo: opts.memo });
  const flow = def.agg === "sum";
  const perDay = p.value === null ? null : flow ? Math.round((p.value / Math.max(p.daysWithData, 1)) * 10_000) / 10_000 : p.value;
  const perWeek = perDay === null ? null : flow ? Math.round(perDay * 7 * 10_000) / 10_000 : perDay;
  return {
    key, from, to, value: p.value, perDay, perWeek, n: p.n, daysWithData: p.daysWithData, enough: p.daysWithData >= Math.ceil((weeks * 7) / 2),
    text: perWeek === null ? "нет данных" : flow ? `${formatMetric(def, perWeek)} в неделю` : formatMetric(def, perWeek),
  };
}
