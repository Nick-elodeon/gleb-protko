/**
 * Round 2 of the «Контент» UX fix (tester as the client, 5/10): the caption is part of the unsaved changes, «Когда выпустить?» stands on
 * the nearest free time with the moment on the button, «Повторять» starts on the nearest chosen weekday and ends four weeks later, one
 * dark main button per screen state, human titles and plain «Что сделать». Pure parts.
 */
import { describe, it, expect } from "vitest";
import { isCaptionDirty, primaryKind } from "@/app/(app)/content/posts/[id]/caption-dirty";
import { initialPlan, nearestStart, withRule, planCheck, confirmLabel, momentLabel, channelsNote, planSpec, UNTIL_DEFAULT_DAYS } from "@/components/content/series/when-picker";
import { addDaysYmd, isoWeekday, wallToInstant } from "@/lib/content/series/rule";
import { planPrimary, calendarPrimary, entryPrimary } from "@/lib/content/ui/primary";
import { plainIdeaRequest } from "@/lib/content/d/realise-pure";
import { namedPostTitle } from "@/lib/content/post-title";
import { canPostNow } from "@/components/content/cal/entry-menu";

// Wednesday 16 Dec 2026, 10:00 in Riga
const NOW = wallToInstant("2026-12-16", "10:00").getTime();

describe("1. carousel caption: unsaved text is never approved", () => {
  const post = { caption: "Старый текст", hashtags: ["#polar"] };
  it("an edited caption or hashtags is dirty; the same text is not", () => {
    expect(isCaptionDirty(null, post)).toBe(false);
    expect(isCaptionDirty({ caption: "Старый текст", tags: "#polar" }, post)).toBe(false);
    expect(isCaptionDirty({ caption: "Новый текст", tags: "#polar" }, post)).toBe(true);
    expect(isCaptionDirty({ caption: "Старый текст", tags: "#polar #sauna" }, post)).toBe(true);
  });
  it("while the caption is dirty the main button saves — it never approves", () => {
    const base = { readOnly: false, running: false, slidesDirty: false, aiTab: false, planned: false, canApprove: true, pending: false };
    expect(primaryKind({ ...base, captionDirty: false })).toBe("approve");
    expect(primaryKind({ ...base, captionDirty: true })).toBe("save");
    expect(primaryKind({ ...base, captionDirty: true, slidesDirty: true })).toBe("save");
    expect(primaryKind({ ...base, captionDirty: true, canApprove: false })).toBe("save");
    expect(primaryKind({ ...base, captionDirty: true, running: true })).toBe("running");
  });
});

describe("2. «Когда выпустить?» defaults", () => {
  it("«Один раз» stands on the brand's nearest free time when the post has none of its own", () => {
    const slot = wallToInstant("2026-12-18", "18:00").toISOString();
    const p = initialPlan(null, null, slot, NOW);
    expect(p.when).toBe(slot);
    expect(planCheck(p, NOW)).toMatchObject({ n: 1, problem: null });
    // the post's own planned moment wins; a past one does not
    const own = wallToInstant("2026-12-20", "09:00").toISOString();
    expect(initialPlan(own, null, slot, NOW).when).toBe(own);
    expect(initialPlan(wallToInstant("2026-12-01", "09:00").toISOString(), null, slot, NOW).when).toBe(slot);
    // nothing known: tomorrow 08:00, never an empty field
    expect(initialPlan(null, null, null, NOW).when).not.toBeNull();
  });
  it("the button names the moment: «Одобрить и запланировать на пт 18 дек, 18:00»; several posts — their number", () => {
    const at = wallToInstant("2026-12-18", "18:00");
    expect(momentLabel(at)).toBe("пт 18 дек, 18:00");
    expect(confirmLabel(1, at)).toBe("Одобрить и запланировать на пт 18 дек, 18:00");
    expect(confirmLabel(9, at)).toMatch(/^Одобрить и запланировать 9 постов/);
  });
  it("«Повторять»: the first date is the nearest chosen weekday; «пн» moves it to the next Monday; «До» is four weeks later", () => {
    expect(nearestStart("weekly", [1], "08:00", NOW)).toBe("2026-12-21");
    expect(nearestStart("weekly", [3], "08:00", NOW)).toBe("2026-12-23"); // today 08:00 has passed
    expect(nearestStart("weekly", [3], "18:00", NOW)).toBe("2026-12-16"); // today later on is fine
    expect(nearestStart("weekdays", [], "08:00", NOW)).toBe("2026-12-17");
    const p0 = { ...initialPlan(wallToInstant("2026-12-18", "18:00").toISOString(), null, null, NOW), mode: "repeat" as const };
    const p1 = withRule(p0, { byWeekday: [1] }, NOW);
    expect(p1.start).toBe("2026-12-21");
    expect(isoWeekday(p1.start)).toBe(1);
    // round 4: choosing a weekday never resets «До» (it stays four weeks after the first chosen moment)
    expect(p1.until).toBe(p0.until);
    expect(p0.until).toBe(addDaysYmd("2026-12-18", UNTIL_DEFAULT_DAYS));
    // a «До» before the new first date moves to four weeks after it
    expect(withRule({ ...p0, until: "2026-12-19" }, { byWeekday: [1] }, NOW).until).toBe(addDaysYmd("2026-12-21", UNTIL_DEFAULT_DAYS));
    // «До» the person changed stays
    const p2 = withRule({ ...p1, until: "2027-03-01" }, { byWeekday: [1, 3] }, NOW);
    expect(p2.until).toBe("2027-03-01");
  });
  it("a day moved in «Показать даты» goes as its own date; the others stay", () => {
    const p = { ...initialPlan(null, null, null, NOW), mode: "repeat" as const, byWeekday: [1], time: "08:00", start: "2026-12-21", until: "2027-01-11", shifts: { "2026-12-28": "2026-12-29" } };
    const spec = planSpec(p)!;
    expect(spec.mode).toBe("dates");
    expect(spec.mode === "dates" && spec.dates).toEqual(["2026-12-21", "2026-12-29", "2027-01-04", "2027-01-11"]);
  });
  it("the line under the button names the real channels", () => {
    expect(channelsNote(["instagram", "facebook"])).toBe("Пост выйдет сам в Instagram и Facebook в это время.");
    expect(channelsNote(["instagram", "manual:facebook"])).toMatch(/^Пост выйдет сам в Instagram в это время\. В Facebook — вручную/);
  });
});

