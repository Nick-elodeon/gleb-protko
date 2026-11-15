/** 3B: the code's verdict (threshold + beta-binomial, min days / min n), never before the minimum. Pure functions. */
import { describe, it, expect } from "vitest";
import { betaCdf, computeVerdict, probShare, aggregate, collapseDays, plural, type VerdictInput, type VerdictMetric } from "@/lib/lab/verdict";

const first: VerdictMetric = { key: "polar.first_visits", label: "Первые визиты", unit: "count", direction: "up", agg: "sum", min_n: 10, min_days: 14 };
const noShow: VerdictMetric = { key: "polar.no_show_rate", label: "Доля неявок", unit: "ratio", direction: "down", agg: "ratio", min_n: 30, min_days: 14 };

const day = (i: number) => new Date(Date.UTC(2026, 10, 1 + i)).toISOString().slice(0, 10);
const days = (count: number, perDay: number, from = 0) => Array.from({ length: count }, (_, i) => ({ day: day(from + i), value: perDay, source: "auto" as const }));

const base = (over: Partial<VerdictInput>): VerdictInput => ({
  metric: first, baseline: 4, successRule: { op: "gte", value: 6 }, stopRule: { op: "lt", value: 5 }, durationDays: 14,
  startedDay: day(0), today: day(14), rows: [], ...over,
});

describe("beta-binomial", () => {
  it("regularised incomplete beta matches known values", () => {
    expect(betaCdf(0.5, 1, 1)).toBeCloseTo(0.5, 8);
    expect(betaCdf(0.5, 2, 2)).toBeCloseTo(0.5, 8);
    expect(betaCdf(0.25, 2, 5)).toBeCloseTo(0.4660, 3);
    expect(betaCdf(0, 3, 3)).toBe(0);
    expect(betaCdf(1, 3, 3)).toBe(1);
  });
  it("P(share ≥ θ) grows with the evidence", () => {
    const few = probShare(6, 10, "gte", 0.4);
    const many = probShare(60, 100, "gte", 0.4);
    expect(few).toBeGreaterThan(0.5);
    expect(many).toBeGreaterThan(few);
    expect(probShare(10, 100, "gte", 0.4)).toBeLessThan(0.01);
    expect(probShare(10, 100, "lte", 0.2)).toBeGreaterThan(0.99);
  });
});

describe("verdict before the minimum is impossible", () => {
  it("no rows yet, early: «Пока неясно — нужно ещё 14 дней»", () => {
    const v = computeVerdict(base({ today: day(2) }));
    expect(v.verdict).toBe("unclear");
    expect(v.headline).toBe("Пока неясно — нужно ещё 14 дней");
    expect(v.need).toMatchObject({ days: 14, extend: false });
  });
  it("great numbers on day 5 still say «Пока неясно», with the exact days left", () => {
    const v = computeVerdict(base({ today: day(5), rows: days(5, 3) })); // 21/week
    expect(v.verdict).toBe("unclear");
    expect(v.reason).toBe("нужно ещё 9 дней");
    expect(v.trust).toBe("low");
  });
  it("enough days but too few observations: waits for observations, names them", () => {
    const v = computeVerdict(base({ today: day(14), rows: days(14, 0.5) })); // 7 visits < 10
    expect(v.verdict).toBe("unclear");
    expect(v.reason).toBe("нужно ещё 3 наблюдения");
  });
  it("catastrophic numbers before the minimum are also «Пока неясно»", () => {
    const v = computeVerdict(base({ today: day(6), rows: days(6, 0) }));
    expect(v.verdict).toBe("unclear");
  });
  it("a ratio needs its n as well", () => {
    const rows = days(14, 0.1).map((r) => ({ ...r, n: 1 })); // 14 observations < 30
    const v = computeVerdict(base({ metric: noShow, successRule: { op: "lte", value: 0.1 }, stopRule: { op: "gt", value: 0.2 }, rows }));
    expect(v.verdict).toBe("unclear");
    expect(v.reason).toMatch(/нужно ещё 16 наблюдений/);
  });
});

