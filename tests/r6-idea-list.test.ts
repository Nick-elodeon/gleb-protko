/** Round 6 (14.12): «Список идей» — «1 готовы купить», Threads ideas without an action, «Сделать как… Карусель» for a carousel. */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { makeFormatsFor, IDEA_MAKE_FORMATS } from "@/lib/content/idea-menu";
import { MAKE_AS } from "@/lib/content/cal/links";
import { threadsHref } from "@/app/(app)/content/plan/plan-list";
import { t } from "@/i18n";

describe("«Сделать как…» leaves out the idea's own format", () => {
  it("a carousel idea is not offered «Карусель»; a photo idea not «Фото»", () => {
    expect(makeFormatsFor(IDEA_MAKE_FORMATS, "carousel")).toEqual(["reel", "post", "story", "threads"]);
    expect(makeFormatsFor(MAKE_AS, "photo")).toEqual(["reel", "carousel", "story", "threads"]);
    expect(makeFormatsFor(MAKE_AS, null)).toEqual([...MAKE_AS]);
  });
  it("the plan window and the calendar «⋯» both use it", () => {
    expect(readFileSync("src/app/(app)/content/plan/plan-board.tsx", "utf8")).toMatch(/makeFormatsFor\(IDEA_MAKE_FORMATS, it\.format\)/);
    const cal = readFileSync("src/components/content/cal/entry-menu.tsx", "utf8");
    expect(cal).not.toMatch(/\{MAKE_AS\.map/);
    expect(cal.match(/makeFormatsFor\(MAKE_AS, entry\.format\)/g)?.length).toBe(2);
  });
});

describe("the list", () => {
  it("«Готовы купить: 1» — the label first, never «1 готовы купить»", () => {
    expect(t("content.planList.sumDecisionLabel")).toBe("Готовы купить");
    const src = readFileSync("src/app/(app)/content/plan/plan-list.tsx", "utf8");
    expect(src).toMatch(/sumDecisionLabel"\)\}: <strong/);
  });
  it("a Threads idea opens «Лента Threads» on its week", () => {
    expect(t("content.planList.openThreads")).toBe("Открыть в Ленте Threads");
    expect(threadsHref("2026-12-16")).toBe("/content/threads?w=2026-12-16");
    expect(threadsHref(null)).toBe("/content/threads");
    expect(readFileSync("src/app/(app)/content/plan/plan-list.tsx", "utf8")).toMatch(/it\.threads && <Link[^>]*href=\{threadsHref\(it\.date\)\}/);
  });
});