describe("3. one dark main button per screen state", () => {
  const s = { runKnown: true, waiting: false, building: false, weekHasIdeas: false, canApprove: true };
  it("plan: a waiting plan → only «Одобрить план»; an empty week → only «Предложить идеи на неделю»", () => {
    expect(planPrimary({ ...s, waiting: true })).toBe("approve");
    expect(planPrimary({ ...s, waiting: true, canApprove: false })).toBeNull();
    expect(planPrimary(s)).toBe("propose");
    expect(planPrimary({ ...s, weekHasIdeas: true })).toBeNull();
    expect(planPrimary({ ...s, building: true })).toBeNull();
    expect(planPrimary({ ...s, runKnown: false })).toBeNull(); // no dark flash before the open run is known
    // round 4: a plan of ANOTHER week waiting leaves the empty week its own «Предложить идеи на неделю»
    expect(planPrimary({ ...s, waiting: true, waitingElsewhere: true })).toBe("propose");
    expect(planPrimary({ ...s, waiting: true, waitingElsewhere: true, weekHasIdeas: true })).toBeNull();
  });
  it("calendar: the empty week's main button is «Предложить идеи на неделю»", () => {
    expect(calendarPrimary({ empty: true, canWrite: true, filtered: false })).toBe("propose");
    expect(calendarPrimary({ empty: false, canWrite: true, filtered: false })).toBeNull();
    expect(calendarPrimary({ empty: true, canWrite: false, filtered: false })).toBeNull();
  });
  it("calendar card: an idea → «Сделать пост», a waiting post → «Одобрить и запланировать», others → «Открыть пост»", () => {
    expect(entryPrimary({ kind: "idea", status: "idea", canMake: true })).toBe("make");
    expect(entryPrimary({ kind: "material", status: "review", canMake: true, canApprove: true })).toBe("approve");
    expect(entryPrimary({ kind: "material", status: "review", canMake: true, canApprove: false })).toBe("open");
    expect(entryPrimary({ kind: "scheduled", status: "scheduled", canMake: true })).toBe("open");
  });
  it("«⋯» offers «Выложить сейчас» for a made post that is not out yet", () => {
    expect(canPostNow({ kind: "material", contentId: "p", status: "review" })).toBe(true);
    expect(canPostNow({ kind: "scheduled", contentId: "p", status: "scheduled" })).toBe(true);
    expect(canPostNow({ kind: "published", contentId: "p", status: "published" })).toBe(false);
    expect(canPostNow({ kind: "idea", contentId: undefined, status: "idea" })).toBe(false);
  });
});

describe("4/7. human words", () => {
  it("a post's title is the idea or the caption's first line, never the raw lowercased request", () => {
    expect(namedPostTitle({ brief: "карусель про зимнюю сауну, 5 слайдов", caption: "Сауна зимой: 3 правила\nтекст #polar" })).toBe("Сауна зимой: 3 правила");
    expect(namedPostTitle({ brief: "карусель про зимнюю сауну", caption: "" })).toBe("Карусель про зимнюю сауну");
    expect(namedPostTitle({ ideaTitle: "купель утром", brief: "x", caption: "y" })).toBe("Купель утром");
  });
  it("«Что сделать» shows the idea in plain words, never the technical brief", () => {
    const text = plainIdeaRequest({ title: "Та же комната, одна перемена", hook: "Hook (0-3 s): static shot of a flat room\nBeat 1 (3-6 s): lamp moved", details: { angle: "Показать, как одна лампа меняет комнату. Без цен." } }, { uiCyrillic: true, formatLine: "Сделать пост по этой идее." });
    expect(text).toBe("Та же комната, одна перемена.\nПоказать, как одна лампа меняет комнату. Без цен.");
    expect(text).not.toMatch(/Hook|Beat/);
    expect(plainIdeaRequest({ title: "Vakara pirts", hook: "Reel brief: Hook (0-3 s)…" }, { uiCyrillic: true, formatLine: "Сделать пост по этой идее." })).toBe("Vakara pirts.\nСделать пост по этой идее.");
  });
});

describe("2b. «Один раз» → «Повторять» keeps the chosen day", () => {
  it("the series starts on the picked moment's day, not on an earlier one of the same weekday", () => {
    expect(nearestStart("weekly", [5], "18:00", NOW, "2027-01-08")).toBe("2027-01-08");
    expect(nearestStart("weekly", [5], "18:00", NOW)).toBe("2026-12-18");
  });
});
