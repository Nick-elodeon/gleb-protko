/** M0-10 / critic P0-3: statistically sound thresholds (pure). */
import { describe, it, expect } from "vitest";
import { kForP, poissonZero, K_DEFAULT, mergeThresholds, overspendFor, completeWindow, zeroLeadsMeaningful, DEFAULT_THRESHOLDS, OVERSPEND_FLOOR } from "@/lib/ads/protect/thresholds";
import { evaluateLevel } from "@/lib/ads/protect/levels";
import { computeSignals, type SignalInput } from "@/lib/ads/protect/signals";

const hsDay = (o: Partial<SignalInput> = {}): SignalInput => ({
  platform: "google", clicks24: 22, spend24Cents: 1280, impressions24: 400, nightClicks24: 1, nightShareBase: 0.05, spendDayCents: 1280, hoursElapsed: 24, dailyBudgetCents: 1280,
  history: Array.from({ length: 14 }, (_, i) => ({ date: `2026-11-${String(i + 1).padStart(2, "0")}`, spendCents: 1280, clicks: 20, impressions: 380, invalidClicks: 1, leads: i % 2 })),
  leads24: 0, invalid24: 1, outsideGeoClicks: null, hits: null, active: true, ...o,
});

describe("Poisson k", () => {
  it("k for p < 5 % is 3", () => {
    expect(kForP(0.05)).toBe(3);
    expect(K_DEFAULT).toBe(3);
    expect(poissonZero(3)).toBeLessThan(0.05);
    expect(poissonZero(2.9)).toBeGreaterThan(0.05);
  });
  it("HomeStory 12,8 €/day at CPL 21 €: λ ≈ 0,6, P(0) ≈ 55 % — zero leads is an ordinary day", () => {
    expect(poissonZero(1280 / 2100)).toBeGreaterThan(0.5);
    expect(zeroLeadsMeaningful(1280, 2100)).toBe(false);
    expect(zeroLeadsMeaningful(6300, 2100)).toBe(true);
    expect(zeroLeadsMeaningful(9000, null)).toBe(false);
  });
});

describe("HS ordinary day (`13` P0-3 example)", () => {
  it("an ordinary day with 0 leads gives no «Тревога»", () => {
    const signals = computeSignals(hsDay());
    const r = evaluateLevel({ signals, clicksWindow: 22, spendWindowCents: 600, spendDayCents: 1280, spendForLeadsCents: 1280, dailyBudgetCents: 1280, cplTargetCents: 2100, leads: 0, trust: "business" });
    expect(["none", "attention"]).toContain(r.level);
    expect(r.zeroLeads).toBe("unknown"); // spend below k × CPL: «0» is not a sign
  });
  it("overspend 1,6× without other signs — nothing at all", () => {
    const signals = computeSignals(hsDay({ clicks24: 35, spendDayCents: Math.round(1280 * 1.6), spend24Cents: Math.round(1280 * 1.6) }));
    expect(signals.find((s) => s.code === "S9")!.on).toBe(false);
    const r = evaluateLevel({ signals, clicksWindow: 35, spendWindowCents: 900, spendDayCents: 2048, spendForLeadsCents: 2048, dailyBudgetCents: 1280, cplTargetCents: 2100, leads: 0, trust: "business" });
    expect(r.level).toBe("none");
  });
  it("overspend 2,1× alone is a sign but never a reason by itself", () => {
    const signals = computeSignals(hsDay({ clicks24: 45, spendDayCents: 2700, spend24Cents: 2700 }));
    expect(signals.find((s) => s.code === "S9")!.on).toBe(true);
    const r = evaluateLevel({ signals, clicksWindow: 45, spendWindowCents: 1200, spendDayCents: 2700, spendForLeadsCents: 2700, dailyBudgetCents: 1280, cplTargetCents: 2100, leads: 0, trust: "business" });
    expect(r.level).toBe("none");
  });
});

describe("bounds", () => {
  it("the owner cannot go below the platform floors, 20 clicks or k = 3", () => {
    const t = mergeThresholds({ overspendGoogle: 1.2, overspendMeta: 1.1, minClicks: 5, k: 1, ipTtlDays: 90, spikeX: "x" as unknown as number });
    expect(t.overspendGoogle).toBe(OVERSPEND_FLOOR.google);
    expect(t.overspendMeta).toBe(OVERSPEND_FLOOR.meta);
    expect(t.minClicks).toBe(20);
    expect(t.k).toBe(3);
    expect(t.ipTtlDays).toBe(30);
    expect(t.spikeX).toBe(DEFAULT_THRESHOLDS.spikeX);
    expect(overspendFor("google")).toBe(2);
    expect(overspendFor("meta")).toBe(1.75);
  });
  it("the window is the last COMPLETE hours with the platform delay", () => {
    const now = new Date("2026-11-18T14:37:00Z");
    expect(completeWindow(now, "google", 6)).toEqual({ from: new Date("2026-11-18T05:00:00Z"), to: new Date("2026-11-18T11:00:00Z") });
    expect(completeWindow(now, "meta", 6).to).toEqual(new Date("2026-11-18T13:00:00Z"));
  });
});
