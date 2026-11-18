/**
 * Pacing of the month's marketing budget (M1-8): where the spend should be by now (the plan to date, with day weights) and where the
 * month ends at this pace. Pure. Days are counted up to YESTERDAY (today is incomplete), like every marketing period.
 */
export type PacingStatus = "no_plan" | "no_data" | "on_track" | "ahead" | "behind" | "over_budget";
export type Pacing = {
  status: PacingStatus;
  budgetCents: number | null;
  spentCents: number;
  planToDateCents: number | null;
  /** spent − plan to date (positive: ahead of the plan). */
  deltaCents: number | null;
  forecastCents: number | null;
  /** The forecast rests on fewer than 5 days. */
  preliminary: boolean;
  elapsedDays: number;
  daysInMonth: number;
  /** Share of the plan that should be spent by now, 0..1. */
  planShare: number;
  text: string;
};

export const PACE_TOLERANCE = 0.15;
const TOL_PCT = Math.round(PACE_TOLERANCE * 100);
/** Past this pace the month is called an overrun (the forecast is 30 % over the budget), or when the budget is already spent. */
export const OVERRUN_PCT = 30;
export const PRELIMINARY_DAYS = 5;
const eur = (c: number) => `${Math.round(c / 100).toLocaleString("ru-RU").replace(/\s/g, " ")} €`;

/** Weights per weekday, Monday first (index 0). Flat by default. */
export type DayWeights = number[];
export const FLAT: DayWeights = [1, 1, 1, 1, 1, 1, 1];

const dow = (ymd: string) => (new Date(`${ymd}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday = 0

export function monthDays(month: string): string[] {
  const [y, m] = month.split("-").map(Number);
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: n }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`);
}

export function pacing(i: { month: string; today: string; budgetCents: number | null; spentCents: number; weights?: DayWeights }): Pacing {
  const days = monthDays(i.month);
  const w = (i.weights && i.weights.length === 7 && i.weights.every((x) => x >= 0) && i.weights.some((x) => x > 0)) ? i.weights : FLAT;
  const last = i.month < i.today.slice(0, 7) ? days[days.length - 1] : i.month > i.today.slice(0, 7) ? null : new Date(Date.parse(`${i.today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const counted = last ? days.filter((d) => d <= last && d >= days[0]) : [];
  const total = days.reduce((a, d) => a + w[dow(d)], 0);
  const sofar = counted.reduce((a, d) => a + w[dow(d)], 0);
  const planShare = total > 0 ? sofar / total : 0;
  const base = { spentCents: i.spentCents, elapsedDays: counted.length, daysInMonth: days.length, planShare, preliminary: counted.length < PRELIMINARY_DAYS };
  if (i.budgetCents == null) return { ...base, status: "no_plan", budgetCents: null, planToDateCents: null, deltaCents: null, forecastCents: null, text: "Бюджет месяца не задан: темп считать не с чем. Задайте его в целях." };
  const planToDate = Math.round(i.budgetCents * planShare);
  if (!counted.length) return { ...base, status: "no_data", budgetCents: i.budgetCents, planToDateCents: 0, deltaCents: i.spentCents, forecastCents: null, text: "Месяц только начался: темп появится завтра." };
  const forecast = sofar > 0 ? Math.round((i.spentCents / sofar) * total) : null;
  const delta = i.spentCents - planToDate;
  let status: PacingStatus = "on_track";
  if (i.spentCents > i.budgetCents || (forecast != null && planShare < 1 && forecast * 100 > i.budgetCents * (100 + OVERRUN_PCT))) status = "over_budget";
  else if (planToDate > 0 && i.spentCents * 100 > planToDate * (100 + TOL_PCT)) status = "ahead";
  else if (planToDate > 0 && i.spentCents * 100 < planToDate * (100 - TOL_PCT)) status = "behind";
  const pre = base.preliminary ? " Прогноз предварительный: прошло мало дней." : "";
  const text = {
    on_track: `Темп по плану: потрачено ${eur(i.spentCents)} из ${eur(planToDate)} к этому дню.`,
    ahead: `Тратим быстрее плана: ${eur(i.spentCents)} при плане ${eur(planToDate)} к этому дню.`,
    behind: `Тратим медленнее плана: ${eur(i.spentCents)} при плане ${eur(planToDate)} к этому дню. Бюджет может остаться неиспользованным.`,
    over_budget: `При таком темпе месяц закончится на ${eur(forecast ?? 0)} при бюджете ${eur(i.budgetCents)}.`,
    no_plan: "", no_data: "",
  }[status] + pre;
  return { ...base, status, budgetCents: i.budgetCents, planToDateCents: planToDate, deltaCents: delta, forecastCents: forecast, text };
}
