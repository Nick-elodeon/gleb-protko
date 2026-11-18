/**
 * Levels of the protection and what is done about them (MARKETING-PLAN F.1, F.3, «Режимы защиты по кампании», critic P0-3). Pure.
 *
 *   Наблюдаем   < 20 clicks in the window, or «0 заявок» cannot be believed (tracking not confirmed) — nothing but the chart;
 *   Внимание    an anomaly or one sign — journal + the daily digest (Telegram type 1, once a day, silent);
 *   Тревога     last complete 6 h: spend ≥ 40 % of the daily budget AND spend ≥ k × CPL target at 0 leads AND ≥ 2 signs;
 *   Автопауза   spend of the day ≥ k × CPL at 0 leads AND ≥ 3 signs (overspend 2,0× / 1,75× counts only as one of the signs).
 *
 * Effective mode of a campaign = min(its mode, the process level of `ads.protect.pause`), degraded while calibrating (only notify), and
 * «auto» only after 14 days of green tracking AND the end of calibration. Learning, brand, «не трогать» and whitelisted periods are
 * never paused (the alarm is still written). Autopauses: ≤ 1 per campaign a day, ≤ 3 a week, ≤ 2 per business a day; above that — a
 * proposal for a person. The pause is always the last resort: the alarm first offers cheaper cuts (IP / geo / schedule / partners).
 */
import type { AlertLevel, ProtectMode, SignalValue } from "@/lib/db/schema";
import { countingSignals } from "./signals";
import { DEFAULT_THRESHOLDS, zeroLeadsMeaningful, type Thresholds } from "./thresholds";

export type Level = "observe" | "none" | AlertLevel;
export const LEVEL_RU: Record<Level, string> = { observe: "Наблюдаем", none: "Всё спокойно", attention: "Внимание", alarm: "Тревога", autopause: "Автопауза" };
const RANK: Record<Level, number> = { observe: 0, none: 0, attention: 1, alarm: 2, autopause: 3 };
export const levelAbove = (a: Level, b: Level) => RANK[a] > RANK[b];

/** Can «0 заявок» be believed for this campaign? (M0-10 guard: confirmed / deterministic campaign or a green business.) */
export type LeadTrust = "campaign" | "business" | "unknown";

export type LevelInput = {
  signals: SignalValue[];
  clicksWindow: number;
  /** Spend of the alarm window (last complete 6 h) and of the day so far; spend before the lead lag (λ for «0 заявок»). */
  spendWindowCents: number;
  spendDayCents: number;
  spendForLeadsCents: number;
  dailyBudgetCents: number | null;
  cplTargetCents: number | null;
  /** Leads in the window per the trust rule; `trust = unknown` → «0 заявок» is never a sign (P0-3: before M6 not without tracking). */
  leads: number;
  trust: LeadTrust;
  t?: Thresholds;
};
export type LevelResult = { level: Level; reasons: string[]; counting: string[]; zeroLeads: "yes" | "no" | "unknown"; watch: string | null };

export const WATCH_TRACKING = "Наблюдаем: трекинг не подтверждён — «0 заявок» не считаем признаком (заявки с сайта и мессенджеров могут не доходить до CRM с меткой рекламы).";
export const WATCH_NO_CPL = "Наблюдаем: не задана цель цены заявки — не с чем сравнить расход без заявок.";

export function evaluateLevel(i: LevelInput): LevelResult {
  const t = i.t ?? DEFAULT_THRESHOLDS;
  const counting = countingSignals(i.signals);
  const delivery = i.signals.find((s) => s.code === "S10" && s.on);
  const reasons: string[] = [];
  // «0 заявок»: only with trusted tracking, only when the spend before the lead lag is big enough to expect a lead (Poisson k)
  let zeroLeads: LevelResult["zeroLeads"] = "unknown";
  let watch: string | null = null;
  if (i.trust === "unknown") watch = WATCH_TRACKING;
  else if (!i.cplTargetCents) watch = WATCH_NO_CPL;
  else if (i.leads > 0) zeroLeads = "no";
  else zeroLeads = zeroLeadsMeaningful(i.spendForLeadsCents, i.cplTargetCents, t.k) ? "yes" : "unknown";

  if (i.clicksWindow < t.minClicks) {
    if (delivery) return { level: "attention", reasons: [delivery.text], counting: [], zeroLeads, watch };
    return { level: "observe", reasons: [`Кликов ${i.clicksWindow} — меньше ${t.minClicks}: выводов не делаем`], counting: [], zeroLeads, watch };
  }
  const n = counting.length;
  const kCpl = (i.cplTargetCents ?? 0) * t.k;
  if (zeroLeads === "yes" && n >= 3 && i.spendDayCents >= kCpl) {
    reasons.push(`За день потрачено ≥ ${t.k} × цели цены заявки при 0 заявок`, `Признаков: ${n}`);
    return { level: "autopause", reasons, counting, zeroLeads, watch };
  }
  if (zeroLeads === "yes" && n >= 2 && i.dailyBudgetCents && i.spendWindowCents >= t.alarmBudgetShare * i.dailyBudgetCents && i.spendForLeadsCents >= kCpl) {
    reasons.push(`За ${t.alarmWindowH} ч потрачено ≥ ${Math.round(t.alarmBudgetShare * 100)} % дневного бюджета при 0 заявок`, `Признаков: ${n}`);
    return { level: "alarm", reasons, counting, zeroLeads, watch };
  }
  if (n >= 1 || delivery) {
    if (delivery) reasons.push(delivery.text);
    for (const s of i.signals) if (s.on && counting.includes(s.code)) reasons.push(s.text);
    return { level: "attention", reasons, counting, zeroLeads, watch };
  }
  return { level: "none", reasons: [], counting, zeroLeads, watch };
}

