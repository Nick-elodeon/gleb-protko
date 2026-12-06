/** Calendar drag-and-drop rules (calendar-move.ts) and the format mix / language share of a plan week (plan-mix.ts). Pure, no DB. */
import { describe, expect, it } from "vitest";
import { applyMove, dragRule, hourRange, monthCells, planMove, shiftMonth, snapTime, sortDay, type CalItem } from "@/lib/content/d/calendar-move";
import { PLAN_MIX, formatCounts, needFor, planSlotsOf, ruShareOf, withFormatMix } from "@/lib/content/d/plan-mix";
import { OLD_DEFAULT_SLOTS } from "@/lib/brand-defaults";
import type { Slot } from "@/lib/content/d/pure";

const post = (status: string, date = "2026-12-10", time = "18:00"): CalItem => ({ kind: "post", id: "p1", status, date, time });
const idea = (o: Partial<CalItem> = {}): CalItem => ({ kind: "idea", id: "i1", status: "planned", date: "2026-12-10", time: "12:00", postId: null, ...o });
const W = { canWrite: true, canApprove: true };
const NOW = "2026-12-07T10:00";

describe("dragRule: what can be dragged", () => {
  it("published / publishing posts never move", () => {
    expect(dragRule(post("published"), W)).toEqual({ draggable: false, reason: "published" });
    expect(dragRule(post("publishing"), W)).toEqual({ draggable: false, reason: "publishing" });
  });
  it("a scheduled post moves only after «снять с расписания», only for the approver", () => {
    expect(dragRule(post("scheduled"), W)).toEqual({ draggable: true, needsUnschedule: true });
    expect(dragRule(post("approved"), W)).toEqual({ draggable: true, needsUnschedule: true });
    expect(dragRule(post("scheduled"), { canWrite: true, canApprove: false })).toEqual({ draggable: false, reason: "live_no_rights" });
  });
  it("drafts / ready / failed posts move freely; a viewer moves nothing", () => {
    for (const s of ["draft", "ready", "pending_approval", "failed", "generating"]) expect(dragRule(post(s), W)).toEqual({ draggable: true, needsUnschedule: false });
    expect(dragRule(post("draft"), { canWrite: false, canApprove: true })).toEqual({ draggable: false, reason: "no_rights" });
  });
  it("ideas: with a post, done or Threads — locked; plain ideas move", () => {
    expect(dragRule(idea({ postId: "x", status: "in_work" }), W)).toMatchObject({ draggable: false, reason: "idea_has_post" });
    expect(dragRule(idea({ status: "done" }), W)).toMatchObject({ draggable: false, reason: "idea_done" });
    expect(dragRule(idea({ threads: true }), W)).toMatchObject({ draggable: false, reason: "threads" });
    expect(dragRule(idea({ status: "new" }), W)).toEqual({ draggable: true, needsUnschedule: false });
  });
});

describe("planMove: where a drop lands", () => {
  it("a day cell keeps the time, an hour cell sets it", () => {
    expect(planMove(post("draft"), { day: "2026-12-12", time: null }, NOW)).toEqual({ ok: true, date: "2026-12-12", time: "18:00" });
    expect(planMove(post("draft"), { day: "2026-12-12", time: "09:30" }, NOW)).toEqual({ ok: true, date: "2026-12-12", time: "09:30" });
  });
  it("the same place is no move", () => {
    expect(planMove(post("draft"), { day: "2026-12-10", time: null }, NOW)).toEqual({ ok: false, problem: "same" });
  });
  it("a post cannot land in the past (even today, earlier hour); an idea can land today, not yesterday", () => {
    expect(planMove(post("draft"), { day: "2026-12-07", time: "09:00" }, NOW)).toEqual({ ok: false, problem: "past" });
    expect(planMove(post("draft"), { day: "2026-12-07", time: "11:00" }, NOW)).toMatchObject({ ok: true });
    expect(planMove(idea(), { day: "2026-12-07", time: "08:00" }, NOW)).toMatchObject({ ok: true, date: "2026-12-07" });
    expect(planMove(idea(), { day: "2026-12-06", time: null }, NOW)).toEqual({ ok: false, problem: "past" });
  });
  it("«без даты» takes ideas only", () => {
    expect(planMove(idea(), { day: null, time: null }, NOW)).toEqual({ ok: true, date: null, time: null });
    expect(planMove(post("draft"), { day: null, time: null }, NOW)).toEqual({ ok: false, problem: "no_day_for_post" });
    expect(planMove(idea({ date: null, time: null }), { day: null, time: null }, NOW)).toEqual({ ok: false, problem: "same" });
  });
  it("an undated idea dropped on a day gets 12:00", () => {
    expect(planMove(idea({ date: null, time: null }), { day: "2026-12-09", time: null }, NOW)).toEqual({ ok: true, date: "2026-12-09", time: "12:00" });
  });
});

