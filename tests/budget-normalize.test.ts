/** 13 P2-4: budgets: where they live (CBO / ABO / lifetime), platform minimums, micros step, a «−20 %» that falls under the minimum. */
import { describe, it, expect } from "vitest";
import { useTestEnv } from "./setup-db";
useTestEnv();
import { centsToMicros, GOOGLE_MICROS_STEP, lifetimeAsDaily, metaBudgetInfo, metaMinDailyCents, microsToCents, normalizeGoogleMicros, normalizeMetaBudgetChange } from "@/lib/ads/budget";
import { isZeroDecimal } from "@/lib/ads/providers/meta";

describe("where the budget lives", () => {
  it("campaign with its own budget is CBO; without it the budgets are on the ad sets (ABO)", () => {
    expect(metaBudgetInfo("campaign", { daily_budget: "2000" })).toEqual({ resource: "campaign", kind: "daily", dailyCents: 2000, lifetimeCents: null });
    expect(metaBudgetInfo("campaign", {})).toEqual({ resource: "none", kind: "none", dailyCents: null, lifetimeCents: null });
    expect(metaBudgetInfo("adset", { daily_budget: "1500" })).toMatchObject({ resource: "adset", dailyCents: 1500 });
    expect(metaBudgetInfo("adset", { daily_budget: "0", lifetime_budget: "0" }).resource).toBe("none");
  });
  it("lifetime budget is its own kind; a zero-decimal currency is scaled to 1/100", () => {
    expect(metaBudgetInfo("campaign", { lifetime_budget: "50000" })).toMatchObject({ kind: "lifetime", lifetimeCents: 50000, dailyCents: null });
    expect(metaBudgetInfo("adset", { daily_budget: "1000" }, true).dailyCents).toBe(100000);
    expect(isZeroDecimal("jpy")).toBe(true);
    expect(isZeroDecimal("EUR")).toBe(false);
  });
  it("a lifetime budget as «per day»: what is left over the days left, at least one day", () => {
    const now = new Date("2026-11-10T00:00:00Z");
    expect(lifetimeAsDaily(50000, 20000, "2026-11-20T00:00:00Z", now)).toBe(3000);
    expect(lifetimeAsDaily(50000, 60000, "2026-11-20T00:00:00Z", now)).toBe(0);
    expect(lifetimeAsDaily(5000, 0, null, now)).toBe(5000);
  });
});

describe("Meta change normalisation", () => {
  const camp = { level: "campaign" as const, budgetResource: "campaign", budgetDailyCents: 2000, budgetLifetimeCents: null, currency: "EUR" };
  it("a step is at most ±20 %", () => {
    expect(normalizeMetaBudgetChange(camp, 2400)).toMatchObject({ ok: true, cents: 2400, clamped: false, note: null });
    expect(normalizeMetaBudgetChange(camp, 5000)).toMatchObject({ ok: true, cents: 2400, clamped: true });
    expect(normalizeMetaBudgetChange(camp, 1000)).toMatchObject({ ok: true, cents: 1600, clamped: true });
  });
  it("«−20 %» under the platform minimum is lifted to the minimum BEFORE the platform rejects it", () => {
    const r = normalizeMetaBudgetChange({ ...camp, budgetDailyCents: 110 }, 88);
    expect(r).toMatchObject({ ok: true, cents: 100, clamped: true });
    expect(metaMinDailyCents("EUR")).toBe(100);
    expect(metaMinDailyCents("PLN")).toBeGreaterThan(100);
    expect(metaMinDailyCents("XXX")).toBe(100);
  });
  it("refuses: lifetime budget, ad set under a CBO campaign, an ad, no budget", () => {
    expect(normalizeMetaBudgetChange({ ...camp, budgetDailyCents: null, budgetLifetimeCents: 50000 }, 2000)).toMatchObject({ ok: false });
    expect(normalizeMetaBudgetChange({ level: "adset", budgetResource: "none", budgetDailyCents: null, budgetLifetimeCents: null, currency: "EUR", hasCboParent: true }, 2000)).toMatchObject({ ok: false });
    expect(normalizeMetaBudgetChange({ level: "ad" as never, budgetResource: "none", budgetDailyCents: null, budgetLifetimeCents: null, currency: "EUR" }, 2000)).toMatchObject({ ok: false });
    expect(normalizeMetaBudgetChange({ level: "adset", budgetResource: "adset", budgetDailyCents: null, budgetLifetimeCents: null, currency: "EUR" }, 2000)).toMatchObject({ ok: false });
  });
});

describe("Google micros", () => {
  it("amount_micros is a multiple of 10 000 for EUR", () => {
    expect(GOOGLE_MICROS_STEP).toBe(10_000);
    expect(centsToMicros(1234)).toBe(12_340_000);
    expect(microsToCents(12_340_000)).toBe(1234);
    expect(normalizeGoogleMicros(12_345_678)).toEqual({ micros: 12_350_000, changed: true });
    expect(normalizeGoogleMicros(12_340_000)).toEqual({ micros: 12_340_000, changed: false });
  });
});
