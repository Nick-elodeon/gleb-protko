/**
 * Idea engine, pure parts (ported from Social Assist): scoreV1, the analysis schema, trend matching, own data with shrinkage,
 * outcome windows and the weekly leader selection, channels and the Threads rules of plan children. No DB.
 */
import { describe, it, expect } from "vitest";
import { NO_DATA_CAP, MIN_PLAN_SPREAD, finalizePlanScores, levelOf, planValue, rawScores, round5, scoreBasisOf, trendCardStrength, trendFreshness, confidenceOf } from "@/lib/content/ie/scores";
import { analysisCard, ideaEngineMeta, normalizeAnalysis, parseIdeaEngineMeta } from "@/lib/content/ie/schema";
import { ideaThreadsKinds, measureFormatOf, instagramFormatOf, mixCounts } from "@/lib/content/ie/taxonomy";
import { matchTrendCards, mergeTrendRefs, stems } from "@/lib/content/ie/trend-match";
import { SHRINK_K, blendOwnData, ownDataFor, ownPostStats, shrinkLift } from "@/lib/content/ie/own-data";
import { decisionPoint, dueWindows, leaderReasons, selectLeaders, windowHours, type OutcomeRow } from "@/lib/content/ie/outcomes";
import { buildChannels, threadsChannelOf, threadsChildDetails, threadsSlotFor, weekStartOf, cleanTopicTag } from "@/lib/content/ie/channels";
import { threadsPostKinds, threadsRuleProblems, utf8Bytes, THREADS_WEEK } from "@/lib/content/threads-rules";
import { ideaStarters } from "@/lib/content/ie/starters";

const card = (over: Record<string, unknown> = {}) => normalizeAnalysis({
  segment: { who: "Владельцы квартир, ремонт спальни", buyingPower: "mid", priceSensitivity: "mid" }, motive: "avoid_mistake", awareness: "solution",
  hook: { text: "Блэкаут или тюль в спальне?", type: "choice_ab" }, triggers: ["practical", "story"], emotionKind: "curiosity", behaviorFit: { motivation: 4, ability: 4, prompt: 3 },
  cta: { kind: "reply", text: "Что выберете?" }, proofKind: "real_photo", topicClass: "comparison", ...over,
});

describe("scoreV1", () => {
  it("multiples of 5 inside 0..100; never above 70 without data; dashed (capped) is reported", () => {
    expect([round5(72), round5(73), round5(-8), round5(140)]).toEqual([70, 75, 0, 100]);
    const perfect = rawScores(card({ triggers: ["practical", "story", "emotion"], awareness: "most", proofKind: "catalog_price" }), { hook: 5, concrete: 5, share: 5, step: 5, season: 5, brandFit: 5 }, []);
    const [f] = finalizePlanScores([perfect]);
    for (const v of Object.values(f)) { expect(v % 5).toBe(0); expect(v).toBeLessThanOrEqual(NO_DATA_CAP); }
    const basis = scoreBasisOf(perfect, { judge: "ok", rubric: { hook: 5 }, trends: [] });
    expect(basis.trend.capped && basis.viral.capped && basis.sell.capped).toBe(true);
    expect(basis.confidence).toBe("low");
  });

  it("a matched trend card is data: trend may pass 70; deterministic", () => {
    const run = () => finalizePlanScores([rawScores(card(), { hook: 4, concrete: 4, share: 4, step: 4, season: 5 }, [95])]);
    expect(run()[0].trend).toBeGreaterThan(NO_DATA_CAP);
    expect(run()).toEqual(run());
  });

  it("works without the judge (rules only) and says so", () => {
    const raw = rawScores(card(), null, []);
    expect(raw.viral.source).toBe("rules");
    expect(raw.viral.parts.some((p) => p.key === "hook_rules")).toBe(true);
    expect(scoreBasisOf(raw, { judge: "unavailable", rubric: null, trends: [] }).judge).toBe("unavailable");
  });

  it("stretches a narrow spread inside a plan to at least 25 points (never from identical values)", () => {
    const mk = (v: number, sell = 50) => ({ trend: { raw: v, hasData: true, source: "data" as const, dataShare: 1, parts: [] }, viral: { raw: v, hasData: true, source: "data" as const, dataShare: 1, parts: [] }, sell: { raw: sell, hasData: true, source: "data" as const, dataShare: 1, parts: [] } });
    const out = finalizePlanScores([mk(55), mk(60), mk(65)]);
    const tr = out.map((x) => x.trend);
    expect(Math.max(...tr) - Math.min(...tr)).toBeGreaterThanOrEqual(MIN_PLAN_SPREAD - 5);
    expect(new Set(out.map((x) => x.sell)).size).toBe(1);
  });

  it("levels, confidence, weighted value, trend strength and freshness", () => {
    expect([levelOf(20), levelOf(50), levelOf(70), levelOf(90)]).toEqual(["weak", "medium", "strong", "top"]);
    expect([confidenceOf(0), confidenceOf(5), confidenceOf(20)]).toEqual(["low", "medium", "high"]);
    expect(planValue({ trend: 100, viral: 0, sell: 0 })).toBe(25);
    expect(trendCardStrength({ source: "google_trends", traffic: "20K+" })).toBeGreaterThan(trendCardStrength({ source: "google_trends", traffic: "200+" }));
    const now = new Date("2026-12-05T10:00:00Z");
    expect(trendFreshness("2026-12-05", now)).toBeGreaterThan(trendFreshness("2026-11-21", now));
    expect(mixCounts(10)).toEqual({ pattern: 5, base: 3, experiment: 2 });
  });
});

