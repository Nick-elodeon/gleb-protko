/** Round 6 (14.12): «Текст у самого края — бегущая строка» → an actionable line naming the element and the slide. */
import { describe, it, expect } from "vitest";
import { issueText } from "@/lib/content/editor/element-name";

describe("check lines a person can act on", () => {
  it("SAFE_ZONE names the element, the slide and what to do", () => {
    expect(issueText({ code: "SAFE_ZONE", label: "Текст у самого края", detail: "deco-opt-ticker-t", slide: 2 })).toBe("Бегущая строка почти у края слайда 2 — сдвиньте ближе к центру.");
    expect(issueText({ code: "SAFE_ZONE", label: "Текст у самого края", detail: "", slide: 3 })).toBe("Текст почти у края слайда 3 — сдвиньте ближе к центру.");
    expect(issueText({ code: "SAFE_ZONE", label: "x", detail: "deco-opt-ticker-t", slide: null })).toBe("Бегущая строка почти у края слайда — сдвиньте ближе к центру.");
  });
  it("other checks keep «label (Слайд N) — element»", () => {
    expect(issueText({ code: "MIN_FONT", label: "Слишком мелкий шрифт", detail: "plate-h1", slide: 1 }, { withSlide: true })).toMatch(/^Слишком мелкий шрифт \(.*1\) — /);
  });
});
