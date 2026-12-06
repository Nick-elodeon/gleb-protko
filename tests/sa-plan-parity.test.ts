/**
 * Parity with Social Assist's two-step plan (sa-full/src/server/plan-two-step*.ts, idea-judge.ts, plan-copy-judge.ts):
 * the same steps in the same order, the same tiers (SA models), efforts, token ceilings and the same task texts; plus the panel's
 * slot grid and languages. No network: the provider is a fake (`setSaCallFake`).
 */
import { describe, it, expect, afterEach } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { setSaCallFake, type SaCall } from "@/lib/content/sa/call";
import { runTwoStepPlan, assignPanelSlots, maxTokens } from "@/lib/content/sa/two-step";
import { judgePrompt, judgeSystem } from "@/lib/content/sa/idea-judge";
import { strategistPrompt, copywriterPrompt, rewritePrompt, poolSize } from "@/lib/content/sa/prompts";
import { slotLanguages, saGroups } from "@/lib/content/sa/panel-plan";
import { textHasSpecialCategory } from "@/lib/ai/classes";
import { IDEA_MEMORY_V1 } from "@/lib/content/d/idea-memory";
import type { PlanRequest } from "@/lib/content/sa/plan-v2";

const SA = "/home/claude/gp/sa-full/src";
const haveSa = existsSync(SA);
afterEach(() => setSaCallFake(null));

const HOOKS = ["choice_ab", "mistake_n1", "myth_vs_truth", "before_after", "checklist", "how_to_fast", "mini_story", "behind_scenes", "question_pain", "comparison_price", "unpopular_opinion", "number_surprise"];
const FORMATS = ["reel", "carousel", "story", "photo"];
const TOPICS = ["Blackout spalnai", "Lina aizkari viesistabai", "Kā izmērīt logu", "Tīrīšana pirms svētkiem", "Gaisma darba stūrī", "Aizkaru garums", "Audumu paraugi", "Montāža vienā dienā", "Ziemas siltums", "Dabīgie audumi", "Krāsu izvēle", "Bērnistabas aizkari"];

function strategistIdeas(count: number, offset = 0) {
  return Array.from({ length: count }, (_, i) => ({
    brand: "homestory", title: `${TOPICS[(i + offset) % TOPICS.length]} ${String.fromCharCode(65 + i + offset)}`, hook: `Pirmā rinda par tēmu ${i + offset}`, audience: "Rīgas dzīvokļu īpašnieki", emotion: "curiosity and calm",
    proof: "a real photo from a fitting", category: "padoms", buyerStage: "consideration", cta: "Uzraksti mums", plannedOffsetDays: i % 7, mix: "base",
    targets: [{ network: "instagram", format: FORMATS[i % 4] }, ...(i % 2 ? [{ network: "threads", kind: "question" }] : [])],
    analysis: { segment: { who: "dzīvokļu īpašnieki", buyingPower: "mid", priceSensitivity: "mid" }, motive: "avoid_mistake", awareness: "solution", hook: { text: "Pirmā rinda", type: HOOKS[(i + offset) % HOOKS.length] }, triggers: ["practical"], emotionKind: "curiosity", behaviorFit: { motivation: 4, ability: 4, prompt: 3 }, cta: { kind: "dm", text: "Uzraksti" }, proofKind: "real_photo", whyItWorks: "Concrete.", risks: [], trendRefs: [], topicClass: "diy_howto" },
    lineage: "none", leaderRef: "",
  }));
}

function fakeProvider(calls: SaCall[], o: { judge?: number } = {}) {
  setSaCallFake(async (c) => {
    calls.push(c);
    if (c.user.startsWith("STRATEGIST TASK")) { const n = Number(/Write exactly (\d+) SHORT ideas/.exec(c.user)![1]); return { text: JSON.stringify({ ideas: strategistIdeas(n) }), model: "m", costCents: 1 }; }
    if (c.user.startsWith("REWRITE TASK")) { const n = (c.user.match(/"weak":/g) ?? []).length; return { text: JSON.stringify({ ideas: strategistIdeas(n, 20) }), model: "m", costCents: 1 }; }
    if (c.user.startsWith("COPYWRITER TASK")) {
      const items = JSON.parse(c.user.slice(c.user.indexOf("Ideas (JSON data):\n") + 19).split("\n")[0]!) as { ref: number; targets: { network: string; format?: string; kind?: string }[] }[];
      return { text: JSON.stringify({ ideas: items.map((it) => ({ ref: it.ref, channels: it.targets.map((t) => t.network === "threads" ? { network: "threads", kind: t.kind, text: `Kuru aizkaru tu izvēlētos guļamistabai ${it.ref} un kāpēc tieši tādu?`, topicTag: "aizkari", pollOptions: null, photoBrief: null, replyIdea: "Mēs atbildam" } : { network: t.network, format: t.format, text: `Teksts ${c.tier} idejai ${it.ref} par aizkariem un gaismu mājās` }) })) }), model: c.tier, costCents: 1 };
    }
    if (c.system === judgeSystem) { const n = (c.user.match(/"i":/g) ?? []).length; return { text: JSON.stringify(Array.from({ length: n }, (_, i) => ({ i, hook: o.judge ?? 4, concrete: o.judge ?? 4, share: o.judge ?? 4, step: 4, brandFit: 4, season: 3, note: "ok" }))), model: "j", costCents: 0 }; }
    // pair judge
    const n = (c.user.match(/"i":/g) ?? []).length;
    return { text: JSON.stringify(Array.from({ length: n }, (_, i) => ({ i, winner: "A" }))), model: "j", costCents: 0 };
  });
}