// ------------------------------------------------------------------ modes

/** Process level of `ads.protect.pause` ↔ mode (F.1 table): 1 notify, 3 propose, 4 auto. */
export const MODE_LEVEL: Record<ProtectMode, number> = { off: 0, alert: 1, propose: 3, auto: 4 };
export const MODE_RU: Record<ProtectMode, string> = { off: "Выключена", alert: "Только уведомлять", propose: "Предлагать паузу", auto: "Автопауза на N часов" };

export type ModeInput = {
  /** The campaign's own mode, or the business mode when the campaign has none. */
  mode: ProtectMode;
  processLevel: number;
  calibrating: boolean;
  /** 14 days of green tracking (G14) — only then «auto» works. */
  trackingGreen14: boolean;
};
export function effectiveMode(i: ModeInput): { mode: ProtectMode; why: string | null } {
  if (i.mode === "off") return { mode: "off", why: null };
  if (i.calibrating) return { mode: "alert", why: "Идёт калибровка: защита только наблюдает и сообщает." };
  let m = i.mode;
  if (m === "auto" && !i.trackingGreen14) m = "propose";
  if (MODE_LEVEL[m] > i.processLevel) m = i.processLevel >= 3 ? "propose" : "alert";
  const why = m !== i.mode ? (i.mode === "auto" && !i.trackingGreen14 ? "Автопауза ждёт 14 дней зелёного трекинга." : `Процесс «ads.protect.pause» на уровне ${i.processLevel}: выше «${MODE_RU[m]}» не поднимаемся.`) : null;
  return { mode: m, why };
}

/** May the owner switch a campaign to «auto»? (F.1 поправки P0-3: green tracking 14 days AND calibration over.) */
export function autoModeBlocker(o: { calibrating: boolean; calibrationUntil: Date | null; trackingGreen14: boolean; processLevel: number }): string | null {
  if (o.calibrating) return `Автопаузу можно включить после калибровки${o.calibrationUntil ? ` (до ${o.calibrationUntil.toISOString().slice(0, 10)})` : ""}.`;
  if (!o.trackingGreen14) return "Автопаузу можно включить, когда трекинг заявок зелёный 14 дней подряд (иначе «0 заявок» может значить «не видим»).";
  if (o.processLevel < 4) return "Процесс «Защита: пауза» в Автопилоте ниже уровня 4 «Сам». Сначала поднимите его.";
  return null;
}

// ------------------------------------------------------------------ what to do

export type Exempt = { reason: string } | null;
export function exemption(o: { learning: boolean; brand: boolean; doNotTouch: boolean; whitelistedPeriod: string | null; whitelistedCampaign: boolean }): Exempt {
  if (o.learning) return { reason: "Кампания в обучении: не ставим на паузу." };
  if (o.brand) return { reason: "Бренд-кампания: не ставим на паузу." };
  if (o.doNotTouch || o.whitelistedCampaign) return { reason: "Кампания в списке «не трогать»." };
  if (o.whitelistedPeriod) return { reason: `Период ожидаемого всплеска: ${o.whitelistedPeriod}.` };
  return null;
}
export const isBrandName = (name: string) => /(?:^|[_\s-])(brand|бренд|zīmol)/i.test(name);

export type Counts = { campaignDay: number; campaignWeek: number; businessDay: number };
export type Limits = { maxPerDay: number; maxPerWeek: number; maxPerBusinessDay: number };
export const DEFAULT_LIMITS: Limits = { maxPerDay: 1, maxPerWeek: 3, maxPerBusinessDay: 2 };
export function limitBlocker(c: Counts, l: Limits = DEFAULT_LIMITS): string | null {
  if (c.campaignDay >= l.maxPerDay) return `Автопауза этой кампании уже была сегодня (не чаще ${l.maxPerDay} в сутки).`;
  if (c.campaignWeek >= l.maxPerWeek) return `Автопауз этой кампании за неделю уже ${c.campaignWeek} (не больше ${l.maxPerWeek}).`;
  if (c.businessDay >= l.maxPerBusinessDay) return `Автопауз по бизнесу сегодня уже ${c.businessDay} (не больше ${l.maxPerBusinessDay}).`;
  return null;
}

