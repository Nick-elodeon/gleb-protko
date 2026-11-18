/** M1-8: pacing of the month budget: plan to date with day weights, forecast, status, boundaries. Pure. */
import { describe, it, expect } from "vitest";
import { pacing, monthDays, PACE_TOLERANCE, PRELIMINARY_DAYS } from "@/lib/marketing/pacing";

const M = "2026-11"; // 30 days; 1 Nov 2026 is a Sunday
const P = (today: string, spent: number, budget: number | null = 90_000, weights?: number[]) => pacing({ month: M, today, budgetCents: budget, spentCents: spent, weights });

describe("calendar", () => {
  it("monthDays: 30 for November, 29 for Feb 2028, 28 for Feb 2026", () => {
    expect(monthDays("2026-11")).toHaveLength(30); expect(monthDays("2028-02")).toHaveLength(29); expect(monthDays("2026-02")).toHaveLength(28);
    expect(monthDays("2026-11")[0]).toBe("2026-11-01");
  });
});

describe("plan to date", () => {
  it("flat weights: 10 days elapsed of 30 → a third of the budget", () => {
    const p = P("2026-11-11", 30_000);
    expect(p.elapsedDays).toBe(10);
    expect(p.planToDateCents).toBe(30_000);
    expect(p.status).toBe("on_track");
    expect(p.forecastCents).toBe(90_000);
    expect(p.deltaCents).toBe(0);
  });
  it("today is not counted: on the 1st nothing has elapsed", () => {
    const p = P("2026-11-01", 0);
    expect(p.elapsedDays).toBe(0); expect(p.status).toBe("no_data"); expect(p.forecastCents).toBeNull();
  });
  it("weekend-heavy weights move the plan: the first Sunday (1 Nov) weighs 3", () => {
    const w = [1, 1, 1, 1, 1, 2, 3]; // Mon..Sun
    const p = P("2026-11-02", 3_000, 90_000, w); // only 1 Nov (Sunday) elapsed
    const total = monthDays(M).reduce((a, d) => a + w[(new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7], 0);
    expect(p.planShare).toBeCloseTo(3 / total, 10);
    expect(p.planToDateCents).toBe(Math.round(90_000 * 3 / total));
  });
  it("invalid weights fall back to flat", () => {
    expect(P("2026-11-11", 0, 90_000, [0, 0, 0, 0, 0, 0, 0]).planShare).toBeCloseTo(10 / 30, 10);
    expect(P("2026-11-11", 0, 90_000, [1, 2]).planShare).toBeCloseTo(10 / 30, 10);
    expect(P("2026-11-11", 0, 90_000, [1, 1, 1, 1, 1, 1, -1]).planShare).toBeCloseTo(10 / 30, 10);
  });
});

describe("status boundaries (tolerance 15 %)", () => {
  const plan = 30_000; // 10 days of 90 000
  it("exactly +15 % is still on track; one cent above is «ahead»", () => {
    expect(P("2026-11-11", Math.round(plan * (1 + PACE_TOLERANCE))).status).toBe("on_track");
    expect(P("2026-11-11", Math.round(plan * (1 + PACE_TOLERANCE)) + 1).status).toBe("ahead");
  });
  it("exactly −15 % is on track; one cent below is «behind»", () => {
    expect(P("2026-11-11", Math.round(plan * (1 - PACE_TOLERANCE))).status).toBe("on_track");
    expect(P("2026-11-11", Math.round(plan * (1 - PACE_TOLERANCE)) - 1).status).toBe("behind");
  });
  it("ahead up to +30 % of the plan; beyond it, or with the budget already spent, it is an overrun", () => {
    expect(P("2026-11-11", Math.round(plan * 1.3)).status).toBe("ahead");
    const p = P("2026-11-11", Math.round(plan * 1.3) + 1);
    expect(p.status).toBe("over_budget");
    const big = P("2026-11-11", 40_000); // forecast 120 000 = 133 % of the budget
    expect(big.status).toBe("over_budget"); expect(big.forecastCents).toBe(120_000); expect(big.text).toMatch(/1\s200\s€ при бюджете 900\s€/);
    expect(P("2026-11-29", 90_001).status).toBe("over_budget"); // already spent more than the whole budget
    expect(P("2026-11-29", 90_000).status).not.toBe("over_budget");
  });
  it("the forecast is preliminary before 5 days and says so", () => {
    expect(P("2026-11-05", 12_000).preliminary).toBe(true);
    expect(P("2026-11-05", 12_000).text).toMatch(/предварительный/);
    expect(P(`2026-11-0${PRELIMINARY_DAYS + 1}`, 15_000).preliminary).toBe(false);
  });
});

describe("no plan, other months", () => {
  it("without a budget: no_plan, nothing invented", () => {
    const p = P("2026-11-11", 5_000, null);
    expect(p).toMatchObject({ status: "no_plan", planToDateCents: null, forecastCents: null, budgetCents: null });
  });
  it("a past month is complete: the plan to date is the whole budget", () => {
    const p = pacing({ month: "2026-10", today: "2026-11-11", budgetCents: 90_000, spentCents: 90_000 });
    expect(p.elapsedDays).toBe(31); expect(p.planToDateCents).toBe(90_000); expect(p.status).toBe("on_track");
  });
  it("a future month has no data", () => {
    expect(pacing({ month: "2026-12", today: "2026-11-11", budgetCents: 90_000, spentCents: 0 }).status).toBe("no_data");
  });
  it("zero spending late in the month is «behind»", () => {
    expect(P("2026-11-21", 0).status).toBe("behind");
  });
});