const input = (count: number): PlanRequest => ({ brand: "homestory", ideaCount: count, weeks: 1, goal: "Vairāk pieteikumu uz mērīšanu decembrī", audienceNotes: "", language: "lv", networks: ["instagram", "facebook", "threads"] });
const snap = { slug: "homestory", name: "HomeStory", locale: "lv", websiteUrl: null, kit: { voice: "silts, lietišķs" } };

describe("SA two-step plan: steps, tiers and efforts as in SA", () => {
  it("strategist (main, medium, pool 1.5×) → judge (fast, low) → copywriter (fast, low) + shadow (main, medium) → pair judge (fast, low)", async () => {
    const calls: SaCall[] = [];
    fakeProvider(calls);
    const { plan, summary } = await runTwoStepPlan({ call: { business: "homestory" }, input: input(6), snapshots: [snap], brands: ["homestory"], research: "", trends: [], leaders: [], own: new Map(), now: new Date("2026-12-07T10:00:00Z"), random: () => 0.9 });
    expect(plan).toHaveLength(6);
    expect(summary.pool).toBe(poolSize(6));
    const kinds = calls.map((c) => c.user.startsWith("STRATEGIST") ? "strategist" : c.user.startsWith("COPYWRITER") ? `copy:${c.tier}` : c.user.startsWith("REWRITE") ? "rewrite" : c.system === judgeSystem ? "judge" : "pairs");
    expect(kinds[0]).toBe("strategist");
    expect(kinds[1]).toBe("judge");
    expect(kinds).toContain("copy:fast");
    expect(kinds).toContain("copy:main");
    expect(kinds[kinds.length - 1]).toBe("pairs");
    const strat = calls[0]!;
    expect([strat.tier, strat.effort, strat.maxTokens, strat.timeoutMs]).toEqual(["main", "medium", maxTokens.strategist(poolSize(6)), 170_000]);
    expect(strat.schema).toBeTruthy();
    expect(strat.system.startsWith(IDEA_MEMORY_V1)).toBe(true);
    expect(strat.system).toContain("# BRAND BLOCK");
    const judge = calls[1]!;
    expect([judge.tier, judge.effort, judge.maxTokens, judge.timeoutMs]).toEqual(["fast", "low", 4000, 45_000]);
    const writer = calls.find((c) => c.user.startsWith("COPYWRITER") && c.tier === "fast")!;
    expect([writer.effort, writer.maxTokens]).toEqual(["low", maxTokens.copy(6)]);
    const shadow = calls.find((c) => c.user.startsWith("COPYWRITER") && c.tier === "main")!;
    expect(shadow.effort).toBe("medium");
    const pairs = calls[calls.length - 1]!;
    expect([pairs.tier, pairs.effort, pairs.maxTokens]).toEqual(["fast", "low", 3000]);
    // every idea has scores and SA's copy record
    for (const idea of plan) { expect(idea.ie.scores.sell).toBeGreaterThanOrEqual(0); expect(idea.ie.copy?.writer).toBeTruthy(); expect(idea.ie.textVersion).toBe(7); }
  });

  it("ideas under 60 get one rewrite pass (SA WEAK_BELOW, PLAN_REWRITE_MAX 4) by the main tier", async () => {
    const calls: SaCall[] = [];
    fakeProvider(calls, { judge: 1 });
    await runTwoStepPlan({ call: {}, input: input(6), snapshots: [snap], brands: ["homestory"], research: "", trends: [], leaders: [], own: new Map(), now: new Date("2026-12-07T10:00:00Z") });
    const rw = calls.find((c) => c.user.startsWith("REWRITE TASK"));
    expect(rw).toBeTruthy();
    expect([rw!.tier, rw!.effort]).toEqual(["main", "medium"]);
    expect((rw!.user.match(/"weak":/g) ?? []).length).toBeLessThanOrEqual(4);
  });

  it("panel slots: the strategist sees the grid and every chosen idea lands in its own slot of the same format", async () => {
    const calls: SaCall[] = [];
    fakeProvider(calls);
    const slots = [{ day: 0, time: "10:00", format: "reel" as const }, { day: 1, time: "18:00", format: "carousel" as const }, { day: 2, time: "09:00", format: "story" as const }, { day: 3, time: "12:00", format: "post" as const }];
    const { plan } = await runTwoStepPlan({ call: {}, input: input(4), snapshots: [snap], brands: ["homestory"], research: "", trends: [], leaders: [], own: new Map(), now: new Date("2026-12-07T10:00:00Z"), slots: { slots } });
    expect(calls[0]!.user).toContain("PANEL SLOTS MODE");
    const used = (plan as { slotIndex?: number }[]).map((p) => p.slotIndex).sort();
    expect(used).toEqual([0, 1, 2, 3]);
    for (const idea of plan as (typeof plan[number] & { slotIndex: number })[]) {
      const ig = idea.ie.channels.find((c) => c.network === "instagram")!;
      expect(ig.network === "instagram" && ig.format).toBe(slots[idea.slotIndex]!.format === "post" ? "photo" : slots[idea.slotIndex]!.format);
      expect(idea.plannedOffsetDays).toBe(slots[idea.slotIndex]!.day);
    }
  });

  it("assignPanelSlots prefers the same format, then the nearest day", () => {
    const d = (format: string, day: number) => ({ plannedOffsetDays: day, hook: "h", ie: { channels: [{ network: "instagram", format, text: "t" }] } }) as never;
    const out = assignPanelSlots([d("reel", 5), d("story", 0)], { slots: [{ day: 0, time: "09:00", format: "story" }, { day: 4, time: "18:00", format: "reel" }] });
    expect(out.map((x) => x.slotIndex)).toEqual([1, 0]);
  });
});

