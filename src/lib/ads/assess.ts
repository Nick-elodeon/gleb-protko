/**
 * «Данных достаточно?» and the traffic light of an ad object (MARKETING-PLAN 1.4, B.1 item 4; 02-meta-ads §7.2-7.3). Pure.
 * Principle: too little data = NO verdict. Below the minimum the object is «Наблюдаем» with the real numbers and what it waits for;
 * in the learning phase only the fact is shown. A verdict needs a goal (the cost of a lead from «Цели»); without it the light is grey.
 * The result counts are the platform's (Meta results) until the CRM touches exist (M6): the sentence says so.
 */
export type Light = "green" | "yellow" | "red" | "grey";
export type Assessment = { light: Light; enough: boolean; learning: boolean; inactive: boolean; text: string; waitingFor: string | null };

export type AssessInput = {
  spendCents: number; impressions: number; clicks: number; leads: number;
  /** Days with delivery in the period. */
  days: number;
  targetCplCents: number | null;
  /** Meta `effective_status` / `status` when the structure is known. */
  status?: string | null; learningState?: string | null;
  /** Average daily frequency, when known. */
  frequency?: number | null;
};

export const MIN_IMPRESSIONS = 1000;
export const MIN_DAYS = 7;
export const DEFAULT_MIN_SPEND_CENTS = 3000;

const eur = (cents: number, d = 0) => `${(cents / 100).toLocaleString("ru-RU", { minimumFractionDigits: d, maximumFractionDigits: d })} €`;
const INACTIVE = new Set(["PAUSED", "CAMPAIGN_PAUSED", "ADSET_PAUSED", "ARCHIVED", "DELETED"]);
export const isInactive = (status: string | null | undefined) => !!status && INACTIVE.has(status.toUpperCase());

/** Spend needed for a verdict: 3 × the cost of a lead goal, else 30 €. */
export const minSpendCents = (target: number | null) => (target && target > 0 ? target * 3 : DEFAULT_MIN_SPEND_CENTS);

export function assess(i: AssessInput): Assessment {
  const min = minSpendCents(i.targetCplCents);
  const base = { learning: false, inactive: false };
  if (isInactive(i.status)) return { ...base, inactive: true, light: "grey", enough: false, text: "Выключено", waitingFor: null };
  if (i.learningState === "learning") return { ...base, learning: true, light: "grey", enough: false, text: "Реклама учится: оценка после выхода из обучения (до 7 дней).", waitingFor: "выход из обучения" };
  const enough = i.impressions >= MIN_IMPRESSIONS && (i.spendCents >= min || i.days >= MIN_DAYS);
  if (!enough) {
    return { ...base, light: "grey", enough: false, waitingFor: `${eur(min)} или ${MIN_DAYS} дней`,
      text: `Наблюдаем: данных мало (потрачено ${eur(i.spendCents)}, заявок ${i.leads}, кликов ${i.clicks.toLocaleString("ru-RU")}; вывод после ${eur(min)} или ${MIN_DAYS} дней).` };
  }
  const t = i.targetCplCents;
  if (!t || t <= 0) return { ...base, light: "grey", enough: true, waitingFor: "цель цены заявки", text: `Данных достаточно, но цель цены заявки не задана: укажите её в «Целях», и появится вывод (потрачено ${eur(i.spendCents)}, заявок ${i.leads}).` };
  const note = " (по данным Meta)";
  if (i.leads === 0) {
    const k = i.spendCents / t;
    const kk = k.toLocaleString("ru-RU", { maximumFractionDigits: 1 });
    if (k >= 3) return { ...base, light: "red", enough: true, waitingFor: null, text: `Потрачено ${eur(i.spendCents)} = ${kk}× цели, заявок нет${note}: кандидат на выключение.` };
    return { ...base, light: "yellow", enough: true, waitingFor: null, text: `Потрачено ${eur(i.spendCents)} (${kk}× цели), заявок нет${note}.` };
  }
  const cpl = i.spendCents / i.leads;
  const ratio = cpl / t;
  const head = `Цена заявки ${eur(cpl, 1)} при цели ${eur(t)}${note}`;
  if (ratio > 2) return { ...base, light: "red", enough: true, waitingFor: null, text: `${head}: дороже цели более чем вдвое.` };
  if (ratio > 1) return { ...base, light: "yellow", enough: true, waitingFor: null, text: `${head}: чуть дороже цели.` };
  const hot = i.frequency != null && i.frequency >= 2.5;
  return { ...base, light: hot ? "yellow" : "green", enough: true, waitingFor: null, text: hot ? `${head}: в норме, но частота ${i.frequency!.toLocaleString("ru-RU", { maximumFractionDigits: 1 })} в день: аудитория выгорает.` : `${head}: в норме.` };
}

/** Median of the numbers (the account's own median is the benchmark for creatives, not world averages). */
export function median(xs: number[]): number | null {
  const a = xs.filter((x) => Number.isFinite(x)).sort((p, q) => p - q);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

export const ratio = (a: number, b: number): number | null => (b > 0 ? a / b : null);
/** Hook rate = 3-second views / impressions; hold rate = ThruPlay / 3-second views. Null when the cabinet sent no video fields. */
export const hookRate = (v3: number, impressions: number, hasVideo: boolean) => (hasVideo ? ratio(v3, impressions) : null);
export const holdRate = (thru: number, v3: number, hasVideo: boolean) => (hasVideo ? ratio(thru, v3) : null);
