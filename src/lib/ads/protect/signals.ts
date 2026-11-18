/**
 * Signs of click fraud and broken delivery (MARKETING-PLAN F.2, `04` §3.3). Pure functions over prepared numbers: the sweep (sweep.ts) and
 * the history replay (report.ts) feed them. Every sign answers on / off with its value and threshold; a sign without data is
 * `unavailable` (never «on»). Meta gets S1, S4, S5, S9, S10 and the CPM spike S11 (`02` §6 п.3); the site-log signs (S2, S3, S7) need
 * `site_hits` and, for S2, the signed LIA (no IP before it).
 * S2 counts only EXACT IPs (mobile /24 is CGNAT — thousands of people, critic P1-17); S2 and S9 never fire alone (`countingSignals`).
 */
import type { AdPlatform, SignalCode, SignalValue } from "@/lib/db/schema";
import { DEFAULT_THRESHOLDS, overspendFor, type Thresholds } from "./thresholds";

export type DayRow = { date: string; spendCents: number; clicks: number; impressions: number; invalidClicks: number | null; leads: number };
export type HitStats = {
  /** Visits in 24 h with a click id of the platform (gclid/gbraid/wbraid for Google, fbclid for Meta). */
  clickVisits: number;
  /** Repeats by exact IP (hash), whitelisted ones already removed; null = IPs are not collected (no LIA). */
  ipRepeats: { hash: string; clicks: number }[] | null;
  /** Visits with a known duration (consent) and the short ones (< 3 s); or the server heuristic «no second request». */
  timedVisits: number;
  shortVisits: number;
  /** Visits with a click id from outside the targeted countries (site log geo, only after the LIA); null = unknown. */
  outsideGeo?: number | null;
};

export type SignalInput = {
  platform: AdPlatform;
  /** Last 24 complete hours (hourly rows, or the day when only daily data exist). */
  clicks24: number;
  spend24Cents: number;
  impressions24: number;
  nightClicks24: number | null;
  /** Usual night share of clicks over 14 days (null: no hourly history). */
  nightShareBase: number | null;
  /** Day of the cabinet so far (complete hours) and how many complete hours it has. */
  spendDayCents: number;
  hoursElapsed: number;
  dailyBudgetCents: number | null;
  /** 14 (30 for S8) previous days, oldest first, today excluded. */
  history: DayRow[];
  /** CRM leads in the last 24 h (by the tracking rule: of the campaign or of the whole business). */
  leads24: number | null;
  /** Invalid clicks of the last 24 h (Google). */
  invalid24: number | null;
  /** Clicks from outside the targeted regions (null: unknown). */
  outsideGeoClicks: number | null;
  hits: HitStats | null;
  /** Campaign is active (enabled and not removed). */
  active: boolean;
  /** Any stats of the last 24 h were synced (hourly or the daily row): without them «0 показов» means «не знаем», not «нет показов». */
  dataKnown?: boolean;
  t?: Thresholds;
};

const median = (xs: number[]) => {
  const a = xs.filter((x) => Number.isFinite(x)).sort((p, q) => p - q);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};
const pct = (x: number) => `${Math.round(x * 100)} %`;
const sig = (code: SignalCode, on: boolean, value: number | null, threshold: number | null, text: string, unavailable?: string): SignalValue =>
  unavailable ? { code, on: false, value, threshold, text, unavailable } : { code, on, value, threshold, text };

export const META_SIGNALS: SignalCode[] = ["S1", "S4", "S5", "S9", "S10", "S11"];
export const GOOGLE_SIGNALS: SignalCode[] = ["S1", "S2", "S3", "S4", "S5", "S6", "S7", "S8", "S9", "S10"];

export function s1Spike(i: SignalInput, t: Thresholds): SignalValue {
  const m = median(i.history.slice(-14).map((d) => d.clicks));
  if (m == null || i.history.length < 7) return sig("S1", false, i.clicks24, null, "Всплеск кликов", "мало истории (нужно 7+ дней)");
  const base = Math.max(m, 1);
  const on = i.clicks24 >= t.minClicks && i.clicks24 >= t.spikeX * base && (i.leads24 ?? 0) === 0;
  // unknown leads (tracking not confirmed) are not «0 заявок»: the text must not claim what we do not see (M4 review)
  return sig("S1", on, i.clicks24, Math.ceil(t.spikeX * base), `Кликов за сутки ${i.clicks24} при обычных ${Math.round(base)}${i.leads24 == null ? " (заявки не считаем: трекинг не подтверждён)" : i.leads24 === 0 ? ", заявок 0" : ""}`);
}

