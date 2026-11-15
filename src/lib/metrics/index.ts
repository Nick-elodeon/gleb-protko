/**
 * Метрики и цели (пакет 3C). Импорт: `@/lib/metrics/index` (путь `@/lib/metrics` занят старым файлом metrics.ts с periodMetrics).
 * Контракт для 3B (лаборатория) и «Сегодня»:
 *   metricPeriod(key, {from,to})   — значение метрики за период (ОДНА функция для «Сегодня», целей и baseline)
 *   metricSeries(key, from, to)    — дни периода (для `lab_measurements` и графиков)
 *   labBaseline(key)               — baseline эксперимента: 4 недели до сегодня
 *   goalLights(biz, now)           — шесть светофоров «Сегодня»; setGoal(...) — цель по клику
 *   runMetricsNightly(now)         — ночной расчёт + бэкфилл 90 дней (идемпотентно)
 *   setBinding / bindingsOf        — привязка поста, рассылки, сделки к `lab_item_id`, варианту и UTM
 */
export { METRICS, METRIC_KEYS, metricDef, mustMetric, formatMetric, type MetricDef, type MetricUnit, type MetricAgg } from "./registry";
export { metricPeriod, metricSeries, aggregate, daysBetween, addDays, todayOf, LIVE_DAYS, type PeriodValue, type DayRow } from "./period";
export { labBaseline, type Baseline } from "./baseline";
export { GOAL_SLOTS, goalLights, slotLight, setGoal, clearGoal, listGoals, goalFor, trafficLight, periodBounds, type GoalLight, type GoalSlot, type Light } from "./goals";
export { runMetricsNightly, storeDay, BACKFILL_DAYS, RECOMPUTE_DAYS } from "./nightly";
export { setBinding, getBinding, clearBinding, bindingsOf, withUtm, cleanUtm, type BindingEntity } from "./bindings";
export { levelSuggestions, requestLevelSuggestions, approvalStats, SUGGEST_DEFAULTS } from "./suggestions";
