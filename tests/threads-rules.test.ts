import { describe, it, expect } from "vitest";
import { THREADS_WEEK, THREADS_WEEK_FULL, THREADS_MAX_BYTES, isMonday, isValidTopicTag, mondayOf, slotInstant, threadsLength, threadsRuleProblems, threadsSlotByKey, threadsWeekOf, utf8Bytes } from "@/lib/content/threads-rules";
import { THREADS_DAILY_CAP, threadsPublishGate } from "@/lib/content/threads-limit";
import { threadsReplyTasks } from "@/lib/content/threads-replies";

describe("threads rules (pure)", () => {
  it("default week has 5 slots (Mon question … Fri poll), none at night; the full playbook list keeps 11 for old rows", () => {
    expect(THREADS_WEEK).toHaveLength(5);
    expect(THREADS_WEEK.map((s) => s.kind)).toEqual(["question", "tip", "opinion", "photo", "poll"]);
    for (const s of THREADS_WEEK) { const h = Number(s.time.slice(0, 2)); expect(h >= 6 && h < 23).toBe(true); }
    expect(THREADS_WEEK_FULL).toHaveLength(11);
    expect(threadsSlotByKey("wed-pm")?.kind).toBe("poll");
  });

  it("a brand rhythm: valid own slots win, junk falls back to the default, ≤3 a day", () => {
    expect(threadsWeekOf(null)).toEqual([...THREADS_WEEK]);
    expect(threadsWeekOf([{ key: "x", day: 9, time: "25:00", kind: "nope" }])).toEqual([...THREADS_WEEK]);
    const own = threadsWeekOf([{ key: "sat-a", day: 5, time: "11:00", kind: "light" }, { key: "mon-a", day: 0, time: "10:00", kind: "tip" }]);
    expect(own.map((s) => s.key)).toEqual(["mon-a", "sat-a"]);
    const many = threadsWeekOf(["a", "b", "c", "d"].map((k, i) => ({ key: `mon-${k}`, day: 0, time: `${10 + i * 2}:00`, kind: "tip" })));
    expect(many).toHaveLength(3);
  });

  it("counts characters; an emoji counts by its bytes (limit 500)", () => {
    expect(utf8Bytes("шторы")).toBe(10);
    expect(threadsLength("шторы")).toBe(5);
    expect(threadsLength("ā🧊")).toBe(1 + 4);
    expect(threadsRuleProblems({ text: "ш".repeat(500), kind: "question" })).not.toContain("TOO_LONG");
    expect(threadsRuleProblems({ text: "ш".repeat(501), kind: "question" })).toContain("TOO_LONG");
    expect(threadsRuleProblems({ text: "ш".repeat(497) + "🧊", kind: "question" })).toContain("TOO_LONG");
    expect(THREADS_MAX_BYTES).toBe(500);
  });

  it("brand claims: Polar health / pressure and HomeStory «любое пятно» are problems only for that brand", () => {
    expect(threadsRuleProblems({ text: "Холодная вода укрепляет иммунитет?", kind: "question" }, "polar")).toContain("BRAND_CLAIM");
    expect(threadsRuleProblems({ text: "Зайти в +4 °C? Слабо?", kind: "question" }, "polar")).toContain("BRAND_CLAIM");
    expect(threadsRuleProblems({ text: "Холодная вода укрепляет иммунитет?", kind: "question" }, "homestory")).not.toContain("BRAND_CLAIM");
    expect(threadsRuleProblems({ text: "Выведем любое пятно?", kind: "question" }, "homestory")).toContain("BRAND_CLAIM");
    expect(threadsRuleProblems({ text: "Тишина, пар и +4 °C: что слышно после?", kind: "question" }, "polar")).toEqual([]);
  });

  it("finds links, hashtags, engagement bait; poll and photo extras", () => {
    const ok = "Какой свет у вас на кухне: тёплый или холодный?";
    expect(threadsRuleProblems({ text: ok, kind: "question" })).toEqual([]);
    expect(threadsRuleProblems({ text: "Смотрите на madgrow.lv и пишите", kind: "question" })).toContain("HAS_LINK");
    expect(threadsRuleProblems({ text: "Идея для кухни #свет", kind: "question" })).toContain("HAS_HASHTAG");
    expect(threadsRuleProblems({ text: "Ставьте лайк, если согласны?", kind: "opinion" })).toContain("ENGAGEMENT_BAIT");
    expect(threadsRuleProblems({ text: "Tag a friend who needs this?", kind: "opinion" })).toContain("ENGAGEMENT_BAIT");
    expect(threadsRuleProblems({ text: ok, kind: "poll", pollOptions: ["А"] })).toContain("POLL_OPTIONS");
    expect(threadsRuleProblems({ text: ok, kind: "poll", pollOptions: ["А", "Б"] })).toEqual([]);
    expect(threadsRuleProblems({ text: ok, kind: "photo" })).toContain("PHOTO_BRIEF");
    expect(threadsRuleProblems({ text: ok, kind: "photo", photoBrief: "Окно до и после" })).toEqual([]);
  });

  it("topic tag: 1–50 chars, no dot, ampersand or hash", () => {
    expect(isValidTopicTag("освещение")).toBe(true);
    for (const bad of ["", "a.b", "a&b", "#tag", "x".repeat(51)]) expect(isValidTopicTag(bad)).toBe(false);
  });

  it("Monday helpers and Riga slot instants (winter UTC+2, summer UTC+3)", () => {
    expect(mondayOf(new Date("2026-12-10T10:00:00Z"))).toBe("2026-12-07");
    expect(isMonday("2026-12-07")).toBe(true);
    expect(isMonday("2026-12-08")).toBe(false);
    expect(slotInstant("2026-12-07", { day: 0, time: "09:00" }).toISOString()).toBe("2026-12-07T07:00:00.000Z");
    expect(slotInstant("2026-06-01", { day: 2, time: "15:30" }).toISOString()).toBe("2026-06-03T12:30:00.000Z");
  });

  it("publish gate: cap 3 a day, 2 h gap, no night (Riga)", () => {
    const at = (iso: string) => new Date(iso);
    expect(threadsPublishGate(at("2026-12-07T07:00:00Z"), [])).toEqual({ ok: true });
    expect(threadsPublishGate(at("2026-12-07T07:30:00Z"), [at("2026-12-07T07:00:00Z")])).toMatchObject({ ok: false, code: "GAP" });
    expect(threadsPublishGate(at("2026-12-07T13:00:00Z"), [at("2026-12-07T07:00:00Z"), at("2026-12-07T10:00:00Z"), at("2026-12-07T04:00:00Z")])).toMatchObject({ ok: false, code: "CAP" });
    expect(THREADS_DAILY_CAP).toBe(3);
    expect(threadsPublishGate(at("2026-12-07T21:30:00Z"), [])).toMatchObject({ ok: false, code: "NIGHT" });
    expect(threadsPublishGate(at("2026-12-07T03:00:00Z"), [])).toMatchObject({ ok: false, code: "NIGHT" });
  });

  it("reply tasks: three blocks a day, business-specific places", () => {
    expect(threadsReplyTasks("homestory", 0)).toHaveLength(3);
    expect(threadsReplyTasks("homestory", 0)[1].hint).toMatch(/дизайнер/);
    expect(threadsReplyTasks("polar", 0)[1].hint).toMatch(/бан/);
  });
});
