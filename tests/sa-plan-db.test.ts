/**
 * «Собрать неделю» runs Social Assist's two-step plan end to end through the panel's gateway (fixture model, private test DB):
 * every free slot gets an SA idea of the slot's format with scores, analysis and texts (details.ie, SA's `copy` record), the Threads drafts
 * become Threads rows, the calls use SA's tiers and efforts, and the plan card is requested. PLAN_SA_TWO_STEP=0 keeps the old path.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { generatePost: "generate-post", generateCarousel: "generate-carousel" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let client: typeof import("@/lib/ai/client");
let envm: typeof import("@/lib/env");
const D = () => dbm.db();
const S = () => dbm.schema;

beforeAll(async () => {
  dbm = await import("@/lib/db"); client = await import("@/lib/ai/client"); envm = await import("@/lib/env");
  await import("@/lib/content/d/agents");
  await import("@/lib/content/d/idea-engine-agents");
  await import("@/lib/content/kinds");
});
afterAll(async () => { client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; envm.resetEnvCache();
  delete process.env.PLAN_SA_TWO_STEP;
  await resetAiDb();
});

const HOOKS = ["choice_ab", "mistake_n1", "myth_vs_truth", "before_after", "checklist", "how_to_fast", "mini_story", "behind_scenes", "question_pain", "comparison_price", "unpopular_opinion", "number_surprise"];
const FMT = ["reel", "carousel", "story", "photo"];
const text = (m: Record<string, any>) => { const c = m.messages[0].content; return typeof c === "string" ? c : c.map((b: { text?: string }) => b.text ?? "").join(""); };
let serial = 0;
const msg = (t: string) => ({ id: "m", type: "message", role: "assistant", model: "x", stop_reason: "end_turn", stop_sequence: null, content: [{ type: "text", text: t }], usage: { input_tokens: 100, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } });

function reply(p: Record<string, any>) {
  const u = text(p);
  if (u.startsWith("STRATEGIST TASK")) {
    const n = Number(/Write exactly (\d+) SHORT ideas/.exec(u)![1]);
    const lang = /Output language of every title[^:]*: (\w+)/.exec(u)![1];
    return msg(JSON.stringify({ ideas: Array.from({ length: n }, (_, i) => {
      const k = serial++;
      return {
        brand: "polar", title: `${lang === "ru" ? "Пар и тишина утром" : lang === "en" ? "Steam and silence at dawn" : "Tvaiks un klusums rītā"} ${String.fromCharCode(65 + (k % 26))}${Math.floor(k / 26) ? String.fromCharCode(97 + Math.floor(k / 26)) : ""}`, hook: lang === "ru" ? "Что слышно между заходами" : "Ko dzird starp iegājieniem", audience: "Rīgas apkaimes iedzīvotāji", emotion: "calm curiosity",
        proof: "a real photo of the pool", category: "rituāls", buyerStage: "awareness", cta: "Piesakies", plannedOffsetDays: i % 7, mix: "base",
        targets: [{ network: "instagram", format: FMT[i % 4] }, ...(i % 2 ? [{ network: "threads", kind: "question" }] : [{ network: "facebook", format: "post" }])],
        analysis: { segment: { who: "pilsētnieki", buyingPower: "mid", priceSensitivity: null }, motive: "curiosity", awareness: "problem", hook: { text: "Ko dzird", type: HOOKS[k % HOOKS.length] }, triggers: ["emotion"], emotionKind: "awe", behaviorFit: { motivation: 4, ability: 4, prompt: 3 }, cta: { kind: "dm", text: "Raksti" }, proofKind: "real_photo", whyItWorks: "Sajūtas.", risks: [], trendRefs: [], topicClass: "behind_scenes" },
        lineage: "none", leaderRef: "",
      };
    }) }));
  }
  if (u.startsWith("COPYWRITER TASK")) {
    const items = JSON.parse(u.slice(u.indexOf("Ideas (JSON data):\n") + 19).split("\n")[0]!) as { ref: number; targets: { network: string; format?: string; kind?: string }[] }[];
    return msg(JSON.stringify({ ideas: items.map((it) => ({ ref: it.ref, channels: it.targets.map((t) => t.network === "threads"
      ? { network: "threads", kind: t.kind, text: `Ko tu izvēlies pēc pirts: auksto ūdeni vai tēju ${it.ref}?`, topicTag: "pirts", pollOptions: null, photoBrief: null, replyIdea: "Mēs dzeram tēju" }
      : { network: t.network, format: t.format, text: `Teksts ${t.network} ${it.ref}: rīts klubā, tvaiks virs ūdens un klusums ${p.model}` }) })) }));
  }
  if (u.startsWith("REWRITE TASK")) return msg(JSON.stringify({ ideas: [] }));
  if (typeof p.system === "string" && p.system.startsWith("You are an independent reviewer")) {
    const n = (u.match(/"i":/g) ?? []).length;
    return msg(JSON.stringify(Array.from({ length: n }, (_, i) => ({ i, hook: 4, concrete: 4, share: 4, step: 4, brandFit: 4, season: 3 }))));
  }
  if (typeof p.system === "string" && p.system.startsWith("You are an independent editor")) {
    const n = (u.match(/"i":/g) ?? []).length;
    return msg(JSON.stringify(Array.from({ length: n }, (_, i) => ({ i, winner: "tie" }))));
  }
  // anything else (Threads week fill of the plan): no answer
  return msg("{}");
}

describe("«Собрать неделю» = SA two-step plan", () => {
  it("fills every free slot with an SA idea of the slot's format; scores, texts and Threads rows are stored; SA tiers and efforts", async () => {
    const f = fixture((p) => reply(p));
    client.setFixtureClient(f.client);
    const pl = await import("@/lib/content/d/plan");
    const owner = (await D().insert(S().users).values({ email: "o@t.l", name: "o", passwordHash: "x", role: "owner", job: "owner" as never }).returning())[0]!;
    const sess = { userId: owner.id, role: "owner", name: "T", job: "owner", businesses: ["polar", "homestory"], flags: { finance: false, health: false, export: false, approve: true }, approveLimitCents: null, features: {} } as never;
    const run = await pl.startPlanRun(sess, { businesses: ["polar"], weeks: 1, from: "2026-12-14", ie: true, networks: ["instagram", "facebook", "threads"] });
    const done = await pl.executePlanRun(run.id, { kind: "user", id: owner.id });
    expect(done.status).toBe("done");
    const ideas = await D().select().from(S().contentIdeas).where(eq(S().contentIdeas.planRunId, run.id));
    const plan = ideas.filter((i) => i.source === "plan");
    const w = (done.params as { windows: Record<string, { slots: { date: string; time: string; format: string }[] }> }).windows.polar;
    expect(plan.length).toBe(w.slots.length);
    const sa = plan.filter((i) => (i.details as { generator?: string }).generator === "sa_two_step");
    expect(sa.length).toBe(w.slots.length);
    for (const i of sa) {
      const ie = (i.details as { ie: { channels: { network: string; format?: string }[]; copy?: { writer: string }; scores: { sell: number } } }).ie;
      const ig = ie.channels.find((c) => c.network === "instagram")!;
      expect(ig.format).toBe(i.format === "post" ? "photo" : i.format);
      expect(ie.copy?.writer).toBeTruthy();
      expect(typeof ie.scores.sell).toBe("number");
    }
    // ONE language per run: nothing chosen = the brand default (lv for both brands), no Russian idea in the plan
    const langs = new Set(sa.map((i) => (i.details as { language: string }).language));
    expect([...langs]).toEqual(["lv"]);
    expect((done.params as { language?: string }).language).toBe("lv");
    expect(plan.some((i) => /[\u0400-\u04FF]/u.test(`${i.title} ${i.hook} ${i.cta}`))).toBe(false);
    // Threads drafts of the plan became Threads rows; analysis rows exist
    expect(ideas.filter((i) => i.source === "threads").length).toBeGreaterThan(0);
    expect((await D().select().from(S().ideaAnalysis)).length).toBe(sa.length);
    // SA's calls: strategist on the main model with effort medium + JSON schema; copywriter on the fast model with effort low
    const strat = f.calls.filter((c) => text(c.params).startsWith("STRATEGIST TASK") && text(c.params).includes("PANEL SLOTS MODE"));
    expect(strat.length).toBeGreaterThanOrEqual(1);
    expect(strat.every((c) => /Output language of every title[^:]*: lv\b/.test(text(c.params)))).toBe(true); // never a second (RU) call
    expect(strat[0]!.params.output_config.effort).toBe("medium");
    expect(strat[0]!.params.output_config.format.type).toBe("json_schema");
    expect(strat[0]!.params.model).toBe(envm.env().ANTHROPIC_MODEL);
    const writer = f.calls.find((c) => text(c.params).startsWith("COPYWRITER TASK") && c.params.model === envm.env().ANTHROPIC_MODEL_FAST)!;
    expect(writer.params.output_config.effort).toBe("low");
    // the plan card waits in «Решения»
    expect((await D().select().from(S().approvals).where(eq(S().approvals.kind, "content.plan"))).length).toBe(1);
  });

  it("a photo post of an SA idea keeps the copywriter's caption (planCaptionOf); other formats and other ideas do not", async () => {
    const ins = async (details: Record<string, unknown>, format: "post" | "reel" = "post") => (await D().insert(S().contentIdeas).values({ business: "polar", title: "T", format, pillar: "experience", hook: "h", status: "planned", source: "plan", details }).returning())[0]!.id;
    const posts = await import("@/lib/posts");
    const ie = { channels: [{ network: "instagram", format: "photo", text: "Rīts klubā: tvaiks virs ūdens." }] };
    expect(await posts.planCaptionOf(await ins({ generator: "sa_two_step", ie }))).toBe("Rīts klubā: tvaiks virs ūdens.");
    expect(await posts.planCaptionOf(await ins({ generator: "content_idea_generator", ie }))).toBeNull();
    expect(await posts.planCaptionOf(await ins({ generator: "sa_two_step", ie: { channels: [{ network: "instagram", format: "reel", text: "brief" }] } }, "reel"))).toBeNull();
  });

  it("trend cards the SA way: 45 days, at most 8, the owner's and the niche's first, no ageing twice, no health sentences", async () => {
    const { saPlanTrends } = await import("@/lib/content/sa/panel-plan");
    const now = new Date("2026-12-07T10:00:00Z");
    const day = (n: number) => new Date(now.getTime() - n * 86_400_000);
    await D().insert(S().trendCards).values([
      ...Array.from({ length: 8 }, (_, i) => ({ business: null, level: "general", kind: "google", title: `Vispārēja tēma ${i}`, observedAt: day(i + 1), evidence: { traffic: "10K+" } })),
      { business: "polar" as const, level: "niche", kind: "google", title: "Ziemas peldes Piņķos", observedAt: day(30), evidence: {} },
      { business: "polar" as const, level: "niche", kind: "google", title: "Veca tēma", observedAt: day(50), evidence: {} },
      { business: "polar" as const, level: "niche", kind: "google", title: "Как снизить давление после бани", observedAt: day(2), evidence: {} },
    ]);
    const cards = await saPlanTrends("polar", now);
    expect(cards).toHaveLength(8);
    expect(cards[0]!.title).toBe("Ziemas peldes Piņķos");
    expect(cards.some((c) => c.title === "Veca tēma" || /давлен/.test(c.title))).toBe(false);
    expect(cards.every((c) => c.brand === "polar")).toBe(true);
  });
});


const sessOf = async () => {
  const owner = (await D().insert(S().users).values({ email: "o@t.l", name: "o", passwordHash: "x", role: "owner", job: "owner" as never }).returning())[0]!;
  return { owner, sess: { userId: owner.id, role: "owner", name: "T", job: "owner", businesses: ["polar", "homestory"], flags: { finance: false, health: false, export: false, approve: true }, approveLimitCents: null, features: {} } as never };
};
const promptLangs = (calls: { params: Record<string, any> }[]) => calls.map((c) => text(c.params)).filter((t) => t.startsWith("STRATEGIST TASK")).map((t) => /Output language of every title[^:]*: (\w+)/.exec(t)![1]);

describe("one output language per plan run (07.12, SA input.language)", () => {
  for (const lang of ["lv", "ru", "en"] as const) {
    it(`language ${lang}: every idea, every strategist call and the Threads week are in ${lang}; params keep it`, async () => {
      const f = fixture((p) => reply(p));
      client.setFixtureClient(f.client);
      const pl = await import("@/lib/content/d/plan");
      const { owner, sess } = await sessOf();
      const run = await pl.startPlanRun(sess, { businesses: ["polar"], weeks: 1, from: "2026-12-14", ie: true, networks: ["instagram", "facebook", "threads"], language: lang });
      expect((run.params as { language?: string }).language).toBe(lang);
      const done = await pl.executePlanRun(run.id, { kind: "user", id: owner.id });
      expect(done.status).toBe("done");
      const plan = (await D().select().from(S().contentIdeas).where(eq(S().contentIdeas.planRunId, run.id))).filter((i) => i.source === "plan");
      expect(plan.length).toBeGreaterThan(0);
      expect(new Set(plan.map((i) => (i.details as { language: string }).language))).toEqual(new Set([lang]));
      if (lang !== "ru") expect(plan.some((i) => /[\u0400-\u04FF]/u.test(`${i.title} ${i.hook} ${i.cta} ${(i.details as { caption_draft?: string }).caption_draft ?? ""}`))).toBe(false);
      // plan calls and the Threads week (a later call of the same run) use the plan language
      const langs = promptLangs(f.calls);
      expect(langs.length).toBeGreaterThanOrEqual(2);
      expect(new Set(langs)).toEqual(new Set([lang]));
    });
  }

  it("no model answer at all: a ru plan keeps the Russian placeholders; a lv plan leaves the slots empty and says why (no Russian text in it)", async () => {
    client.setFixtureClient(fixture(() => msg("{}")).client);
    const pl = await import("@/lib/content/d/plan");
    const { owner, sess } = await sessOf();
    for (const lang of ["lv", "ru"] as const) {
      const run = await pl.startPlanRun(sess, { businesses: ["polar"], weeks: 1, from: lang === "lv" ? "2026-12-14" : "2026-12-21", ie: true, language: lang });
      const done = await pl.executePlanRun(run.id, { kind: "user", id: owner.id });
      expect(done.status).toBe("done");
      const rows = (await D().select().from(S().contentIdeas).where(eq(S().contentIdeas.planRunId, run.id))).filter((i) => i.source !== "threads");
      const note = (done.result as { perBusiness: Record<string, { note?: string }> }).perBusiness.polar.note ?? "";
      if (lang === "lv") { expect(rows).toHaveLength(0); expect(note).toMatch(/LV/); expect(note).toMatch(/только на русском/); }
      else { expect(rows.length).toBeGreaterThan(0); expect(rows.every((i) => (i.details as { language?: string }).language === "ru")).toBe(true); }
    }
  });

  it("rotateIn: a plan in lv / en never gets Russian placeholders between real ideas; ru does (tagged ru)", async () => {
    const { rotateIn } = await import("@/lib/content/d/plan-data");
    const pure = await import("@/lib/content/d/pure");
    const input = { business: "polar" as const, rubrics: pure.DEFAULT_RUBRICS.polar, slots: [{ date: "2026-12-15", time: "19:00", format: "post" as const }], usedTitles: new Set<string>(), cta: "" };
    expect(rotateIn("lv", input)).toEqual([]);
    expect(rotateIn("en", input)).toEqual([]);
    const ru = rotateIn("ru", input);
    expect(ru).toHaveLength(1);
    expect((ru[0]!.details as { language: string }).language).toBe("ru");
  });

  it("default selection: nothing chosen = the brand's first language, else lv; a choice wins; old runs without language keep working", async () => {
    const { resolvePlanLanguage } = await import("@/lib/content/d/plan-language");
    expect(resolvePlanLanguage(undefined, undefined)).toBe("lv");
    expect(resolvePlanLanguage(null, [])).toBe("lv");
    expect(resolvePlanLanguage(undefined, ["ru", "lv"])).toBe("ru");
    expect(resolvePlanLanguage("en", ["ru"])).toBe("en");
    expect(resolvePlanLanguage("de", ["en"])).toBe("en");
    const pl = await import("@/lib/content/d/plan");
    const { sess } = await sessOf();
    for (const biz of ["polar", "homestory"] as const) {
      const run = await pl.startPlanRun(sess, { businesses: [biz], weeks: 1, from: biz === "polar" ? "2026-12-28" : "2027-01-04" });
      expect((run.params as { language?: string }).language).toBe("lv");
    }
  });
});