describe("analysis schema", () => {
  it("normalises leniently: unknown enums → null, duplicates and invented trend ids dropped, strict shape", () => {
    const c = normalizeAnalysis({ motive: "money!!", triggers: ["practical", "practical", "nope", "story", "emotion", "public"], risks: ["price_unknown", { kind: "price_unknown" }, "x"], trendRefs: ["T1", "T9"], hook: { type: "choice_ab" } }, { knownTrendIds: new Set(["T1"]) });
    expect(c.motive).toBeNull();
    expect(c.triggers).toEqual(["practical", "story", "emotion"]);
    expect(c.risks).toEqual([{ kind: "price_unknown", text: null }]);
    expect(c.trendRefs).toEqual(["T1"]);
    expect(c.segment.buyingPower).toBe("unknown");
    expect(analysisCard.safeParse(c).success).toBe(true);
    expect(analysisCard.safeParse({ ...c, extra: 1 }).success).toBe(false);
  });

  it("old ideas (no ie) parse to null; a complete meta round-trips", () => {
    expect(parseIdeaEngineMeta({ rubric: "x", why: "y" })).toBeNull();
    expect(parseIdeaEngineMeta("not json")).toBeNull();
    const raw = rawScores(card(), null, []);
    const meta = { policy: 2, textVersion: 1, family: "run", mix: "base", channels: [{ network: "instagram", format: "carousel", text: "Подпись" }], analysis: card(), scores: finalizePlanScores([raw])[0], scoreBasis: scoreBasisOf(raw, { judge: "unavailable", rubric: null, trends: [] }) };
    expect(ideaEngineMeta.safeParse(meta).success).toBe(true);
    expect(parseIdeaEngineMeta({ ie: meta })?.channels[0].network).toBe("instagram");
  });

  it("Threads kinds of the idea engine equal the Threads week kinds", () => {
    expect([...ideaThreadsKinds]).toEqual([...threadsPostKinds]);
  });
});

describe("trend match", () => {
  const cards = [
    { id: "a", brand: "homestory", title: "Блэкаут шторы спальня", strength: 60 },
    { id: "b", brand: "polar", title: "Блэкаут шторы спальня", strength: 90 },
    { id: "c", brand: null, title: "Шторы блэкаут для спальни зимой", strength: 70 },
    { id: "d", brand: "homestory", title: "Футбол", strength: 99 },
  ];
  it("needs two shared stems, never matches another business, general cards match anyone; best first", () => {
    const m = matchTrendCards({ brand: "homestory", title: "Блэкаут в спальне: выбор штор", hook: "Что выбрать для спальни" }, cards);
    expect(m.map((x) => x.id)).toEqual(["c", "a"]);
    expect(matchTrendCards({ brand: "homestory", title: "Ткань для кухни", hook: "" }, cards)).toEqual([]);
    expect(mergeTrendRefs(["d"], m)).toEqual(["d", "c", "a"]);
    expect(stems("кухни кухне").size).toBe(1);
  });
});

describe("own data (shrinkage K = 8)", () => {
  const posts = [...Array(6)].map(() => ({ format: "feed", likes: 10, comments: 1 })).concat([...Array(4)].map(() => ({ format: "reel", likes: 40, comments: 4 })));
  it("baseline after 5 posts; format lift shrunk toward 1; blend weight n/(n+8)", () => {
    const st = ownPostStats(posts);
    expect(st.baseline).not.toBeNull();
    const reel = ownDataFor(st, "reel")!;
    expect(reel.nOwn).toBe(4);
    expect(reel.viral!).toBeGreaterThan(50);
    expect(shrinkLift(3, 0)).toBe(1);
    const raw = rawScores(card(), null, []).viral;
    const b = blendOwnData(raw, 90, 8);
    expect(b.hasData).toBe(true);
    expect(b.dataShare).toBeCloseTo(8 / (8 + SHRINK_K) + (1 - 8 / 16) * raw.dataShare, 5);
    expect(blendOwnData(raw, null, 8)).toBe(raw);
    expect(ownDataFor(ownPostStats(posts.slice(0, 3)), "feed")).toBeNull();
  });
});

