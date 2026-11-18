/**
 * Thresholds of the budget protection (M0-10, MARKETING-PLAN F.1–F.3, `04` §3.3/§4.2, critic P0-3). Pure: no database, no clock.
 *   - «0 заявок» is a signal only when the spend reached k × CPL_цель, with k from Poisson: P(0 | λ = spend / CPL) < 5 % → k = −ln 0.05 ≈ 3.
 *     A HomeStory day of 12,8 € with a CPL target of 21 € is λ ≈ 0,6: P(0) ≈ 55 % — an ordinary day, never an alarm.
 *   - overspend of the day counts only as a sign (S9) and only from 2,0× (Google) / 1,75× (Meta) of the daily budget: both platforms
 *     overspend a day by design (Google up to 2× with a monthly cap ≈ 30,4×, Meta up to +75 % within the week);
 *   - nothing is concluded below 20 clicks in the window («Наблюдаем»);
 *   - the window is «the last COMPLETE hours with the delay D of the platform» (P2-5): the label says «данные до HH:MM».
 * The owner may make thresholds stricter or looser within hard bounds (`mergeThresholds`): never below the platform floors.
 */
import type { AdPlatform } from "@/lib/db/schema";

export const P_ZERO = 0.05;
/** k such that P(0 leads | λ = k) < p (Poisson): −ln p, rounded up to one decimal (3.0 for 5 %). */
export function kForP(p = P_ZERO): number {
  if (!(p > 0 && p < 1)) throw new Error("p must be in (0, 1)");
  return Math.ceil(-Math.log(p) * 10) / 10;
}
export const K_DEFAULT = kForP(P_ZERO);
/** P(0 events) for a Poisson mean λ. */
export const poissonZero = (lambda: number) => Math.exp(-Math.max(0, lambda));

/** Platform floors of the overspend sign (critic P0-3, ВП). */
export const OVERSPEND_FLOOR: Record<AdPlatform, number> = { google: 2.0, meta: 1.75 };
/** Delay of hourly data of the platform, hours [О: Google up to 3 h, Meta ≈ 1 h; checked on a live cabinet, `9.3`]. */
export const DATA_DELAY_H: Record<AdPlatform, number> = { google: 3, meta: 1 };
export const MIN_CLICKS = 20;
/** «0 заявок» counts only clicks older than this (a lead comes after the click). */
export const LEAD_LAG_H = 2;
/** Learning period after which a new Google campaign is judged (Google Learning ≤ 7 days). */
export const LEARNING_DAYS = 7;

export type Thresholds = {
  minClicks: number;
  /** S1: clicks 24 h ≥ x × median of 14 days. */
  spikeX: number;
  /** S2: ≥ n clicks from one EXACT IP in 24 h. */
  ipClicks: number;
  /** S3: share of visits shorter than 3 s. */
  shortShare: number;
  /** S4: night (00–06) share of clicks above this, when the usual share is below `nightNormalMax`. */
  nightShare: number;
  nightNormalMax: number;
  /** S5: CPC +x % and lead rate −y % to 14 days. */
  cpcUpPct: number;
  crDownPct: number;
  /** S7: API clicks minus visits with a gclid, share. */
  gclidGap: number;
  /** S8: invalid click rate ≥ x × median of 30 days. */
  invalidX: number;
  /** S11 (Meta): CPM ≥ x × median of 14 days. */
  cpmX: number;
  /** S9 floors (per platform; never below `OVERSPEND_FLOOR`). */
  overspendGoogle: number;
  overspendMeta: number;
  /** Alarm: last complete 6 h spend ≥ share × daily budget. */
  alarmWindowH: number;
  alarmBudgetShare: number;
  /** Poisson k. */
  k: number;
  /** IP exclusion term, days (14–30). */
  ipTtlDays: number;
};

export const DEFAULT_THRESHOLDS: Thresholds = {
  minClicks: MIN_CLICKS, spikeX: 2.5, ipClicks: 3, shortShare: 0.6, nightShare: 0.5, nightNormalMax: 0.15, cpcUpPct: 30, crDownPct: 50,
  gclidGap: 0.25, invalidX: 2, cpmX: 2, overspendGoogle: OVERSPEND_FLOOR.google, overspendMeta: OVERSPEND_FLOOR.meta,
  alarmWindowH: 6, alarmBudgetShare: 0.4, k: K_DEFAULT, ipTtlDays: 21,
};

