/**
 * The lab's window into the metric catalog (3C). Read-only: the lab never writes metrics.
 * Baseline and daily values come from 3C's one function family (`labBaseline`, `metricSeries`), the same that «Сегодня»
 * and goals use, so the numbers in an experiment equal the numbers on the panel.
 */
import { labBaseline, metricSeries } from "../metrics/index";
import { metricDef, METRICS, type MetricDef } from "../metrics/registry";
import type { Business } from "../db/schema";
import type { MeasurementRow, VerdictMetric } from "./verdict";

const toVerdictMetric = (d: MetricDef): VerdictMetric => ({ key: d.key, label: d.label, unit: d.unit, direction: d.direction, agg: d.agg, min_n: d.min_n, min_days: d.min_days });

export function labMetric(key: string | null | undefined): VerdictMetric | null {
  const d = key ? metricDef(key) : undefined;
  return d ? toVerdictMetric(d) : null;
}

/** Metrics offered for a business: its own and the shared ones. */
export function metricOptions(business: Business | null): (VerdictMetric & { business: string })[] {
  return METRICS.filter((m) => !business || m.business === "all" || m.business === business).map((m) => ({ ...toVerdictMetric(m), business: m.business }));
}

/** Days `from..to` of a metric as measurement rows (source auto). Days without data are absent. */
export async function dailyRows(metricKey: string, from: string, to: string, now = new Date()): Promise<MeasurementRow[]> {
  if (!metricDef(metricKey)) return [];
  const rows = await metricSeries(metricKey, from, to, { now });
  return rows.map((r) => ({ day: r.day, value: r.value, n: r.n, source: "auto" as const }));
}

/** «Было»: 4 full weeks before today (3C `labBaseline`). Null when there is not enough history. */
export async function baselineNow(metricKey: string, now = new Date()): Promise<{ value: number; days: number; text: string; enough: boolean } | null> {
  if (!metricDef(metricKey)) return null;
  const b = await labBaseline(metricKey, { now });
  if (b.perWeek === null) return null;
  return { value: b.perWeek, days: b.daysWithData, text: b.text, enough: b.enough };
}
