import { describe, expect, it } from "vitest";
import { isPublishedImport } from "@/lib/pool/published-import";

describe("published Instagram imports", () => {
  it("are recognised by the import note", () => {
    expect(isPublishedImport("Из Instagram: опубликовано 2026-11-18, слайд 2, лайков 18. https://www.instagram.com/p/x/")).toBe(true);
    expect(isPublishedImport("Из Instagram (опубликовано 2026-11-18, Reels, ♥ 3)")).toBe(true);
    expect(isPublishedImport("снято на объекте")).toBe(false);
    expect(isPublishedImport(null)).toBe(false);
  });
});