/** Hard bounds of what the owner may set. Lower bounds protect from false alarms (P0-3); `minClicks` and `k` never go down. */
export const BOUNDS: Record<keyof Thresholds, [number, number]> = {
  minClicks: [MIN_CLICKS, 500], spikeX: [1.5, 10], ipClicks: [3, 50], shortShare: [0.3, 0.95], nightShare: [0.3, 0.95], nightNormalMax: [0.05, 0.4],
  cpcUpPct: [10, 300], crDownPct: [20, 100], gclidGap: [0.1, 0.9], invalidX: [1.5, 10], cpmX: [1.3, 10],
  overspendGoogle: [OVERSPEND_FLOOR.google, 5], overspendMeta: [OVERSPEND_FLOOR.meta, 5], alarmWindowH: [3, 12], alarmBudgetShare: [0.2, 1], k: [K_DEFAULT, 10],
  ipTtlDays: [14, 30],
};

export function mergeThresholds(over: Record<string, unknown> | null | undefined): Thresholds {
  const out = { ...DEFAULT_THRESHOLDS };
  for (const key of Object.keys(DEFAULT_THRESHOLDS) as (keyof Thresholds)[]) {
    const v = over?.[key];
    if (typeof v !== "number" || !Number.isFinite(v)) continue;
    const [lo, hi] = BOUNDS[key];
    out[key] = Math.min(hi, Math.max(lo, v));
  }
  out.minClicks = Math.round(out.minClicks); out.ipClicks = Math.round(out.ipClicks); out.alarmWindowH = Math.round(out.alarmWindowH); out.ipTtlDays = Math.round(out.ipTtlDays);
  return out;
}

export const overspendFor = (platform: AdPlatform, t: Thresholds = DEFAULT_THRESHOLDS) => Math.max(OVERSPEND_FLOOR[platform], platform === "google" ? t.overspendGoogle : t.overspendMeta);

/** The last complete hours with the delay of the platform: [from, to) as hours since epoch, and the «данные до» moment. */
export function completeWindow(now: Date, platform: AdPlatform, hours: number): { from: Date; to: Date } {
  const H = 3_600_000;
  const to = new Date(Math.floor((now.getTime() - DATA_DELAY_H[platform] * H) / H) * H);
  return { from: new Date(to.getTime() - hours * H), to };
}

/** «0 заявок» can be judged: the spend before the lead lag reached k × CPL target (λ ≥ k). */
export function zeroLeadsMeaningful(spendCents: number, cplTargetCents: number | null | undefined, k = K_DEFAULT): boolean {
  if (!cplTargetCents || cplTargetCents <= 0) return false;
  return spendCents >= k * cplTargetCents;
}

/** Words for the threshold form: what each number means in plain Russian. */
export const THRESHOLD_TEXT: Record<keyof Thresholds, string> = {
  minClicks: "Не делать выводов, пока кликов в окне меньше",
  spikeX: "Всплеск: клики за сутки больше обычного во столько раз",
  ipClicks: "Повторы: кликов с одного точного IP за сутки, не меньше",
  shortShare: "Короткие визиты (< 3 с): доля, выше которой это признак",
  nightShare: "Ночь: доля кликов с 00 до 06 выше",
  nightNormalMax: "…если обычно ночью кликов не больше",
  cpcUpPct: "Цена клика выросла на %, а заявок стало меньше",
  crDownPct: "…доля заявок упала на %",
  gclidGap: "Клики без визита на сайт: доля выше",
  invalidX: "Google пометил недействительными больше обычного во столько раз",
  cpmX: "Meta: цена 1000 показов выше обычной во столько раз",
  overspendGoogle: "Google: перерасход дня (признак, не повод) от × дневного бюджета",
  overspendMeta: "Meta: перерасход дня (признак, не повод) от × дневного бюджета",
  alarmWindowH: "Тревога: окно в часах",
  alarmBudgetShare: "Тревога: за окно потрачено больше этой доли дневного бюджета",
  k: "Заявок 0 считается признаком, когда потрачено ≥ k × цель цены заявки",
  ipTtlDays: "Срок исключения IP, дней",
};