describe("verdict after the minimum", () => {
  it("meets the rule written before the start: «Работает»", () => {
    const v = computeVerdict(base({ rows: days(14, 1) })); // 7/week, 14 visits
    expect(v.verdict).toBe("works");
    expect(v.word).toBe("Работает");
    expect(v.nowText).toBe("7 в неделю");
    expect(v.wasText).toBe("4 в неделю");
    expect(v.trust).toBe("ok");
  });
  it("below the stop line: «Не работает»", () => {
    const v = computeVerdict(base({ rows: days(14, 0.5) })); // 3.5/week; 7 visits... need n ≥ 10
    expect(v.verdict).toBe("unclear"); // not enough observations yet
    const v2 = computeVerdict(base({ metric: { ...first, min_n: 5 }, rows: days(14, 0.5) }));
    expect(v2.verdict).toBe("doesnt");
    expect(v2.word).toBe("Не работает");
  });
  it("between success and stop at the end of the term: extend by 7 days", () => {
    const v = computeVerdict(base({ rows: days(14, 0.8), finished: true })); // 5.6/week
    expect(v.verdict).toBe("unclear");
    expect(v.need).toEqual({ days: 7, n: 0, extend: true });
    expect(v.reason).toMatch(/Продлить ещё на 7 дней/);
  });
  it("between the lines before the end of the term: wait the rest of the term", () => {
    const v = computeVerdict(base({ durationDays: 28, today: day(14), rows: days(14, 0.8) }));
    expect(v.verdict).toBe("unclear");
    expect(v.need).toMatchObject({ days: 14, extend: false });
  });
  it("down-metrics read the other way (no-show rate ≤ 10 %)", () => {
    const rows = days(14, 0.03).map((r) => ({ ...r, n: 4 })); // 56 visits, 3 % no-shows
    const v = computeVerdict(base({ metric: noShow, baseline: 0.18, successRule: { op: "lte", value: 0.1 }, stopRule: { op: "gt", value: 0.2 }, rows }));
    expect(v.verdict).toBe("works");
    expect(v.nowText).toBe("3 %");
    expect(v.wasText).toBe("18 %");
    expect(v.p).toBeGreaterThanOrEqual(0.9);
  });
  it("a share that is probably but not surely better stays «Пока неясно» (beta-binomial)", () => {
    const rows = days(14, 0.09).map((r) => ({ ...r, n: 3 })); // 42 obs, 9 % ≈ borderline vs 10 %
    const v = computeVerdict(base({ metric: noShow, successRule: { op: "lte", value: 0.1 }, stopRule: { op: "gt", value: 0.2 }, rows, finished: true }));
    expect(v.verdict).toBe("unclear");
    expect(v.p).toBeLessThan(0.9);
  });
  it("excluded days do not count, and a hand-typed number replaces the automatic one for the same day", () => {
    const rows = days(14, 1).map((r, i) => (i === 0 ? { ...r, excluded: true } : r));
    expect(collapseDays(rows)).toHaveLength(13);
    const a = aggregate(first, [{ day: day(0), value: 1, source: "auto" }, { day: day(0), value: 5, source: "manual" }]);
    expect(a).toMatchObject({ days: 1, nObs: 5 });
  });
  it("no data at all at the end of the term: «Данные не пришли»", () => {
    const v = computeVerdict(base({ today: day(15), rows: [] }));
    expect(v.verdict).toBe("no_data");
    expect(v.word).toBe("Данные не пришли");
  });
  it("without a rule it never says works", () => {
    const v = computeVerdict(base({ successRule: null, rows: days(14, 1) }));
    expect(v.verdict).toBe("unclear");
  });
});

describe("words", () => {
  it("plural", () => {
    expect(plural(1, ["день", "дня", "дней"])).toBe("день");
    expect(plural(3, ["день", "дня", "дней"])).toBe("дня");
    expect(plural(11, ["день", "дня", "дней"])).toBe("дней");
    expect(plural(21, ["день", "дня", "дней"])).toBe("день");
  });
});
