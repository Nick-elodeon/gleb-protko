/** Round 6 (14.12): «Сделать как… Карусель» for a carousel; Threads ideas open «Лента Threads». Round 8: «Список идей» is gone (one plan view). */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { makeFormatsFor, IDEA_MAKE_FORMATS } from "@/lib/content/idea-menu";
import { MAKE_AS } from "@/lib/content/cal/links";
import { threadsHref } from "@/lib/content/threads-href";
import { t } from "@/i18n";

describe("«Сделать как…» leaves out the idea's own format", () => {
  it("a carousel idea is not offered «Карусель»; a photo idea not «Фото»", () => {
    expect(makeFormatsFor(IDEA_MAKE_FORMATS, "carousel")).toEqual(["reel", "post", "story", "threads"]);
    expect(makeFormatsFor(MAKE_AS, "photo")).toEqual(["reel", "carousel", "story", "threads"]);
    expect(makeFormatsFor(MAKE_AS, null)).toEqual([...MAKE_AS]);
  });
  it("the plan window and the calendar «⋯» both use it", () => {
    expect(readFileSync("src/app/(app)/content/plan/idea-dialog.tsx", "utf8")).toMatch(/makeFormatsFor\(IDEA_MAKE_FORMATS, it\.format\)/);
    const cal = readFileSync("src/components/content/cal/entry-menu.tsx", "utf8");
    expect(cal).not.toMatch(/\{MAKE_AS\.map/);
    expect(cal.match(/makeFormatsFor\(MAKE_AS, entry\.format\)/g)?.length).toBe(2);
  });
});

describe("Threads ideas", () => {
  it("a Threads idea opens «Лента Threads» on its week (the idea window)", () => {
    expect(t("content.planList.openThreads")).toBe("Открыть в Ленте Threads");
    expect(threadsHref("2026-12-16")).toBe("/content/threads?w=2026-12-16");
    expect(threadsHref(null)).toBe("/content/threads");
    expect(readFileSync("src/app/(app)/content/plan/idea-dialog.tsx", "utf8")).toMatch(/href=\{threadsHref\(date\)\}/);
  });
  it("round 8: the list view is gone", () => {
    expect(() => readFileSync("src/app/(app)/content/plan/plan-list.tsx", "utf8")).toThrow();
  });
});
