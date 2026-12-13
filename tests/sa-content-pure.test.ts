/**
 * Ported from Social Assist (off-sa-content): Threads layout v1, carousel memory (craft text, recurring edit requests, leader entries),
 * local picture checks of drawn slide pictures, the plan goal fact. Pure: no DB, no model.
 */
import { describe, it, expect } from "vitest";
import sharp from "sharp";
import { THREADS_FORMAT_RULES, capEmojis, emojiCount, isFormatted, keepPostLines, sameWords, stripDecorations } from "@/lib/content/threads-format";
import { threadsChannelOf } from "@/lib/content/ie/channels";
import { checkGenerated, THREADS_WEEK_PROMPT } from "@/lib/content/d/threads-week";
import { IE_ANALYST_PROMPT } from "@/lib/content/d/idea-engine-agents";
import { THREADS_MAX_CHARS, threadsLength } from "@/lib/content/threads-rules";
import { CAROUSEL_MEMORY, REPEAT_RULES, brandMemoryFacts, classifyRevisionRequest, leaderEntryFrom, repeatedRequestClasses } from "@/lib/content/carousel/memory";
import { INSTRUCTIONS } from "@/lib/content/carousel/composer";
import { REDRAW_HINT, drawWithCheck, measurePicture, problemsOf } from "@/lib/content/carousel/picture-check";
import { IDEA_GENERATOR_PROMPT, planGoalFact } from "@/lib/content/d/agents";
import { textHasSpecialCategory } from "@/lib/ai/classes";

describe("Threads layout v1 (SA THR-FMT)", () => {
  const laid = "Шторы или жалюзи в спальню?\n\nШторы держат тепло и гасят звук.\n\n1️⃣ блэкаут\n2️⃣ лён\n\nА вы что выбрали? 🌙";
  it("keeps the lines, collapses spaces and 3+ breaks, never splits an emoji", () => {
    expect(keepPostLines("  Первая  строка \r\n\r\n\r\n  вторая\t строка ", 1000)).toBe("Первая строка\n\nвторая строка");
    expect(keepPostLines("ab😀", 3)).toBe("ab");
    expect(isFormatted(laid)).toBe(true);
  });
  it("counts emojis without keycaps, caps them at one and strips them without touching words", () => {
    expect(emojiCount(laid)).toBe(1);
    const many = "Тепло 🔥 и тихо 🌙 зимой ❄️";
    expect(emojiCount(many)).toBe(3);
    const capped = capEmojis(many);
    expect(emojiCount(capped)).toBe(1);
    expect(sameWords(capped, many)).toBe(true);
    const bare = stripDecorations(laid);
    expect(emojiCount(bare)).toBe(0);
    expect(bare).toContain("1️⃣ блэкаут");
    expect(sameWords(bare, laid)).toBe(true);
  });
  it("the rules are in the week writer and the analyst prompts, and pass the special-category gate", () => {
    expect(THREADS_WEEK_PROMPT).toContain("THREADS FORMAT v1");
    expect(IE_ANALYST_PROMPT).toContain("THREADS FORMAT v1");
    expect(textHasSpecialCategory(THREADS_FORMAT_RULES)).toBe(false);
  });
  it("a generated post keeps its paragraphs; a post too long only because of emojis is saved without them", () => {
    const slot = { key: "mon-q", day: 0, time: "09:00", kind: "question" as const };
    const ok = checkGenerated({ slot: "mon-q", kind: "question", hook: "Шторы или жалюзи", text: laid, topicTag: "шторы" }, slot, "homestory");
    expect(ok.problems).toEqual([]);
    expect(ok.post.text).toBe(laid);
    // 497 characters + one emoji (4 bytes) + break = over 500 → the emoji goes, the words stay
    const long = `${"а".repeat(485)}\n\nКак у вас? 🌙`;
    expect(threadsLength(long)).toBeGreaterThan(THREADS_MAX_CHARS);
    const fixed = checkGenerated({ slot: "mon-q", kind: "question", hook: "Длинный", text: long.replace("🌙", "🌙🔥"), topicTag: "шторы" }, slot, "homestory");
    expect(fixed.problems).toEqual([]);
    expect(emojiCount(fixed.post.text)).toBe(0);
    expect(threadsLength(fixed.post.text)).toBeLessThanOrEqual(THREADS_MAX_CHARS);
  });
  it("the analyst's Threads draft keeps its layout", () => {
    const r = threadsChannelOf({ kind: "question", text: laid, topicTag: "шторы" }, "homestory");
    expect(r.problems).toEqual([]);
    expect(r.channel?.text).toBe(laid);
  });
});