export function s2RepeatIps(i: SignalInput, t: Thresholds): SignalValue {
  if (!i.hits) return sig("S2", false, null, t.ipClicks, "Повторные клики с одного IP", "нет журнала визитов сайта");
  if (i.hits.ipRepeats == null) return sig("S2", false, null, t.ipClicks, "Повторные клики с одного IP", "IP не собираются (нет подписанной оценки законного интереса)");
  const top = i.hits.ipRepeats.filter((r) => r.clicks >= t.ipClicks);
  const max = Math.max(0, ...i.hits.ipRepeats.map((r) => r.clicks));
  return sig("S2", top.length > 0, max, t.ipClicks, top.length ? `${top.length} IP с ${t.ipClicks}+ кликами за сутки (максимум ${max})` : "Повторов с одного IP нет");
}

export function s3Short(i: SignalInput, t: Thresholds): SignalValue {
  if (!i.hits) return sig("S3", false, null, t.shortShare, "Короткие визиты", "нет журнала визитов сайта");
  if (i.hits.timedVisits < 10) return sig("S3", false, null, t.shortShare, "Короткие визиты", "мало визитов с известной длительностью");
  const share = i.hits.shortVisits / i.hits.timedVisits;
  return sig("S3", share > t.shortShare, share, t.shortShare, `Визитов короче 3 с: ${pct(share)}`);
}

export function s4Night(i: SignalInput, t: Thresholds): SignalValue {
  if (i.nightClicks24 == null || i.nightShareBase == null) return sig("S4", false, null, t.nightShare, "Клики ночью", "нет почасовых данных");
  if (i.clicks24 < t.minClicks) return sig("S4", false, null, t.nightShare, "Клики ночью", "мало кликов");
  const share = i.nightClicks24 / i.clicks24;
  return sig("S4", share > t.nightShare && i.nightShareBase < t.nightNormalMax, share, t.nightShare, `Ночью (00–06) ${pct(share)} кликов, обычно ${pct(i.nightShareBase)}`);
}

export function s5CpcCr(i: SignalInput, t: Thresholds): SignalValue {
  const h = i.history.slice(-14);
  const clicks = h.reduce((a, d) => a + d.clicks, 0), spend = h.reduce((a, d) => a + d.spendCents, 0), leads = h.reduce((a, d) => a + d.leads, 0);
  if (clicks < t.minClicks || i.clicks24 < t.minClicks || i.leads24 == null) return sig("S5", false, null, t.cpcUpPct, "Клик дороже, заявок меньше", "мало данных для сравнения");
  const cpc0 = spend / clicks, cpc1 = i.spend24Cents / Math.max(1, i.clicks24);
  const cr0 = leads / clicks, cr1 = i.leads24 / Math.max(1, i.clicks24);
  if (cr0 <= 0) return sig("S5", false, null, t.cpcUpPct, "Клик дороже, заявок меньше", "за 14 дней заявок не было: не с чем сравнить");
  const up = (cpc1 / Math.max(cpc0, 1) - 1) * 100, down = (1 - cr1 / cr0) * 100;
  return sig("S5", up >= t.cpcUpPct && down >= t.crDownPct, Math.round(up), t.cpcUpPct, `Цена клика ${up >= 0 ? "+" : ""}${Math.round(up)} %, доля заявок −${Math.round(Math.max(0, down))} %`);
}

export function s6Geo(i: SignalInput): SignalValue {
  if (i.outsideGeoClicks == null) return sig("S6", false, null, 0, "Клики вне гео", "нет данных о регионах");
  return sig("S6", i.outsideGeoClicks > 0 && i.outsideGeoClicks >= Math.max(3, i.clicks24 * 0.1), i.outsideGeoClicks, 3, `Кликов из регионов вне таргета: ${i.outsideGeoClicks}`);
}

export function s7Gclid(i: SignalInput, t: Thresholds): SignalValue {
  if (!i.hits) return sig("S7", false, null, t.gclidGap, "Клики без визита", "нет журнала визитов сайта");
  if (i.clicks24 < t.minClicks) return sig("S7", false, null, t.gclidGap, "Клики без визита", "мало кликов");
  const gap = Math.max(0, i.clicks24 - i.hits.clickVisits) / i.clicks24;
  return sig("S7", gap > t.gclidGap, gap, t.gclidGap, `Клики без визита на сайт: ${pct(gap)}`);
}

