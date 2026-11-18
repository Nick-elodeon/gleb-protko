/**
 * Pure model of a cabinet action (M3-1, MARKETING-PLAN §1.3, B.6, C.5, 5.8б; critic P0-2, P1-3). No database, no clock:
 *   - which approval kind carries it, its money (`amountCents` = what the manager limit compares) and risk;
 *   - the limits: step ≤ ±20 %, one budget change per object in 3 days, actions per business per hour, the business ceiling on the
 *     SUM of daily budgets (the owner sets it; without it no increase is possible), learning-reset warnings;
 *   - whether a re-read state already equals the wanted one (reconciler).
 */
import { createHash } from "node:crypto";
import type { AdsActionKind, AdsObjectState, ApprovalRisk } from "@/lib/db/schema";
import { canonical } from "./journal";

export const APPROVAL_KIND: Record<AdsActionKind, string> = {
  pause: "ads.pause", resume: "ads.resume", budget: "ads.budget", negative_add: "ads.negative", keyword_pause: "ads.keyword", revert: "ads.revert",
  ip_exclude: "ads.ip_exclude", schedule: "ads.schedule",
};
export const ACTION_OF_KIND: Record<string, AdsActionKind> = Object.fromEntries(Object.entries(APPROVAL_KIND).map(([a, k]) => [k, a as AdsActionKind]));
/** Approval kinds this package executes. */
export const ADS_APPROVAL_KINDS = ["ads.pause", "ads.resume", "ads.budget", "ads.negative", "ads.keyword", "ads.revert"] as const;
export const isAdsActionKind = (k: string | null | undefined): boolean => !!k && (ADS_APPROVAL_KINDS as readonly string[]).includes(k);

export const PAUSED = new Set(["PAUSED", "CAMPAIGN_PAUSED", "ADSET_PAUSED"]);
export const isPaused = (status: string | null | undefined) => !!status && PAUSED.has(status.toUpperCase());

export type Limits = {
  /** Max budget change per step, % of the current daily budget. */
  maxStepPct: number;
  /** One budget change per object per this many hours (B.6: «не чаще 1 раза в 3 дня»). */
  budgetIntervalH: number;
  /** All cabinet actions of one business in one hour (runaway protection, M3-10). */
  maxPerHourBiz: number;
  /** Warn «может сбросить обучение» when a pause is planned longer than this. */
  longPauseDays: number;
  /** Smallest daily budget we set (Meta refuses less than ≈ 1 € a day for an ad set; a smaller value is a typo). */
  minDailyCents: number;
};
export const DEFAULT_LIMITS: Limits = { maxStepPct: 20, budgetIntervalH: 72, maxPerHourBiz: 10, longPauseDays: 7, minDailyCents: 100 };
/** The business ceiling and the stored budgets are in EUR cents only for EUR cabinets (no FX in a money decision). */
export const CEILING_CURRENCY = "EUR";
export const MONTH_FACTOR = 30;

export type PlanInput = {
  kind: AdsActionKind;
  /** for `revert`: what the reverted action was */
  revertOfKind?: AdsActionKind | null;
  level: string;
  before: AdsObjectState;
  after: AdsObjectState;
  /** The daily budget that pays for this object (own, or of its ad set / campaign): for resume money. */
  carryingDailyCents: number | null;
  /** Shared budget (Google) / account-level / shared list: touches several businesses → owner only (P0-2). */
  multiBusiness: boolean;
  learning: boolean;
  /** Recent actions on this object (any status but cancelled / failed), newest first. `budget`: the action set a daily budget (a budget
   *  change or a revert of one) — the 3-day interval counts those. */
  recentOnObject: { kind: AdsActionKind; at: Date; budget?: boolean }[];
  /** Actions of the business in the last hour. */
  lastHourBiz: number;
  /** Sum of daily budgets of the ACTIVE objects of the business now (cents) and the owner's ceiling (null: not set). */
  businessDailyCents: number;
  ceilingCents: number | null;
  /** Pause with an end («Пауза до утра»), hours. */
  untilHours?: number | null;
  /** Currency of the cabinet (budgets are in its 1/100). Spend may go up only in EUR cabinets: the ceiling is in EUR. */
  currency?: string | null;
  /** Who acts: the kill switch pausing objects is not counted against the per-hour limit (safe direction, an emergency). */
  initiator?: string | null;
  now: Date;
  limits?: Limits;
};

export type Plan = {
  approvalKind: string;
  amountCents: number | null;
  risk: ApprovalRisk;
  reversible: boolean;
  /** Raises spend (resume, budget up, revert of a pause / of a cut): web + 2FA only, never Telegram. */
  raisesSpend: boolean;
  blockers: string[];
  warnings: string[];
  /** «€ в день / ≈ € в месяц» of the change (null when not about budget). */
  deltaDailyCents: number | null;
};