describe("grid helpers", () => {
  it("snapTime: upper half :00, lower half :30, clamped", () => {
    expect(snapTime(9, 0.2)).toBe("09:00");
    expect(snapTime(9, 0.7)).toBe("09:30");
    expect(snapTime(25, 0)).toBe("23:00");
  });
  it("hourRange widens to early / late cards", () => {
    expect(hourRange([])).toEqual(Array.from({ length: 16 }, (_, i) => 7 + i));
    expect(hourRange(["06:30", "23:00"])[0]).toBe(6);
    expect(hourRange(["06:30", "23:00"]).at(-1)).toBe(23);
  });
  it("monthCells starts on Monday and covers the month; shiftMonth crosses years", () => {
    const c = monthCells("2026-12");
    expect(c[0]).toBe("2026-11-30");
    expect(c).toContain("2026-12-31");
    expect(c.length % 7).toBe(0);
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
  });
  it("sortDay: by time, a post before an idea; applyMove moves one card", () => {
    const list = [idea({ time: "10:00" }), { ...post("draft"), time: "10:00" }, idea({ id: "i2", time: "08:00" })];
    expect(sortDay(list).map((x) => `${x.kind}${x.time}`)).toEqual(["idea08:00", "post10:00", "idea10:00"]);
    expect(applyMove(list, "i1", "idea", "2026-12-11", "09:00")[0]).toMatchObject({ date: "2026-12-11", time: "09:00" });
    expect(applyMove(list, "i1", "idea", "2026-12-11", "09:00")[1]).toMatchObject({ date: "2026-12-10" });
  });
});

describe("format mix of a plan week", () => {
  // HomeStory's old default kit: 1 post, 1 story, 1 carousel, 1 reel
  const hs: Slot[] = [
    { date: "2026-12-08", time: "18:00", format: "post" }, { date: "2026-12-09", time: "09:00", format: "story" },
    { date: "2026-12-10", time: "18:00", format: "carousel" }, { date: "2026-12-12", time: "11:00", format: "reel" },
  ];
  it("a full week reaches the business minimum of stories, carousels and Reels", () => {
    const out = withFormatMix(hs, "2026-12-07", 7, PLAN_MIX.homestory);
    const c = formatCounts(out);
    for (const [f, n] of Object.entries(PLAN_MIX.homestory)) expect(c[f]).toBeGreaterThanOrEqual(n!);
    expect(c.post).toBe(1); // the brand's own slots stay
  });
  it("no two slots at the same day and time; added Reels on different days", () => {
    const out = withFormatMix(hs, "2026-12-07", 7, PLAN_MIX.homestory);
    const keys = out.map((s) => `${s.date}|${s.time}`);
    expect(new Set(keys).size).toBe(keys.length);
    const reelDays = out.filter((s) => s.format === "reel").map((s) => s.date);
    expect(new Set(reelDays).size).toBe(reelDays.length);
  });
  it("a week that already has the mix is untouched", () => {
    const full = withFormatMix(hs, "2026-12-07", 7, PLAN_MIX.homestory);
    expect(withFormatMix(full, "2026-12-07", 7, PLAN_MIX.homestory)).toEqual(full);
  });
  it("a partial week needs a share of the minimum; two weeks are filled each", () => {
    expect(needFor(3, 7)).toBe(3);
    expect(needFor(3, 2)).toBe(1);
    const two = withFormatMix([], "2026-12-07", 14, { reel: 3 });
    expect(two.filter((s) => s.date < "2026-12-14").length).toBe(3);
    expect(two.filter((s) => s.date >= "2026-12-14").length).toBe(3);
    expect(two.every((s) => s.time === "12:00")).toBe(true);
  });
  it("a collision moves the added slot by an hour", () => {
    const busy: Slot[] = Array.from({ length: 7 }, (_, i) => ({ date: `2026-12-${String(7 + i).padStart(2, "0")}`, time: "12:00", format: "post" as const }));
    const out = withFormatMix(busy, "2026-12-07", 7, { reel: 1 });
    expect(out.find((s) => s.format === "reel")?.time).toBe("13:00");
  });
});

describe("language share from the brand settings", () => {
  it("HomeStory 0.35, Polar 0.5; one language only; explicit share wins", () => {
    expect(ruShareOf(["lv", "ru"], undefined, "homestory")).toBe(0.35);
    expect(ruShareOf(["lv", "ru"], undefined, "polar")).toBe(0.5);
    expect(ruShareOf(["lv"], undefined, "polar")).toBe(0);
    expect(ruShareOf(["ru"], undefined, "homestory")).toBe(1);
    expect(ruShareOf(["lv", "ru"], 0.2, "polar")).toBe(0.2);
  });
});

describe("plan slots: the owner's grid vs the defaults", () => {
  it("empty or an old default kit → today's defaults (topped up); an own grid stays as is", () => {
    expect(planSlotsOf("homestory", []).explicit).toBe(false);
    const old = planSlotsOf("homestory", OLD_DEFAULT_SLOTS.homestory);
    expect(old.explicit).toBe(false);
    expect(old.slots.filter((s) => s.format === "reel")).toHaveLength(2);
    const own = [{ weekday: 1, time: "12:00", format: "post" }];
    expect(planSlotsOf("polar", own)).toEqual({ slots: own, explicit: true });
    expect(planSlotsOf("polar", null).slots.filter((s) => s.format === "reel")).toHaveLength(3);
  });
});
