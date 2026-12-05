import { describe, expect, it } from "vitest";
import {
  applyEnrichment, assignDates, baselineTopics, countByStatus, intentOf, kindOf, priorityOf, readTopics, seoDetails, syncWithIdea, topicFromIdea, topicId, topicPrompt, weeksView,
  type KeywordRow, type SeoTopic,
} from "@/lib/search/calendar-pure";

const row = (keyword: string, over: Partial<KeywordRow> = {}): KeywordRow => ({ keyword, lang: "lv", cluster: "Aizkari", intent: "warm", volume: 100, position: null, ...over });
const topic = (over: Partial<SeoTopic> = {}): SeoTopic => ({
  id: "lv:x", keyword: "x", lang: "lv", cluster: "A", intent: "info", kind: "article", title: "Название темы", priority: 2, volume: 100, position: null, date: null, status: "idea", ideaId: null, reason: "", from: "plan", ...over,
});

describe("topic rules", () => {
  it("intent follows the keyword core, a place word makes it local", () => {
    expect(intentOf("hot", "aizkari pasūtīt")).toBe("transactional");
    expect(intentOf("hot", "aizkari rīgā")).toBe("local");
    expect(intentOf("info", "kā izvēlēties aizkarus")).toBe("info");
    expect(intentOf("warm", "шторы блэкаут")).toBe("commercial");
  });
  it("buying phrases become pages, small info phrases become posts", () => {
    expect(kindOf("transactional", 500)).toBe("page");
    expect(kindOf("info", 500)).toBe("article");
    expect(kindOf("info", 10)).toBe("post");
    expect(kindOf("commercial", null)).toBe("article");
  });
  it("priority: striking distance and demand first, top 3 is not planned", () => {
    expect(priorityOf(500, null)).toBe(1);
    expect(priorityOf(80, 12)).toBe(1);
    expect(priorityOf(10, 12)).toBe(2);
    expect(priorityOf(5, null)).toBe(3);
    expect(priorityOf(900, 2.4)).toBeNull();
  });
});

describe("baseline plan", () => {
  it("ranks by priority and demand, skips top 3, existing topics and duplicates", () => {
    const rows = [row("a lielais", { volume: 900 }), row("b mazais", { volume: 5 }), row("c top", { volume: 700, position: 2 }), row("a lielais"), row("d vidējais", { volume: 100 }), row("jau ir", { volume: 400 })];
    const out = baselineTopics(rows, [{ id: topicId("lv", "jau ir") }]);
    expect(out.map((t) => t.keyword)).toEqual(["a lielais", "d vidējais", "b mazais"]);
    expect(out[0]).toMatchObject({ id: "lv:a lielais", status: "idea", date: null, ideaId: null, priority: 1 });
    expect(out[0].reason).toMatch(/900/);
  });
  it("a topic made from a keyword idea carries its demand", () => {
    expect(topicFromIdea({ keyword: " Blackout aizkari ", lang: "lv", volume: 320 })).toMatchObject({ id: "lv:blackout aizkari", volume: 320, from: "ideas", priority: 1 });
    expect(topicFromIdea({ keyword: "x", lang: "lv" })).toBeNull();
  });
});