const eur = (c: number) => `${(c / 100).toFixed(2).replace(".", ",").replace(",00", "")} €`;

/** What a revert actually does to money: reverting a pause resumes, reverting a cut raises. */
function effectiveKind(i: PlanInput): AdsActionKind {
  if (i.kind !== "revert") return i.kind;
  if (i.revertOfKind === "pause" || i.revertOfKind === "keyword_pause") return "resume";
  if (i.revertOfKind === "resume") return "pause";
  return "budget";
}

export function planAction(i: PlanInput): Plan {
  const L = i.limits ?? DEFAULT_LIMITS;
  const kind = effectiveKind(i);
  const blockers: string[] = [], warnings: string[] = [];
  let amountCents: number | null = null, risk: ApprovalRisk = "low", raisesSpend = false, deltaDailyCents: number | null = null;

  const stopPause = (kind === "pause" || kind === "keyword_pause") && i.initiator === "stop";
  if (!stopPause && i.lastHourBiz >= L.maxPerHourBiz) blockers.push(`За последний час уже ${i.lastHourBiz} изменений в кабинетах этого бизнеса: лимит ${L.maxPerHourBiz} в час. Подождите.`);

  if (kind === "pause" || kind === "keyword_pause") {
    // over an autopause «пауза до утра» changes who wants the pause and until when, not the status: allowed, nothing is sent
    if (isPaused(i.before.status)) warnings.push("Объект уже на паузе: решение закрепит паузу за человеком (автоматический возврат отменится).");
    if (i.untilHours && i.untilHours > L.longPauseDays * 24) warnings.push(`Пауза дольше ${L.longPauseDays} дней может сбросить обучение.`);
    if (i.learning) warnings.push("Объект в обучении: после паузы обучение может начаться заново.");
    // the safe direction: low at every level (Telegram «Пауза» with a second screen stays possible, H.5); warnings say the rest.
    // M3 review (9.4 #3): a pause WITH a term brings spend back by itself later — that part is a resume: panel only, never Telegram.
    risk = i.untilHours ? "medium" : "low";
    if (i.untilHours) warnings.push("Через указанный срок объект включится сам (если по нему ничего не меняли и стоп выключен): утверждается только в панели.");
  } else if (kind === "resume") {
    if (!isPaused(i.before.status)) blockers.push("Объект уже включён: менять нечего.");
    raisesSpend = true;
    // critic P1-3: resuming brings spend back → the daily budget × 30 is what the manager limit is compared with
    amountCents = i.carryingDailyCents != null ? i.carryingDailyCents * MONTH_FACTOR : null;
    if (amountCents == null) { risk = "high"; warnings.push("Бюджет объекта неизвестен: решает владелец."); } else risk = "medium";
    // 9.4 #1/#3: spend comes back only under the owner's ceiling on the SUM of daily budgets; without a ceiling — no automatic yes
    if (i.ceilingCents == null) blockers.push("Потолок дневного бюджета бизнеса не задан: включать расход нельзя. Задайте его в «Цели».");
    else if (i.carryingDailyCents != null && i.businessDailyCents + i.carryingDailyCents > i.ceilingCents) {
      blockers.push(`После включения сумма дневных бюджетов бизнеса будет ${eur(i.businessDailyCents + i.carryingDailyCents)} — выше потолка ${eur(i.ceilingCents)}.`);
    }
  } else if (kind === "budget") {
    const b = i.before.budgetDailyCents ?? null, a = i.after.budgetDailyCents ?? null;
    if (b == null || b <= 0) blockers.push("У объекта нет своего дневного бюджета (бюджет живёт на другом уровне).");
    if (a == null || !Number.isInteger(a) || a <= 0) blockers.push("Укажите новый дневной бюджет больше нуля.");
    else if (a < L.minDailyCents) blockers.push(`Дневной бюджет меньше ${eur(L.minDailyCents)}: кабинет такой не примет, проверьте сумму.`);
    if (b != null && a != null && b > 0 && a > 0) {
      deltaDailyCents = a - b;
      if (a === b) blockers.push("Новый бюджет равен текущему.");
      const pct = (Math.abs(a - b) / b) * 100;
      if (pct > L.maxStepPct + 1e-9) blockers.push(`Шаг ${Math.round(pct)} % больше допустимых ±${L.maxStepPct} %: так сбрасывается обучение. Допустимо от ${eur(Math.ceil(b * (1 - L.maxStepPct / 100)))} до ${eur(Math.floor(b * (1 + L.maxStepPct / 100)))} в день.`);
      if (a > b) {
        raisesSpend = true;
        amountCents = (a - b) * MONTH_FACTOR;
        risk = "medium";
        if (i.ceilingCents == null) blockers.push("Потолок дневного бюджета бизнеса не задан: поднимать бюджет нельзя. Задайте его в «Цели».");
        else if (i.businessDailyCents + (a - b) > i.ceilingCents) blockers.push(`Сумма дневных бюджетов бизнеса станет ${eur(i.businessDailyCents + (a - b))} — выше потолка ${eur(i.ceilingCents)}.`);
      } else {
        risk = "low";
        if (i.kind === "revert") { /* back down after a raise: safe */ }
      }
      if (i.learning) warnings.push("Объект в обучении: смена бюджета может перезапустить обучение.");
    }
    // a revert that only lowers spend back (after a raise) may come at once: the interval protects learning from repeated raises / cuts
    const lastBudget = i.kind === "revert" && !raisesSpend ? undefined : i.recentOnObject.find((r) => r.kind === "budget" || (r.kind === "revert" && r.budget !== false));
    if (lastBudget && i.now.getTime() - lastBudget.at.getTime() < L.budgetIntervalH * 3_600_000) {
      const h = Math.round((i.now.getTime() - lastBudget.at.getTime()) / 3_600_000);
      blockers.push(`Бюджет этого объекта меняли ${h < 24 ? `${h} ч` : `${Math.round(h / 24)} дн.`} назад: не чаще раза в ${Math.round(L.budgetIntervalH / 24)} дня.`);
    }
  } else if (kind === "negative_add") {
    risk = "medium";
    if (!i.after.text || !i.after.text.trim()) blockers.push("Пустое минус-слово.");
    if (i.after.matchType && !["PHRASE", "EXACT"].includes(i.after.matchType)) blockers.push("Минус-слова только фразовые или точные: широкое соответствие режет спрос.");
  }
  if (i.multiBusiness) { warnings.push("Изменение затрагивает несколько бизнесов (общий бюджет, общий список или уровень аккаунта): решает только владелец."); if (risk === "low") risk = "medium"; }
  if (raisesSpend && risk === "low") risk = "medium";
  if (raisesSpend && i.currency && i.currency.toUpperCase() !== CEILING_CURRENCY) blockers.push(`Кабинет в валюте ${i.currency.toUpperCase()}: потолок бизнеса задан в евро, увеличивать расход здесь нельзя (только пауза и снижение).`);
  return { approvalKind: APPROVAL_KIND[i.kind], amountCents, risk, reversible: true, raisesSpend, blockers, warnings, deltaDailyCents };
}

