/** Stage 2 «Повторять»: the dates a series makes (pure, the browser and the server share it). */
import { describe, it, expect } from "vitest";
import { expandSeries, seriesProblem, wallToInstant, instantToWall, defaultRule, occurrenceMoments, isoWeekday, SERIES_MAX_POSTS, type SeriesSpec } from "@/lib/content/series/rule";

const rule = (over: Partial<Extract<SeriesSpec, { mode: "rule" }>["rule"]> = {}, exdates?: string[]): SeriesSpec =>
  ({ mode: "rule", rule: { freq: "weekly", interval: 1, byWeekday: [1], time: "08:00", startDate: "2026-12-14", untilDate: "2027-01-31", ...over }, exdates });
const days = (spec: SeriesSpec) => expandSeries(spec).map((o) => o.date);

describe("rule expansion", () => {
  it("weekly on Monday and Wednesday until 31 Jan (inclusive)", () => {
    const d = days(rule({ byWeekday: [1, 3] }));
    expect(d[0]).toBe("2026-12-14");
    expect(d).toContain("2026-12-16");
    expect(d.every((x) => [1, 3].includes(isoWeekday(x)))).toBe(true);
    expect(d.length).toBe(14);
    expect(d[d.length - 1]).toBe("2027-01-27");
  });
  it("the until day itself is included", () => {
    const d = days(rule({ byWeekday: [7], startDate: "2027-01-01", untilDate: "2027-01-31" }));
    expect(d).toEqual(["2027-01-03", "2027-01-10", "2027-01-17", "2027-01-24", "2027-01-31"]);
  });
  it("every Monday at 08:00 until 31 Jan: 7 stories", () => {
    expect(days(rule())).toEqual(["2026-12-14", "2026-12-21", "2026-12-28", "2027-01-04", "2027-01-11", "2027-01-18", "2027-01-25"]);
  });
  it("every second week counts from the week of the first day", () => {
    expect(days(rule({ interval: 2, byWeekday: [1, 5], untilDate: "2027-01-10" }))).toEqual(["2026-12-14", "2026-12-18", "2026-12-28", "2027-01-01"]);
  });
  it("daily and every other day", () => {
    expect(days(rule({ freq: "daily", untilDate: "2026-12-18" }))).toEqual(["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"]);
    expect(days(rule({ freq: "daily", interval: 2, untilDate: "2026-12-20" }))).toEqual(["2026-12-14", "2026-12-16", "2026-12-18", "2026-12-20"]);
  });
  it("weekdays skip Saturday and Sunday", () => {
    expect(days(rule({ freq: "weekdays", startDate: "2026-12-17", untilDate: "2026-12-23" }))).toEqual(["2026-12-17", "2026-12-18", "2026-12-21", "2026-12-22", "2026-12-23"]);
  });
  it("removed days (exdates) are skipped", () => {
    expect(days(rule({}, ["2026-12-28", "2027-01-04"]))).toEqual(["2026-12-14", "2026-12-21", "2027-01-11", "2027-01-18", "2027-01-25"]);
  });
  it("explicit dates: sorted, unique, per-day time", () => {
    const o = expandSeries({ mode: "dates", dates: ["2027-01-05", "2026-12-20", "2027-01-05"], time: "09:00", times: { "2027-01-05": "18:30" } });
    expect(o).toEqual([{ date: "2026-12-20", time: "09:00" }, { date: "2027-01-05", time: "18:30" }]);
  });
  it("problems: no end before start, at most 6 months and 200 posts, a weekday is needed", () => {
    expect(seriesProblem(rule())).toBeNull();
    expect(seriesProblem(rule({ untilDate: "2026-12-01" }))).toBe("untilBeforeStart");
    expect(seriesProblem(rule({ untilDate: "2027-07-30" }))).toBe("tooLong");
    expect(seriesProblem(rule({ byWeekday: [] }))).toBe("noWeekdays");
    expect(seriesProblem(rule({ time: "8:00" }))).toBe("badTime");
    expect(seriesProblem(rule({ interval: 3 }))).toBe("badInterval");
    expect(seriesProblem({ mode: "dates", dates: [], time: "08:00" })).toBe("noDates");
    expect(seriesProblem({ mode: "dates", dates: Array.from({ length: 201 }, (_, i) => `2027-01-${String((i % 28) + 1).padStart(2, "0")}`), time: "08:00" })).toBeNull();
    expect(expandSeries(rule({ freq: "daily", untilDate: "2027-06-14" })).length).toBeLessThanOrEqual(SERIES_MAX_POSTS);
  });
  it("defaultRule: the weekday and time of the first moment, until four weeks later", () => {
    const r = defaultRule(new Date("2026-12-21T06:00:00Z"));
    expect(r).toEqual({ freq: "weekly", interval: 1, byWeekday: [1], time: "08:00", startDate: "2026-12-21", untilDate: "2027-01-18" });
  });
});

describe("Europe/Riga DST", () => {
  it("08:00 stays 08:00 across 2027-03-28 (winter +2 → summer +3)", () => {
    const o = occurrenceMoments(rule({ freq: "daily", startDate: "2027-03-27", untilDate: "2027-03-29" }));
    expect(o.map((x) => x.at.toISOString())).toEqual(["2027-03-27T06:00:00.000Z", "2027-03-28T05:00:00.000Z", "2027-03-29T05:00:00.000Z"]);
    expect(o.every((x) => instantToWall(x.at).time === "08:00")).toBe(true);
  });
  it("08:00 stays 08:00 across 2027-10-31 (summer +3 → winter +2)", () => {
    const o = occurrenceMoments(rule({ freq: "daily", startDate: "2027-10-30", untilDate: "2027-11-01" }));
    expect(o.map((x) => x.at.toISOString())).toEqual(["2027-10-30T05:00:00.000Z", "2027-10-31T06:00:00.000Z", "2027-11-01T06:00:00.000Z"]);
  });
  it("a wall time in the spring gap moves forward; an ambiguous autumn time takes the first moment", () => {
    const gap = wallToInstant("2027-03-28", "03:30");
    expect(instantToWall(gap)).toEqual({ date: "2027-03-28", time: "04:30" });
    expect(wallToInstant("2027-10-31", "03:30").toISOString()).toBe("2027-10-31T00:30:00.000Z");
  });
  it("weekly Sunday series over both switches keeps its wall time", () => {
    const o = occurrenceMoments(rule({ byWeekday: [7], startDate: "2027-03-21", untilDate: "2027-04-04", time: "19:15" }));
    expect(o.map((x) => instantToWall(x.at).time)).toEqual(["19:15", "19:15", "19:15"]);
    expect(o[0].at.toISOString()).toBe("2027-03-21T17:15:00.000Z");
    expect(o[1].at.toISOString()).toBe("2027-03-28T16:15:00.000Z");
  });
});