export type Outcome = "none" | "digest" | "notify" | "propose" | "autopause";
export function decideOutcome(o: { level: Level; mode: ProtectMode; exempt: Exempt; limit: string | null }): { outcome: Outcome; note: string | null } {
  if (o.mode === "off" || o.level === "observe" || o.level === "none") return { outcome: "none", note: null };
  if (o.level === "attention") return { outcome: "digest", note: null };
  if (o.exempt) return { outcome: "notify", note: o.exempt.reason };
  if (o.level === "autopause") {
    if (o.mode === "auto") return o.limit ? { outcome: "propose", note: o.limit } : { outcome: "autopause", note: null };
    if (o.mode === "propose") return { outcome: "propose", note: null };
    return { outcome: "notify", note: null };
  }
  // alarm
  return o.mode === "propose" || o.mode === "auto" ? { outcome: "propose", note: null } : { outcome: "notify", note: null };
}

/** «Если не остановить, до конца дня уйдёт ещё ≈ X» (hours left × the pace of the window, capped by 2× the budget). */
export function lossEstimate(o: { spendWindowCents: number; windowH: number; hoursLeft: number; dailyBudgetCents: number | null; spendDayCents: number }): number {
  const pace = o.spendWindowCents / Math.max(1, o.windowH);
  let rest = Math.max(0, pace * o.hoursLeft);
  if (o.dailyBudgetCents) rest = Math.min(rest, Math.max(0, 2 * o.dailyBudgetCents - o.spendDayCents));
  return Math.round(rest);
}

/** Cheaper cuts first (F.3 «атака-в-ответ»): the pause is the last line of the alarm. */
export function cheaperCuts(o: { platform: string; signals: SignalValue[]; pmax: boolean }): string[] {
  const on = new Set(o.signals.filter((s) => s.on).map((s) => s.code));
  const out: string[] = [];
  if (o.platform === "google" && on.has("S2") && !o.pmax) out.push("Исключить IP с повторными кликами (только точные адреса, на 14–30 дней)");
  if (on.has("S6")) out.push("Исключить регионы вне таргета");
  if (on.has("S4")) out.push("Не показывать рекламу ночью (расписание 06–24)");
  if (o.platform === "google") out.push("Отключить поисковых партнёров и расширение в КМС");
  out.push("Поставить на паузу на 4 часа — только если остальное не помогло");
  return out;
}

// ------------------------------------------------------------------ pacing G5 / G6 / B1 (`10` §2.8)

export type PacingAlert = { code: "G5" | "G6" | "B1" | "B3" | "B4"; level: "attention"; critical: boolean; text: string };
export function pacingAlerts(i: { budgetCents: number | null; spentToDateCents: number; planToDateCents: number; last3Cents: number; plan3Cents: number; runRate7Cents: number; daysLeft: number; dayOfMonth: number; daysInMonth: number }): PacingAlert[] {
  if (!i.budgetCents || i.budgetCents <= 0) return [];
  const out: PacingAlert[] = [];
  const eur = (c: number) => `${Math.round(c / 100)} €`;
  const forecast = i.spentToDateCents + i.runRate7Cents * i.daysLeft;
  if (i.plan3Cents > 0 && i.last3Cents < 0.6 * i.plan3Cents) out.push({ code: "G5", level: "attention", critical: false, text: `Недорасход: за 3 дня ${eur(i.last3Cents)} при плане ${eur(i.plan3Cents)}. Проверьте отклонения, ставки, оплату.` });
  if (forecast > 1.3 * i.budgetCents || (i.dayOfMonth < 10 && i.spentToDateCents > 0.6 * i.budgetCents)) out.push({ code: "B1", level: "attention", critical: true, text: `Критический перерасход: прогноз месяца ${eur(forecast)} при бюджете ${eur(i.budgetCents)}. Решает владелец.` });
  else if ((i.planToDateCents > 0 && i.spentToDateCents > 1.1 * i.planToDateCents) || forecast > 1.1 * i.budgetCents) out.push({ code: "G6", level: "attention", critical: false, text: `Перерасход: потрачено ${eur(i.spentToDateCents)} при плане ${eur(i.planToDateCents)} к этому дню. Можно снизить на 20 %.` });
  const left = i.budgetCents * 1.1 - i.spentToDateCents;
  if (i.runRate7Cents > 0 && left / i.runRate7Cents < 3 && i.daysLeft > 3) out.push({ code: "B3", level: "attention", critical: false, text: `Бюджет месяца закончится через ${Math.max(0, Math.floor(left / i.runRate7Cents))} дн. при текущем темпе.` });
  if (i.daysLeft <= 10 && i.daysLeft > 0 && forecast < 0.75 * i.budgetCents) out.push({ code: "B4", level: "attention", critical: false, text: `Месяц закончится на ${eur(forecast)} из ${eur(i.budgetCents)}: остаток лучше отложить на тесты, а не «слить в конце».` });
  return out;
}