/** Does a fresh snapshot already show the wanted state? */
export function stateMatches(now: { status: string | null; budgetDailyCents: number | null }, want: AdsObjectState): boolean {
  if (want.status !== undefined && want.status !== null) {
    const a = (now.status ?? "").toUpperCase(), b = want.status.toUpperCase();
    const norm = (s: string) => (s === "ENABLED" ? "ACTIVE" : s);
    if (norm(a) !== norm(b)) return false;
  }
  if (want.budgetDailyCents !== undefined && want.budgetDailyCents !== null && now.budgetDailyCents !== want.budgetDailyCents) return false;
  return true;
}

/** Idempotency key of an action: the same decision (approval) or the same automatic return always gives the same key. */
export const requestKeyFor = (origin: string, kind: AdsActionKind, platform: string, target: string, after: AdsObjectState) =>
  `${origin}:${kind}:${platform}:${target}:${createHash("sha1").update(canonical(after)).digest("hex").slice(0, 12)}`;
export const requestHashOf = (v: unknown) => createHash("sha256").update(canonical(v)).digest("hex");

/** «€ в день / ≈ € в месяц» (BeforeAfter, M3-7). */
export function perDayPerMonth(dailyCents: number): { day: string; month: string } {
  return { day: eur(dailyCents), month: `≈ ${eur(dailyCents * MONTH_FACTOR)}` };
}
/** Allowed range of a new daily budget for the hint of BeforeAfter. */
export function budgetRange(currentCents: number, limits: Limits = DEFAULT_LIMITS): { min: number; max: number } {
  return { min: Math.ceil(currentCents * (1 - limits.maxStepPct / 100)), max: Math.floor(currentCents * (1 + limits.maxStepPct / 100)) };
}

/** BeforeAfter (M3-7): is a typed daily budget allowed? Out of ±step → a hint and a block (the server checks it again). */
export function checkBudgetEdit(currentCents: number, valueCents: number, limits: Limits = DEFAULT_LIMITS): { ok: boolean; hint: string; min: number; max: number } {
  const r = budgetRange(currentCents, limits);
  const hint = `Не больше ±${limits.maxStepPct} % за раз: от ${eur(r.min)} до ${eur(r.max)} в день.`;
  if (!Number.isFinite(valueCents) || valueCents <= 0) return { ok: false, hint: "Укажите бюджет больше нуля.", ...r };
  if (valueCents === currentCents) return { ok: false, hint: "Значение не изменилось.", ...r };
  return { ok: valueCents >= r.min && valueCents <= r.max, hint, ...r };
}