describe("SA texts byte for byte", () => {
  const body = (src: string, start: string) => { const a = src.indexOf(start); const b = src.indexOf("\n}\n", a); return src.slice(a, b); };
  it.skipIf(!haveSa)("strategist, copywriter, rewrite, judge and pair-judge texts equal SA's", () => {
    const saP = readFileSync(`${SA}/server/plan-two-step-prompts.ts`, "utf8");
    const pnP = readFileSync("src/lib/content/sa/prompts.ts", "utf8");
    const norm = (t: string) => t.replace(/\$\{options\.creator \? `\\n\$\{creatorPlanRules\}` : ''\}/g, "").replace(/\$\{creator \? `\\n\$\{creatorPlanRules\}` : ''\}/g, "")
      .replace(/\$\{options\.slots \? `\\n\$\{slotsStrategistRules\(options\.slots, input\.ideaCount\)\}` : ''\}/g, "").replace(/; slots\?: PanelSlotsSpec/g, "");
    for (const fn of ["export function strategistPrompt", "export function copywriterPrompt", "export function rewritePrompt", "export function threadsWeekStrategistRules", "export function threadsWeekCopyRules", "export function brandBlockText(", "const TARGET_RULES", "export const poolSize"]) {
      expect(norm(body(pnP, fn)).replace("PlanBrandSnapshot", "GenerationBrandSnapshot"), fn).toBe(norm(body(saP, fn)));
    }
    const saJ = readFileSync(`${SA}/server/idea-judge.ts`, "utf8"), pnJ = readFileSync("src/lib/content/sa/idea-judge.ts", "utf8");
    expect(body(pnJ, "export function judgePrompt")).toBe(body(saJ, "export function judgePrompt"));
    expect(body(pnJ, "export const judgeSystem")).toBe(body(saJ, "export const judgeSystem"));
    expect(readFileSync("src/lib/content/sa/copy-judge.ts", "utf8").replace("'../ie/schema'", "'@/lib/idea-engine/schema'")).toBe(readFileSync(`${SA}/server/plan-copy-judge.ts`, "utf8"));
    expect(readFileSync("src/lib/content/sa/threads-format.ts", "utf8")).toBe(readFileSync(`${SA}/lib/threads-format.ts`, "utf8"));
  });

  it("no task text trips the gateway's health-word refusal", () => {
    const s = [strategistPrompt(input(6), ["homestory"], ["instagram", "facebook", "threads"], 9, "", [], true, new Date(), { slots: { slots: [{ day: 0, time: "10:00", format: "reel" }] } }),
      copywriterPrompt(input(6), [], new Date(), false, undefined, true), rewritePrompt(input(6), ["homestory"], ["instagram"], [], new Date()), judgeSystem, judgePrompt([], "lv", "")];
    for (const t of s) expect(textHasSpecialCategory(t)).toBe(false);
  });
});

