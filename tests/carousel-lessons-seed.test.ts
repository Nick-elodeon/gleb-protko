import { describe, it, expect } from "vitest";
import { SEED_LESSONS, withSeedLessons } from "@/lib/content/carousel/design-lessons-seed";

describe("starting design lessons", () => {
  it("are neutral: no client names, no Euroled rules", () => {
    const all = JSON.stringify(SEED_LESSONS).toLowerCase();
    expect(all).not.toMatch(/euroled|led spogu|āra apgaismojums/u);
    expect(SEED_LESSONS.length).toBeGreaterThanOrEqual(10);
  });
  it("owner-approved lessons come first and are never repeated by the seed", () => {
    const own = [{ id: "a", rule: SEED_LESSONS[0]!.rule.toUpperCase(), scope: "brand" }, { id: "b", rule: "Своё правило", scope: "brand" }];
    const out = withSeedLessons(own);
    expect(out.slice(0, 2).map((l) => l.id)).toEqual(["a", "b"]);
    expect(out.filter((l) => l.rule.toLowerCase() === SEED_LESSONS[0]!.rule.toLowerCase()).length).toBe(1);
    expect(out.length).toBe(2 + SEED_LESSONS.length - 1);
  });
  it("without approved lessons the seed is the base; the total is capped", () => {
    expect(withSeedLessons([]).length).toBe(SEED_LESSONS.length);
    expect(withSeedLessons(Array.from({ length: 15 }, (_, i) => ({ id: `${i}`, rule: `r${i}`, scope: "x" })), 20).length).toBe(20);
  });
});
