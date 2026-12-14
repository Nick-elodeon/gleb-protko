/** WP-4 (audit 09.12): calendar buttons, one view row, language defaults, Threads run mark, Library «Видео», human errors, «+ Создать». */
import { describe, expect, it } from "vitest";
import { entryHref, mainHref, makeAsHref } from "@/lib/content/cal/links";
import { legacyPlanHref } from "@/lib/content/wp4/plan-view";
import { brandFirstLang, defaultLangFor, ideaLang } from "@/lib/content/wp4/plan-lang";
import { answerLost, genPhase, runSaved, weekSig } from "@/lib/content/wp4/threads-state";
import { reelGroupOf, reelGroups, settledText } from "@/app/(app)/content/library/library-types";
import { ApiError, errorMessage } from "@/lib/api-client";
import { CONTENT_TABS, CREATE_ACTIONS, CREATE_ACTIONS_V2, createAllowed } from "@/components/nav-config";
import { returnLabel } from "@/lib/ui/return-to";
import { VIEWS } from "@/components/content/cal/view-switch";
import type { CalendarEntry } from "@/lib/content/cal/types";

const idea = (format: CalendarEntry["format"], extra: Partial<CalendarEntry> = {}) =>
  ({ kind: "idea", state: "idea", format, brand: "polar", ideaId: "i-1", contentId: undefined, assetId: undefined, genre: undefined, threads: undefined, ...extra }) as unknown as CalendarEntry;

describe("P1-7: the calendar's main button does what it says", () => {
  it("«Сделать карусель» opens the one «Реализовать» screen of the idea with the format, not the plan window", () => {
    expect(mainHref(idea("carousel"), { canCreate: true })).toBe("/content/plan/realise/i-1?format=carousel");
    expect(mainHref(idea("reel"), { canCreate: true })).toBe("/content/plan/realise/i-1?format=reel");
    expect(mainHref(idea("story"), { canCreate: true })).toBe("/content/plan/realise/i-1?format=story");
  });
  it("a Threads idea opens the plan window with its Threads button; a viewer gets the read-only plan", () => {
    expect(mainHref(idea("threads"), { canCreate: true })).toBe(makeAsHref(idea("threads"), "threads", { canCreate: true }));
    expect(mainHref(idea("carousel"), { canCreate: false })).toBe(entryHref(idea("carousel"), { canCreate: false }));
  });
  it("a post opens its own page", () => {
    expect(mainHref({ ...idea("carousel"), kind: "material", contentId: "p-9" } as unknown as CalendarEntry, { canCreate: true })).toBe("/content/posts/p-9");
  });
});

describe("P1-14 → round 8: ONE plan view; the old addresses land on the calendar", () => {
  it("the removed views redirect to the calendar; the calendar's own address does not", () => {
    expect(legacyPlanHref({ view: "ideas" })).toBe("/content/plan");
    expect(legacyPlanHref({ pl: "list", pq: "sauna", pst: "ready" })).toBe("/content/plan");
    expect(legacyPlanHref({ view: "ideas", wk: "2026-12-21", g: "net" })).toBe("/content/plan?date=2026-12-21");
    expect(legacyPlanHref({ view: "ideas", idea: "abc" })).toBe("/content/plan?idea=abc");
    expect(legacyPlanHref({ run: "r1" }, { runFrom: "2026-12-14" })).toBe("/content/plan?date=2026-12-14#plan-proposals");
    expect(legacyPlanHref({ idea: "abc" }, { ideaDate: "2026-12-16" })).toBe("/content/plan?idea=abc&date=2026-12-16");
    expect(legacyPlanHref({ idea: "abc", date: "2026-12-16" }, { ideaDate: "2026-12-16" })).toBeNull();
    expect(legacyPlanHref({ view: "calendar", cview: "month" })).toBeNull();
    expect(legacyPlanHref({})).toBeNull();
    expect(legacyPlanHref({ wk: "<script>" })).toBe("/content/plan");
  });
  it("the calendar zoom has no second «Список»", () => {
    expect(VIEWS.map((v) => v.id)).toEqual(["day", "week", "month"]);
  });
});

describe("P1-15: the language follows the brand / the last pick, never a silent LV", () => {
  const brand = { polar: "lv", homestory: "ru" } as const;
  it("idea without a language → its brand", () => {
    expect(ideaLang({ language: null, business: "homestory" }, brand)).toBe("ru");
    expect(ideaLang({ language: "en", business: "homestory" }, brand)).toBe("en");
    expect(ideaLang({ language: null, business: "homestory" }, brand, "lv")).toBe("lv");
    expect(ideaLang({ language: null, business: "homestory" }, brand, "junk")).toBe("ru");
  });
  it("plan of the header business", () => {
    expect(defaultLangFor(["homestory"], brand)).toBe("ru");
    expect(defaultLangFor(["polar"], brand)).toBe("lv");
    expect(brandFirstLang(["ru", "lv"])).toBe("ru");
    expect(brandFirstLang([])).toBe("lv");
  });
});