describe("outcomes and weekly leaders", () => {
  it("windows per network/format; each window once; nothing older than 90 days", () => {
    expect(windowHours("instagram", "feed")).toEqual({ early: 72, final: 168 });
    expect(windowHours("instagram", "reel")).toEqual({ early: 48, final: 168 });
    expect(windowHours("instagram", "story")).toEqual({ early: 24, final: null });
    const pub = new Date("2026-11-01T10:00:00Z");
    expect(dueWindows({ network: "instagram", format: "feed", publishedAt: pub, now: new Date("2026-11-04T11:00:00Z"), measured: new Set() }).map((w) => w.kind)).toEqual(["early"]);
    expect(dueWindows({ network: "instagram", format: "feed", publishedAt: pub, now: new Date("2026-11-09T11:00:00Z"), measured: new Set(["early"]) }).map((w) => w.kind)).toEqual(["final"]);
    expect(dueWindows({ network: "instagram", format: "feed", publishedAt: pub, now: new Date("2026-11-09T11:00:00Z"), measured: new Set(["early", "final"]) })).toEqual([]);
    expect(dueWindows({ network: "instagram", format: "feed", publishedAt: pub, now: new Date("2027-03-01T00:00:00Z"), measured: new Set() })).toEqual([]);
  });

  it("decision point: Monday 06:00 Riga at or before now", () => {
    const d = decisionPoint(new Date("2026-12-09T12:00:00Z"));
    expect(d.weekStart).toBe("2026-12-07");
    expect(d.asOf.toISOString()).toBe("2026-12-07T04:00:00.000Z");
    expect(decisionPoint(new Date("2026-12-07T03:00:00Z")).weekStart).toBe("2026-11-30");
  });

  const asOf = new Date("2026-12-07T04:00:00Z");
  const row = (i: number, eng: number, over: Partial<OutcomeRow> = {}): OutcomeRow => ({
    outcomeId: `o${String(i).padStart(2, "0")}`, brandId: "homestory", ideaId: `i${i}`, network: "instagram", format: "feed", windowKind: "final",
    engagement: eng, exposure: null, boosted: false, measuredAt: new Date("2026-12-01T00:00:00Z"), publishedAt: new Date("2026-11-20T00:00:00Z"), ...over,
  });
  it("needs ≥ 8 comparable posts; shrunk lift ≥ 1.5; top 20 %; linked to an idea; ≤ 2 per business × network and week", () => {
    const seven = [...Array(7)].map((_, i) => row(i, i === 0 ? 100 : 10));
    const r7 = selectLeaders(seven, { asOf });
    expect(r7.leaders).toEqual([]);
    expect(r7.groups[0]).toMatchObject({ n: 7, needed: 1, status: "insufficient" });
    const twenty = [...Array(20)].map((_, i) => row(i, i < 4 ? 100 - i : 10));
    const r = selectLeaders(twenty, { asOf });
    expect(r.leaders.map((l) => l.outcomeId)).toEqual(["o00", "o01"]);
    expect(r.leaders[0].liftShrunk).toBeGreaterThanOrEqual(1.5);
    // quota already used this week, excluded outcomes, unlinked ideas, boosted posts, measured after asOf
    expect(selectLeaders(twenty, { asOf, alreadyThisWeek: new Map([["homestory\u0000instagram", 2]]) }).leaders).toEqual([]);
    expect(selectLeaders(twenty, { asOf, exclude: new Set(["o00"]) }).leaders.map((l) => l.outcomeId)).toEqual(["o01", "o02"]);
    const unlinked = twenty.map((x, i) => (i === 0 ? { ...x, ideaId: null } : x));
    expect(selectLeaders(unlinked, { asOf }).leaders.map((l) => l.outcomeId)).toEqual(["o01", "o02"]);
    const late = twenty.map((x, i) => (i < 2 ? { ...x, measuredAt: new Date("2026-12-08T00:00:00Z") } : x));
    expect(selectLeaders(late, { asOf }).leaders.map((l) => l.outcomeId)).toEqual(["o02", "o03"]);
    const flat = [...Array(10)].map((_, i) => row(i, 10));
    expect(selectLeaders(flat, { asOf }).leaders).toEqual([]);
  });

  it("reasons are hypotheses from the idea's own card", () => {
    expect(leaderReasons(card(), "feed").map((r) => r.kind)).toEqual(["format", "hook_type", "topic_class", "motive"]);
    expect(leaderReasons(null, "reel")).toEqual([{ kind: "format", value: "reel" }]);
  });
});

