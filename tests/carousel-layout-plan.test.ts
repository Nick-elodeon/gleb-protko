import { describe, it, expect } from "vitest";
import { planSources, designFriendly, type PlanSlide } from "@/lib/content/carousel/layout-plan";

const S = (role: string, headline = "Заголовок слайда", body = "Коротко о главном"): PlanSlide => ({ role, headline, body });
const seven = [S("hook"), S("problem"), S("benefit"), S("benefit", "3 причины", "один\nдва\nтри"), S("use-case"), S("comparison", "До и после"), S("cta", "Приходите", "")];
const photos = (p: ReturnType<typeof planSources>) => p.map((x, i) => (x.source === "photo" ? i : -1)).filter((i) => i >= 0);

describe("layout planning", () => {
  it("every slide has a photo when there are enough photos (in the picked order)", () => {
    const p = planSources(seven, 7, true);
    expect(p.map((x) => x.photo)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(planSources(seven, 9, false).every((x) => x.source === "photo")).toBe(true);
  });
  it("3 photos of 7: the cover has the first one, the others are spread (not at the start), not next to each other, not on list / comparison / CTA slides", () => {
    const p = planSources(seven, 3, true);
    const at = photos(p);
    expect(at.length).toBe(3);
    expect(at[0]).toBe(0);
    expect(p[0]!.photo).toBe(0);
    expect(at[1]! - at[0]!).toBeGreaterThan(1); expect(at[2]! - at[1]!).toBeGreaterThan(1);
    expect(at.some((i) => designFriendly(seven[i]!, i))).toBe(false);
    expect(at).not.toEqual([0, 1, 2]);
    expect(at[2]).toBeGreaterThanOrEqual(4);
    // slides without a photo: design for number / list / comparison / CTA, a generated picture for the others
    expect(p[3]!.source).toBe("design"); expect(p[5]!.source).toBe("design"); expect(p[6]!.source).toBe("design");
    p.forEach((x, i) => { if (!at.includes(i) && !designFriendly(seven[i]!, i)) expect(x.source).toBe("ai"); });
  });
  it("generation unavailable: no ai slides, everything else is design", () => {
    const p = planSources(seven, 3, false);
    expect(p.some((x) => x.source === "ai")).toBe(false);
    expect(photos(p).length).toBe(3);
  });
  it("one photo goes to the cover; a run of three design slides gets a picture in the middle", () => {
    const flat = [S("hook"), S("cta", "Звоните", ""), S("comparison", "A или B"), S("comparison", "C или D"), S("comparison", "E или F"), S("cta", "Пишите", "")];
    const p = planSources(flat, 1, true);
    expect(photos(p)).toEqual([0]);
    expect(p.filter((x) => x.source === "ai").length).toBeGreaterThanOrEqual(1);
    expect(p[5]!.source).toBe("design");
  });
  it("photos are never on the same slide twice and photo indexes are 0..p-1", () => {
    for (const n of [4, 5, 6, 8, 10]) for (const pc of [1, 2, 3]) {
      const sl = Array.from({ length: n }, (_, i) => S(i === 0 ? "hook" : i === n - 1 ? "cta" : "benefit"));
      const at = planSources(sl, pc, true).filter((x) => x.source === "photo").map((x) => x.photo);
      expect(at).toEqual(Array.from({ length: Math.min(pc, n) }, (_, k) => k));
    }
  });
});