describe("panel grid: languages and calls", () => {
  it("RU share spread inside each format; at most 16 slots a call", () => {
    const slots = Array.from({ length: 10 }, (_, i) => ({ date: `2026-12-${String(7 + (i % 7)).padStart(2, "0")}`, time: `1${i % 10}:00`, format: (["story", "story", "post", "carousel", "reel"] as const)[i % 5] }));
    const langs = slotLanguages(slots, 0.5);
    expect(langs.filter((l) => l === "ru")).toHaveLength(5);
    expect(slotLanguages(slots, 0).every((l) => l === "lv")).toBe(true);
    const many = Array.from({ length: 40 }, (_, i) => ({ date: `2026-12-${String(7 + Math.floor(i / 2)).padStart(2, "0")}`, time: i % 2 ? "18:00" : "10:00", format: "story" as const }));
    const groups = saGroups(many, many.map(() => "lv" as const), "2026-12-07", 28);
    expect(groups.every((g) => g.slots.length <= 16)).toBe(true);
    expect(groups.reduce((n, g) => n + g.slots.length, 0)).toBe(40);
  });
});

describe("carousel from an SA plan idea", () => {
  it("the carousel request is SA's ideaBrief: title, hook, audience, emotion, CTA", async () => {
    const { richIdeaBrief } = await import("@/lib/content/d/pure");
    const brief = richIdeaBrief({ title: "T", hook: "H", cta: "C", format: "carousel", details: { generator: "sa_two_step", audience: "A", emotion: "E", caption_draft: "x" } });
    expect(brief).toBe("T\n\nH\n\nA\n\nE\n\nC");
  });
});

describe("carousel composer = SA text", () => {
  it.skipIf(!haveSa)("CAROUSEL_SYSTEM_V2 byte for byte, policy V15 as SA business, task rules from SA", async () => {
    const { CAROUSEL_SYSTEM_V2, saTaskRules } = await import("@/lib/content/carousel/sa-system");
    const src = readFileSync(`${SA}/server/carousel-memory.ts`, "utf8");
    const a = src.indexOf("export const CAROUSEL_SYSTEM_V2 = ["), b = src.indexOf("].join('\\n');", a);
    const lines = [...src.slice(a, b).matchAll(/^  '((?:[^'\\]|\\.)*)',$/gmu)].map((m) => m[1]!.replace(/\\'/g, "'"));
    expect(CAROUSEL_SYSTEM_V2.split("\n")).toEqual(lines);
    const { carouselCompositionPolicy } = await import("@/lib/content-core/carousel-composition-policy");
    expect(carouselCompositionPolicy("lv").version).toBe(15);
    const { INSTRUCTIONS } = await import("@/lib/content/carousel/composer");
    expect(INSTRUCTIONS).toContain(CAROUSEL_SYSTEM_V2);
    const composer = readFileSync(`${SA}/server/anthropic-carousel-composer.ts`, "utf8");
    for (const line of saTaskRules({ designKnowledge: true, catalog: true, revisionInstructions: "x", revisionBase: true })) expect(composer.replace(/\\'/g, "'")).toContain(line);
  });
});

describe("story frame = SA renderStoryFrame", () => {
  it("a 4:5 slide sits whole between 250 and 1580 px on a blurred copy; a 9:16 slide is the frame itself", async () => {
    const sharp = (await import("sharp")).default;
    const { toStoryJpeg } = await import("@/lib/content/carousel/render");
    const red = await sharp({ create: { width: 1080, height: 1350, channels: 3, background: "#ff0000" } }).png().toBuffer();
    const out = await toStoryJpeg(red);
    const meta = await sharp(out).metadata();
    expect([meta.width, meta.height, meta.format]).toEqual([1080, 1920, "jpeg"]);
    const px = async (x: number, y: number) => { const { data } = await sharp(out).extract({ left: x, top: y, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true }); return [...data]; };
    expect((await px(540, 900))[0]).toBeGreaterThan(200); // the slide itself
    expect((await px(540, 100))[0]).toBeLessThan(200); // darkened copy above the safe zone
    const tall = await sharp({ create: { width: 1080, height: 1920, channels: 3, background: "#00ff00" } }).png().toBuffer();
    expect((await sharp(await toStoryJpeg(tall)).extract({ left: 540, top: 50, width: 1, height: 1 }).raw().toBuffer())[1]).toBeGreaterThan(200);
  });
});
