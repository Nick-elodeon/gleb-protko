/**
 * Budget normalisation (13 P2-4, MARKETING-PLAN B.6). Pure functions: where the budget lives (CBO / ABO / lifetime), what the
 * platform minimum is, and what a requested change really becomes. M1 is read-only; M3 actions use the same functions, so a
 * «−20 %» that falls under the minimum is shown as a clamped value BEFORE the platform rejects it.
 *
 * Money is in 1/100 of the account currency (`cents`).
 */
import type { AdsObject } from "@/lib/db/schema";

/** Meta minimum daily budget per ad set, 1/100 currency [П: depends on billing event and country; checked on a live cabinet]. */
export const META_MIN_DAILY_CENTS: Record<string, number> = { EUR: 100, USD: 100, GBP: 100, PLN: 500, SEK: 1000, CZK: 2500, DKK: 700, NOK: 1000, CHF: 100, RON: 500, HUF: 35000 };
export const META_DEFAULT_MIN_DAILY_CENTS = 100;
export const metaMinDailyCents = (currency: string) => META_MIN_DAILY_CENTS[currency.toUpperCase()] ?? META_DEFAULT_MIN_DAILY_CENTS;

/** Google `amount_micros` must be a multiple of the smallest billing unit: 10 000 micros for EUR (one cent) [ВП]. */
export const GOOGLE_MICROS_STEP = 10_000;
export const centsToMicros = (cents: number) => Math.round(cents) * 10_000;
export const microsToCents = (micros: number) => Math.round(micros / 10_000);
export function normalizeGoogleMicros(micros: number): { micros: number; changed: boolean } {
  const m = Math.round(Math.round(micros / GOOGLE_MICROS_STEP) * GOOGLE_MICROS_STEP);
  return { micros: m, changed: m !== micros };
}

export type BudgetKind = "daily" | "lifetime" | "none";
export type BudgetInfo = {
  /** `campaign` = CBO (Meta) / campaign budget (Google), `adset` = ABO, `none` = no budget at this level. */
  resource: "campaign" | "adset" | "none";
  kind: BudgetKind;
  dailyCents: number | null;
  lifetimeCents: number | null;
};

/** From the raw Meta fields: a campaign with its own budget is CBO, otherwise the budgets live on its ad sets (ABO). */
export function metaBudgetInfo(level: "campaign" | "adset", raw: { daily_budget?: string | number | null; lifetime_budget?: string | number | null }, zeroDecimal = false): BudgetInfo {
  const k = zeroDecimal ? 100 : 1;
  const d = raw.daily_budget != null && Number(raw.daily_budget) > 0 ? Math.round(Number(raw.daily_budget) * k) : null;
  const l = raw.lifetime_budget != null && Number(raw.lifetime_budget) > 0 ? Math.round(Number(raw.lifetime_budget) * k) : null;
  if (d === null && l === null) return { resource: "none", kind: "none", dailyCents: null, lifetimeCents: null };
  return { resource: level === "campaign" ? "campaign" : "adset", kind: d !== null ? "daily" : "lifetime", dailyCents: d, lifetimeCents: l };
}

/** A lifetime budget as «per day» for pacing: what is left divided by the days left (at least 1). */
export function lifetimeAsDaily(lifetimeCents: number, spentCents: number, endsAt: Date | string | null, now: Date = new Date()): number {
  const left = Math.max(0, lifetimeCents - spentCents);
  const end = endsAt ? new Date(endsAt).getTime() : null;
  const days = end === null ? 1 : Math.max(1, Math.ceil((end - now.getTime()) / 86_400_000));
  return Math.round(left / days);
}

export type BudgetChange = { ok: true; cents: number; clamped: boolean; note: string | null } | { ok: false; reason: string };

/**
 * A requested daily budget → the value the platform accepts. Rules: a lifetime budget is not changed by a daily step; the shared
 * budget of a CBO campaign sits on the campaign, never on its ad sets; the result is at least the platform minimum and a step is at
 * most ±20 % (B.6) unless `maxStepPct` says otherwise.
 */
export function normalizeMetaBudgetChange(o: Pick<AdsObject, "level" | "budgetResource" | "budgetDailyCents" | "budgetLifetimeCents"> & { currency: string; hasCboParent?: boolean }, requestedCents: number, opts: { maxStepPct?: number } = {}): BudgetChange {
  if (o.level !== "campaign" && o.level !== "adset") return { ok: false, reason: "Бюджет меняется у кампании или группы." };
  if (o.budgetDailyCents == null && o.budgetLifetimeCents != null) return { ok: false, reason: "У объекта бюджет на срок: меняется срок или сумма целиком, шаг в день недоступен." };
  if (o.level === "adset" && o.hasCboParent) return { ok: false, reason: "Бюджет задан на кампании (CBO): меняйте его там, а не в группе." };
  if (o.budgetDailyCents == null) return { ok: false, reason: "У объекта нет дневного бюджета." };
  const min = metaMinDailyCents(o.currency);
  const maxStep = opts.maxStepPct ?? 20;
  const cur = o.budgetDailyCents;
  const lo = Math.round(cur * (1 - maxStep / 100)), hi = Math.round(cur * (1 + maxStep / 100));
  let v = Math.round(requestedCents);
  const notes: string[] = [];
  if (v < lo) { v = lo; notes.push(`шаг не больше ${maxStep} %`); }
  if (v > hi) { v = hi; notes.push(`шаг не больше ${maxStep} %`); }
  if (v < min) { v = min; notes.push("минимум платформы"); }
  return { ok: true, cents: v, clamped: v !== Math.round(requestedCents), note: notes.length ? `Значение приведено: ${[...new Set(notes)].join(", ")}.` : null };
}
