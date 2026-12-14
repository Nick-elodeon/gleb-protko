/** Round 6 (14.12): «Лента Threads» — «По ритму недели — 5 постов, сейчас готово 7», «Постов: 7» vs the plan's «5 для Threads». */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { threadsWeekCount } from "@/lib/content/wp4/threads-state";
import { t } from "@/i18n";

const week = [...Array.from({ length: 5 }, () => ({ fromPlan: true })), { fromPlan: false }, { fromPlan: false }];

describe("Threads week counts name the plan's posts and the own ones", () => {
  it("5 from the plan + 2 own = 7", () => {
    expect(threadsWeekCount(week)).toEqual({ total: 7, fromPlan: 5, own: 2, split: true });
    expect(threadsWeekCount(week.slice(0, 5)).split).toBe(false);
    expect(threadsWeekCount([]).total).toBe(0);
  });
  it("the header line and the summary say the same split", () => {
    expect(t("content.wp4.threads.weekLineSplit", { slots: 5, n: 7, plan: 5, own: 2 })).toBe("По ритму недели — 5 постов. Сейчас 7: 5 из плана + 2 своих. Ничего не уходит в Threads без вашего решения.");
    expect(t("content.wp4.threads.summarySplit", { n: 7, plan: 5, own: 2 })).toBe("Постов: 7 (5 из плана + 2 своих)");
    expect(t("content.wp4.threads.summarySplit", { n: 6, plan: 5, own: 1 })).toBe("Постов: 6 (5 из плана + 1 свой)");
  });
  it("the page uses the one count for both lines", () => {
    const src = readFileSync("src/app/(app)/content/threads/threads-view.tsx", "utf8");
    expect(src).toMatch(/threadsWeekCount\(posts\)/);
    expect(src).not.toMatch(/`Постов: \$\{posts\.length\}/);
  });
});
