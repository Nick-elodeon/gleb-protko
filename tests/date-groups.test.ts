import { describe, expect, it } from "vitest";
import { dayKey, dayLabel, groupByDay, monthLabel, monthRange } from "@/lib/ui/date-groups";

const now = new Date("2026-12-02T10:00:00Z");
describe("date groups", () => {
  it("Riga day boundary", () => {
    expect(dayKey("2026-11-30T22:30:00Z")).toBe("2026-12-01");
    expect(dayKey("2026-11-30T21:30:00Z")).toBe("2026-11-30");
  });
  it("labels", () => {
    expect(dayLabel("2026-12-02", now)).toBe("Сегодня");
    expect(dayLabel("2026-12-01", now)).toBe("Вчера");
    expect(dayLabel("2026-12-03", now)).toBe("Завтра");
    expect(dayLabel("2026-11-28", now)).toBe("28 ноября, сб");
    expect(dayLabel("2025-11-28", now)).toBe("28 ноября 2025, пт");
    expect(monthLabel("2026-11", now)).toBe("Ноябрь");
    expect(monthLabel("2025-09", now)).toBe("Сентябрь 2025");
  });
  it("groups keep order and mark month breaks", () => {
    const g = groupByDay(["2026-12-02T08:00:00Z", "2026-12-02T07:00:00Z", "2026-11-30T10:00:00Z", "2026-10-01T10:00:00Z"], (x) => x);
    expect(g.map((x) => [x.day, x.items.length, x.newMonth])).toEqual([["2026-12-02", 2, true], ["2026-11-30", 1, true], ["2026-10-01", 1, true]]);
  });
  it("month range", () => {
    expect(monthRange("2026-02")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(monthRange("2026-13")).toBeNull();
  });
});