describe("carousel memory (SA CAROUSEL_MEMORY_V1 + brand block)", () => {
  it("the craft memory goes first, the panel's stricter rules after it; no real brand, no digits in examples, gate-safe", () => {
    expect(INSTRUCTIONS.startsWith(CAROUSEL_MEMORY)).toBe(true);
    expect(INSTRUCTIONS).toContain("PANEL DATA MAP"); // the panel's own rules follow the craft memory: data map + the owner's standing rules
    expect(INSTRUCTIONS).toContain("Постоянные правила владельца");
    expect(CAROUSEL_MEMORY).toContain("The eight cover types");
    expect(CAROUSEL_MEMORY).not.toMatch(/social assist|euroled|homestory|polar/iu);
    const examples = CAROUSEL_MEMORY.slice(CAROUSEL_MEMORY.indexOf("## 2."), CAROUSEL_MEMORY.indexOf("## 3.")) + CAROUSEL_MEMORY.slice(CAROUSEL_MEMORY.indexOf("## 6."), CAROUSEL_MEMORY.indexOf("## 7."));
    expect((examples.match(/"[^"]*"/gu) ?? []).filter((q) => /\d/u.test(q))).toEqual([]);
    expect(textHasSpecialCategory(CAROUSEL_MEMORY)).toBe(false);
    expect(Object.values(REDRAW_HINT).some(textHasSpecialCategory)).toBe(false); // the redraw hint goes to the image model (Gemini gate scans prompts)
  });
  it("classifies revision comments in ru / lv / en", () => {
    expect(classifyRevisionRequest("Сделай заголовок короче")).toEqual(["shorter-headline"]);
    expect(classifyRevisionRequest("Virsraksts īsāks, lūdzu")).toEqual(["shorter-headline"]);
    expect(classifyRevisionRequest("warmer and friendlier please")).toEqual(["warmer-tone"]);
    expect(classifyRevisionRequest("Добавь цену")).toEqual(["add-price"]);
    expect(classifyRevisionRequest("Смени картинку на обложке")).toEqual(["other-cover-image"]);
    expect(classifyRevisionRequest("меньше текста")).toEqual(["shorter-text"]);
    expect(classifyRevisionRequest("")).toEqual([]);
  });
  it("a class becomes a standing preference only after three comments; most frequent first", () => {
    const c = ["заголовок короче", "заголовок короче", "теплее", "теплее", "теплее", "заголовок короче", "теплее"];
    expect(repeatedRequestClasses(c)).toEqual(["warmer-tone", "shorter-headline"]);
    expect(repeatedRequestClasses(c.slice(0, 2))).toEqual([]);
    expect(brandMemoryFacts({ leaders: [], repeatedRequests: ["warmer-tone"] })).toEqual({ repeatedRequests: [REPEAT_RULES["warmer-tone"]] });
    expect(brandMemoryFacts({ leaders: [], repeatedRequests: [] })).toEqual({});
  });
  it("a leader entry keeps only the structure and the opening lines", () => {
    const e = leaderEntryFrom({ composition: { slides: [{ role: "hook", copy: { headline: "  Свет  в спальне " } }, { role: "cta", copy: { headline: "Пишите" } }] }, caption: "\nКому подходит блэкаут\nещё", preset: "education" }, "format=feed", "measured");
    expect(e).toEqual({ coverHeadline: "Свет в спальне", roles: ["hook", "cta"], preset: "education", captionOpening: "Кому подходит блэкаут", reason: "format=feed", basis: "measured" });
    expect(leaderEntryFrom({ composition: {}, caption: "", preset: null }, "x", "no-data")).toBeUndefined();
    expect((brandMemoryFacts({ leaders: [e!], repeatedRequests: [] }).leaders as { ref: string }[])[0]!.ref).toBe("L1");
  });
});

describe("local picture checks (SA carousel-image-check, local half)", () => {
  const flat = () => sharp({ create: { width: 400, height: 500, channels: 3, background: "#808080" } }).png().toBuffer();
  /** A «scene»: many coloured shapes, different for each seed. */
  const noise = (seed: number) => {
    let x = seed;
    const r = (n: number) => { x = (x * 1103515245 + 12345) & 0x7fffffff; return x % n; };
    const shapes = Array.from({ length: 60 }, () => `<rect x="${r(400)}" y="${r(500)}" width="${20 + r(120)}" height="${20 + r(120)}" fill="rgb(${r(256)},${r(256)},${r(256)})"/>`).join("");
    return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="500"><rect width="400" height="500" fill="rgb(${r(256)},${r(256)},${r(256)})"/>${shapes}</svg>`)).png().toBuffer();
  };
  it("flat, detailed and duplicate pictures", async () => {
    expect(problemsOf(await measurePicture(await flat()), [])).toEqual(["flat"]);
    const a = await measurePicture(await noise(1));
    expect(problemsOf(a, [])).toEqual([]);
    expect(problemsOf(await measurePicture(await noise(1)), [a.hash])).toEqual(["duplicate"]);
  });
  it("a bad picture is drawn again once with the reason; the better one is kept; a check fault keeps the picture", async () => {
    const hints: (string | undefined)[] = [];
    const pics = [await flat(), await noise(7)];
    const kept: string[] = [];
    const r = await drawWithCheck(async (hint) => { hints.push(hint); return pics[hints.length - 1]!; }, async (b) => b, kept);
    expect(r.redrawn).toBe(true);
    expect(r.picture).toBe(pics[1]);
    expect(hints[1]).toMatch(/однотонной/u);
    expect(kept.length).toBe(1);
    const broken = await drawWithCheck(async () => Buffer.from("not an image"), async (b) => b, kept);
    expect(broken).toMatchObject({ redrawn: false, problems: [] });
  });
});

describe("plan goal reaches the idea generator (SA strategist «Customer input»)", () => {
  it("one line, at most 400 characters, empty → absent; the prompt reads facts.goal", () => {
    expect(planGoalFact("  Зимние  ритуалы\nдля новичков ")).toBe("Зимние ритуалы для новичков");
    expect(planGoalFact("   ")).toBeUndefined();
    expect(planGoalFact(undefined)).toBeUndefined();
    expect(planGoalFact("a".repeat(500))!.length).toBe(400);
    expect(IDEA_GENERATOR_PROMPT).toContain("facts.goal");
  });
});

describe("round 2: rewrite selection, carousel brief, vision helpers, Threads from idea", () => {
  it("weak ideas: under 60 on selling power or shareability, never a leader development, weakest first, at most 4", async () => {
    const { weakForRewrite, WEAK_BELOW } = await import("@/lib/content/d/idea-engine");
    expect(WEAK_BELOW).toBe(60);
    const w = weakForRewrite([
      { key: 0, sell: 80, viral: 70 }, { key: 1, sell: 40, viral: 70 }, { key: 2, sell: 30, viral: 20 }, { key: 3, sell: 10, viral: 10, lineage: "leader-rework" },
      { key: 4, sell: 55, viral: 59 }, { key: 5, sell: 59, viral: 50 }, { key: 6, sell: 58, viral: 58 },
    ]);
    expect(w.map((x) => x.key)).toEqual([2, 1, 5, 4]);
    expect(w[0]!.weak).toEqual(["selling power", "shareability"]);
    expect(w[1]!.weak).toEqual(["selling power"]);
    expect(weakForRewrite([{ key: 0, sell: 10, viral: 10 }], 0)).toEqual([]);
  });
  it("the carousel brief from an idea carries audience and emotion (SA ideaBrief), never the planner's proof (without analysis: as before)", async () => {
    const { ideaPlanLine } = await import("@/lib/content/carousel/composer");
    expect(ideaPlanLine({ title: "Блэкаут в спальне", hook: "Светло в 5 утра?", cta: "Напишите", details: {} })).toBe("Блэкаут в спальне. Хук: Светло в 5 утра?. Призыв: Напишите");
  });
  it("vision helpers: boxes are sanity-checked, batches of 4, hints are gate-safe", async () => {
    const pv = await import("@/lib/content/carousel/picture-vision");
    expect(pv.sensibleBox({ x0: 10, y0: 10, x1: 90, y1: 80 })).toEqual({ x0: 0.1, y0: 0.1, x1: 0.9, y1: 0.8 });
    expect(pv.sensibleBox({ x0: 50, y0: 50, x1: 52, y1: 52 })).toBeUndefined();
    expect(pv.sensibleBox({ x0: 60, y0: 10, x1: 20, y1: 80 })).toBeUndefined();
    expect(pv.visionBatches([1, 2, 3, 4, 5, 6, 7, 8, 9]).map((b) => b.length)).toEqual([4, 4, 1]);
    expect(Object.values(pv.VISION_REDRAW_HINT).some(textHasSpecialCategory)).toBe(false);
    expect(pv.imageVisionCheckEnabled({ CAROUSEL_IMAGE_CHECK: "0" })).toBe(false);
    expect(pv.imageVisionCheckEnabled({})).toBe(true);
  });
  it("Threads from idea: the analyst's text when there is one, else the hook, else the title", async () => {
    const { threadsDraftOf } = await import("@/lib/content/d/threads-from-idea");
    expect(threadsDraftOf({ title: "Заголовок", hook: "  Первая фраза  ", details: {} })).toMatchObject({ kind: "tip", text: "Первая фраза" });
    expect(threadsDraftOf({ title: "Заголовок", hook: "", details: null }).text).toBe("Заголовок");
  });
});