describe("dates", () => {
  const ts = (n: number, over: Partial<SeoTopic> = {}) => Array.from({ length: n }, (_, i) => topic({ id: `lv:t${i}`, keyword: `t${i}`, volume: 1000 - i, ...over }));
  it("puts topics on Tuesday and Thursday of the next weeks, two a week", () => {
    const out = assignDates(ts(5), "2026-12-05"); // Saturday: the next Monday is 2026-12-07
    expect(out.map((t) => t.date)).toEqual(["2026-12-08", "2026-12-10", "2026-12-15", "2026-12-17", "2026-12-22"]);
  });
  it("counts topics that already have a day and never moves them", () => {
    const list = [...ts(2), topic({ id: "lv:fix", keyword: "fix", date: "2026-12-08", priority: 3 })];
    const out = assignDates(list, "2026-12-05");
    expect(out.find((t) => t.id === "lv:fix")!.date).toBe("2026-12-08");
    expect(out.filter((t) => t.date).map((t) => t.date).sort()).toEqual(["2026-12-08", "2026-12-10", "2026-12-15"]);
  });
  it("leaves done and in-work topics alone and honours a different cap", () => {
    const list = [topic({ id: "lv:w", status: "in_work" }), ...ts(3)];
    const out = assignDates(list, "2026-12-05", { perWeek: 1, weekdays: [2] });
    expect(out[0].date).toBeNull();
    expect(out.slice(1).map((t) => t.date)).toEqual(["2026-12-09", "2026-12-16", "2026-12-23"]);
  });
  it("week view groups by day and reports what is outside", () => {
    const list = [topic({ id: "lv:a", date: "2026-12-08" }), topic({ id: "lv:b", date: "2026-12-08", priority: 1 }), topic({ id: "lv:c", date: "2026-11-30" }), topic({ id: "lv:d", date: "2027-01-20" }), topic({ id: "lv:e" })];
    const v = weeksView(list, "2026-12-09");
    expect(v.weeks[0].start).toBe("2026-12-07");
    expect(v.weeks[0].days).toHaveLength(7);
    expect(v.weeks[0].days[1].topics.map((t) => t.id)).toEqual(["lv:b", "lv:a"]);
    expect(v).toMatchObject({ earlier: 1, later: 1 });
    expect(v.undated.map((t) => t.id)).toEqual(["lv:e"]);
  });
});

describe("status, AI and storage", () => {
  it("a topic follows its content idea", () => {
    const t = topic({ ideaId: "i1" });
    expect(syncWithIdea(t, { status: "planned" }).status).toBe("in_work");
    expect(syncWithIdea(t, { status: "done" }).status).toBe("done");
    expect(syncWithIdea(t, { status: "dropped" })).toMatchObject({ ideaId: null, status: "idea" });
    expect(syncWithIdea(t, null).ideaId).toBeNull();
    expect(syncWithIdea(topic(), { status: "done" }).status).toBe("idea");
    expect(countByStatus([topic(), topic({ status: "done" })])).toEqual({ all: 2, idea: 1, in_work: 0, done: 1 });
  });
  it("applies only valid titles and ignores unknown numbers", () => {
    const base = [topic({ id: "lv:a", keyword: "a" }), topic({ id: "lv:b", keyword: "b" })];
    const out = applyEnrichment(base, { topics: [{ n: 1, title: "Kā izvēlēties aizkarus guļamistabai", cluster: "Aizkari" }, { n: 2, title: "ok", cluster: "x" }, { n: 9, title: "Neeksistējoša tēma ar garu nosaukumu", cluster: "x" }, { n: 1, title: "Dublikāts pirmajam numuram", cluster: "x" }] });
    expect(out.applied).toBe(1);
    expect(out.topics[0]).toMatchObject({ title: "Kā izvēlēties aizkarus guļamistabai", cluster: "Aizkari" });
    expect(out.topics[1].title).toBe("Название темы");
    expect(applyEnrichment(base, "junk").applied).toBe(0);
  });
  it("the prompt holds phrases and brand text only, as untrusted data, with the no-numbers rule", () => {
    const p = topicPrompt({ brandName: "Polar Recovery Club", about: "Клуб восстановления", tone: "спокойный", topics: [topic({ keyword: "ice bath riga", lang: "en" })] });
    expect(p.system).toMatch(/untrusted/);
    expect(p.system).toMatch(/Never state, invent or round numbers/);
    expect(p.user).toContain("ice bath riga");
    expect(Object.keys(JSON.parse(p.user.split("DATA:\n")[1]).DATA)).toEqual(["BRAND", "ABOUT", "TONE", "PHRASES"]);
  });
  it("stored JSON is cleaned and details.seo carries the topic for the idea flow", () => {
    const [t] = readTopics([{ keyword: " Ice bath ", lang: "en", cluster: "", status: "weird", date: "2026-13-40", priority: 9 }, { keyword: 5 }, null]);
    expect(t).toMatchObject({ id: "en:ice bath", cluster: "Без группы", status: "idea", date: null, priority: 3 });
    expect(seoDetails(topic({ volume: 120, position: 11.234 }))).toMatchObject({ keyword: "x", intent: "info", cluster: "A", volume: 120, position: 11.2, topicId: "lv:x" });
    expect(seoDetails(topic())).not.toHaveProperty("position");
  });
});