export function s8Invalid(i: SignalInput, t: Thresholds): SignalValue {
  const rates = i.history.slice(-30).filter((d) => d.invalidClicks != null && d.clicks + (d.invalidClicks ?? 0) > 0).map((d) => (d.invalidClicks ?? 0) / (d.clicks + (d.invalidClicks ?? 0)));
  if (i.invalid24 == null || rates.length < 7) return sig("S8", false, null, t.invalidX, "Недействительные клики Google", "нет данных о недействительных кликах");
  const base = Math.max(median(rates) ?? 0, 0.01);
  const rate = i.invalid24 / Math.max(1, i.clicks24 + i.invalid24);
  return sig("S8", rate >= t.invalidX * base && i.invalid24 >= 3, rate, t.invalidX * base, `Google отфильтровал ${pct(rate)} кликов (обычно ${pct(base)}): это не оплачено, но на нас идёт мусор`);
}

/** S9 overspend: the pace of the day leads to ≥ floor × the daily budget. A sign only, never a reason by itself. */
export function s9Overspend(i: SignalInput, t: Thresholds): SignalValue {
  const floor = overspendFor(i.platform, t);
  if (!i.dailyBudgetCents || i.dailyBudgetCents <= 0) return sig("S9", false, null, floor, "Перерасход дня", "нет дневного бюджета");
  // a pace extrapolated from 3 morning hours is mostly noise (×8): judge from 6 complete hours of the cabinet day (M4 review, P0-3)
  if (i.hoursElapsed < 6) return sig("S9", false, null, floor, "Перерасход дня", "день только начался");
  const pace = (i.spendDayCents / i.hoursElapsed) * 24;
  const x = pace / i.dailyBudgetCents;
  return sig("S9", x >= floor, Math.round(x * 100) / 100, floor, `Темп дня ведёт к ${x.toFixed(1).replace(".", ",")}× дневного бюджета`);
}

export function s10NoImpressions(i: SignalInput): SignalValue {
  if (!i.active) return sig("S10", false, i.impressions24, 0, "Нет показов", "кампания не активна");
  if (i.dataKnown === false) return sig("S10", false, null, 0, "Нет показов", "нет свежих данных кабинета");
  return sig("S10", i.impressions24 === 0, i.impressions24, 0, i.impressions24 === 0 ? "За сутки ни одного показа при включённой кампании" : "Показы идут");
}

export function s11Cpm(i: SignalInput, t: Thresholds): SignalValue {
  const cpms = i.history.slice(-14).filter((d) => d.impressions >= 100).map((d) => (d.spendCents / d.impressions) * 1000);
  const base = median(cpms);
  if (base == null || cpms.length < 7 || i.impressions24 < 100) return sig("S11", false, null, t.cpmX, "Цена 1000 показов", "мало данных");
  const cpm = (i.spend24Cents / i.impressions24) * 1000;
  return sig("S11", cpm >= t.cpmX * base, Math.round(cpm), Math.round(t.cpmX * base), `Цена 1000 показов ${Math.round(cpm / 100)} € при обычной ${Math.round(base / 100)} €`);
}

export function computeSignals(i: SignalInput): SignalValue[] {
  const t = i.t ?? DEFAULT_THRESHOLDS;
  const all: Record<SignalCode, () => SignalValue> = {
    S1: () => s1Spike(i, t), S2: () => s2RepeatIps(i, t), S3: () => s3Short(i, t), S4: () => s4Night(i, t), S5: () => s5CpcCr(i, t),
    S6: () => s6Geo(i), S7: () => s7Gclid(i, t), S8: () => s8Invalid(i, t), S9: () => s9Overspend(i, t), S10: () => s10NoImpressions(i), S11: () => s11Cpm(i, t),
  };
  return (i.platform === "meta" ? META_SIGNALS : GOOGLE_SIGNALS).map((c) => all[c]());
}

/** Fraud signs that count toward «≥ 2» / «≥ 3»: S10 is a delivery problem, not fraud; S2 and S9 count only next to another sign. */
export function countingSignals(signals: SignalValue[]): SignalCode[] {
  const on = signals.filter((s) => s.on && s.code !== "S10").map((s) => s.code);
  const independent = on.filter((c) => c !== "S2" && c !== "S9");
  return independent.length ? on : [];
}