describe("channels and Threads children", () => {
  it("Instagram always; Facebook and Threads only when allowed and valid; broken Threads drafts are dropped", () => {
    const ok = buildChannels({ format: "post", instagramText: "Подпись", facebook: { format: "post", text: "Для Facebook" }, threads: { kind: "question", text: "Блэкаут или тюль в спальне?", topicTag: "#шторы", pollOptions: null, photoBrief: null, replyIdea: "Мы за блэкаут" }, networks: ["instagram", "facebook", "threads"] });
    expect(ok.channels.map((c) => c.network)).toEqual(["instagram", "facebook", "threads"]);
    expect(ok.channels[0]).toMatchObject({ format: "photo" });
    expect(ok.channels[2]).toMatchObject({ topicTag: "шторы" });
    const onlyIg = buildChannels({ format: "carousel", instagramText: "x", facebook: { text: "y" }, threads: { kind: "tip", text: "z" }, networks: ["instagram"] });
    expect(onlyIg.channels.length).toBe(1);
    const bad = buildChannels({ format: "reel", instagramText: "x", facebook: null, threads: { kind: "tip", text: "Ставьте лайк и подпишитесь! https://example.lv #шторы" }, networks: ["instagram", "threads"] });
    expect(bad.channels.length).toBe(1);
    expect(bad.dropped[0].problems).toEqual(expect.arrayContaining(["HAS_LINK", "HAS_HASHTAG", "ENGAGEMENT_BAIT"]));
    expect(threadsChannelOf({ kind: "poll", text: "Что выберете?", pollOptions: ["Один"] }).problems).toContain("POLL_OPTIONS");
    expect(threadsChannelOf({ kind: "photo", text: "Посмотрите" }).problems).toContain("PHOTO_BRIEF");
    expect(threadsChannelOf({ kind: "tip", text: "я".repeat(501) }).problems).toContain("TOO_LONG");
    expect(threadsChannelOf({ kind: "tip", text: "я".repeat(300) + "?" }).problems).not.toContain("TOO_LONG"); // characters, not bytes (experts 06.12)
    expect(utf8Bytes("я")).toBe(2);
    expect(threadsRuleProblems({ kind: "question", text: "Что важнее в спальне: темнота или воздух?" })).toEqual([]);
    expect(cleanTopicTag("#шторы.и&ткани")).toBe("шторы и ткани");
  });

  it("week slots: same day and kind first, then any free slot that day, then the kind elsewhere; children carry the agreed shape", () => {
    expect(weekStartOf("2026-12-09")).toBe("2026-12-07");
    const used = new Set<string>();
    // the 5-slot default week: Wednesday has only the 09:00 opinion slot, the poll is on Friday 15:30
    expect(threadsSlotFor("2026-12-09", "poll", used)).toMatchObject({ weekStart: "2026-12-07", date: "2026-12-09", time: "09:00", slotKey: "wed-am" });
    expect(threadsSlotFor("2026-12-09", "poll", used)).toMatchObject({ date: "2026-12-11", time: "15:30", slotKey: "fri-pm" });
    // Wednesday is full and the only poll slot is taken: the parent's day at 09:00, no rhythm slot
    expect(threadsSlotFor("2026-12-09", "poll", used)).toMatchObject({ date: "2026-12-09", time: "09:00", slotKey: null });
    expect(THREADS_WEEK.filter((x) => x.kind === "poll").length).toBe(1);
    const d = threadsChildDetails({ network: "threads", kind: "poll", text: "Что?", topicTag: "шторы", pollOptions: ["А", "Б"], photoBrief: null, replyIdea: null }, { weekStart: "2026-12-07", planKey: "plan-1", hook: "Что?", ideaId: "x" });
    expect(d).toEqual({ weekStart: "2026-12-07", planKey: "plan-1", origin: "plan", kind: "poll", hook: "Что?", text: "Что?", topicTag: "шторы", pollOptions: ["А", "Б"], ideaId: "x" });
  });

  it("formats map to comparable groups; starters for one business come first", () => {
    expect([measureFormatOf("instagram", "carousel"), measureFormatOf("instagram", "post"), measureFormatOf("instagram", "reel"), measureFormatOf("facebook", "carousel")]).toEqual(["feed", "feed", "reel", "post"]);
    expect(instagramFormatOf("post")).toBe("photo");
    expect(ideaStarters(["polar"])[0].goal).toMatch(/без обещаний здоровья/i);
    expect(ideaStarters(["polar", "homestory"]).every((s) => !/штор/i.test(s.goal))).toBe(true);
  });
});