describe("P2-12: Threads run mark and phases", () => {
  it("signature changes when drafts are replaced", () => {
    const a = weekSig([{ id: "1", text: "aa", status: "draft" }]);
    expect(weekSig([{ id: "2", text: "aa", status: "draft" }])).not.toBe(a);
    expect(weekSig([{ id: "1", text: "aa", status: "draft" }])).toBe(a);
  });
  it("done = a draft written after the run began; a lost answer keeps waiting", () => {
    const mark = { at: Date.parse("2099-01-05T10:00:00Z"), sig: "" };
    expect(runSaved([{ fromPlan: false, createdAt: "2099-01-05T10:01:00Z" }], mark)).toBe(true);
    expect(runSaved([{ fromPlan: false, createdAt: "2099-01-05T09:00:00Z" }], mark)).toBe(false);
    expect(runSaved([{ fromPlan: true, createdAt: "2099-01-05T10:01:00Z" }], mark)).toBe(false);
    expect(answerLost(new ApiError("x", 0, "network"))).toBe(true);
    expect(answerLost(new ApiError("x", 504, "server"))).toBe(true);
    expect(answerLost(new ApiError("Эта неделя уже прошла", 400, "validation"))).toBe(false);
    expect(answerLost(new ApiError("x", 500, "server"))).toBe(false);
  });
  it("phase, seconds, a bar that never says 100", () => {
    expect(genPhase(3000)).toMatchObject({ key: "content.wp4.threads.phase.read", seconds: 3 });
    expect(genPhase(40_000).key).toBe("content.wp4.threads.phase.write");
    expect(genPhase(600_000)).toMatchObject({ key: "content.wp4.threads.phase.check", percent: 95 });
  });
});

describe("P1-16 / P2-7: Library «Видео»", () => {
  it("groups video posts by status", () => {
    expect(reelGroupOf("draft")).toBe("draft");
    expect(reelGroupOf("failed")).toBe("draft");
    expect(reelGroupOf("scheduled")).toBe("approved");
    expect(reelGroupOf("published")).toBe("published");
    const g = reelGroups([{ shown: "published" }, { shown: "draft" }, { shown: "approved" }, { shown: "ready" }]);
    expect(g.map((x) => [x.key, x.items.length])).toEqual([["draft", 2], ["approved", 1], ["published", 1]]);
  });
  it("the finished-job line names the format, not always «карусель»", () => {
    expect(settledText("reel", "ready")).not.toMatch(/арусел/);
    expect(settledText("carousel", "ready")).toMatch(/Карусель/);
  });
});

describe("P2-11: errors are human", () => {
  it("a browser error is never shown raw", () => {
    expect(errorMessage(new TypeError("Failed to fetch"))).toMatch(/Нет связи/);
    expect(errorMessage(new Error("VideoEncoder: codec not supported"))).toMatch(/Обновите/);
    expect(errorMessage(new Error("VideoEncoder failed"), "Экспорт не удался")).toBe("Экспорт не удался");
    expect(errorMessage(new TypeError("Failed to fetch"), "Не удалось сохранить")).toBe("Не удалось сохранить"); // the caller's text wins
    expect(errorMessage(new Error("Выберите файл"))).toBe("Выберите файл");
    expect(errorMessage(new ApiError("текст", 400, "validation"))).toBe("текст");
  });
});

describe("P1-17 / P2-9: «+ Создать» has the video, the section tab is «Монтаж»", () => {
  it("both menus offer montage and captions to the new-video start", () => {
    for (const list of [CREATE_ACTIONS, CREATE_ACTIONS_V2]) {
      const hrefs = list.map((a) => a.href);
      expect(hrefs).toContain("/content/video?mode=montage");
      expect(hrefs).toContain("/content/video?mode=captions");
      expect(list.find((a) => a.href === "/content/video?mode=captions")!.label).toBe("Видео: только титры");
      expect(list.find((a) => a.href === "/content/video?mode=montage")!.more).toBeFalsy();
    }
    expect(CREATE_ACTIONS_V2[0].href).toBe("/content/studio?from=upload");
  });
  it("video entries need the content.video flag and the right to write content", () => {
    const v = CREATE_ACTIONS_V2.find((a) => a.href === "/content/video?mode=montage")!;
    expect(createAllowed(v, "all", { flags: ["content.video"], actions: ["content.write"] })).toBe(true);
    expect(createAllowed(v, "all", { flags: [], actions: ["content.write"] })).toBe(false);
    expect(createAllowed(v, "all", { flags: ["content.video"], actions: [] })).toBe(false);
    expect(createAllowed(v, "all")).toBe(false);
    expect(createAllowed(CREATE_ACTIONS_V2[0], "all")).toBe(true); // ungated entries unchanged
  });
  it("«Назад» from the plan (one view, round 8) says «План»; the bare calendar page says «Календарь»", () => {
    expect(returnLabel("/content/plan?view=ideas")).toBe("План");
    expect(returnLabel("/content/plan?cview=week&date=2026-12-14")).toBe("План");
    expect(returnLabel("/content/plan?view=calendar")).toBe("План");
    expect(returnLabel("/content/calendar")).toBe("Календарь");
  });
  it("the tab says «Монтаж», not a second «Видео»", () => {
    expect(CONTENT_TABS.find((t) => t.href === "/content/video")!.label).toBe("Монтаж");
  });
});
