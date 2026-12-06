/**
 * A4 / A5 / A6 (sa-gap): the slot takes the best of its candidates by 0.4·sell + 0.35·viral + 0.25·trend; IDEA_MEMORY_V1 opens the
 * idea prompts; «Разобрать идею» / «Оценить неделю» analyse ideas that are already in the plan (scores, analysis row, Threads row)
 * without touching day, format or post. Fixture model only, private test DB.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture } from "./ai-setup";

useTestEnv();
// the panel's earlier idea-engine path (slot generator + analyst); «Собрать неделю» now runs SA's two-step plan (tests/sa-plan-db.test.ts)
process.env.PLAN_SA_TWO_STEP = "0";
const MEMORY_HASH = "8cd18bd082ecf95bb1bd845ead4e03aeb68d0d8c233fe61730152fe75eac29f6";
const enqueue = vi.fn(async () => "job");
vi.mock("@/lib/queue", () => ({ Q: { generatePost: "generate-post", generateCarousel: "generate-carousel", ideaAnalyse: "idea-analyse" }, enqueue: (...a: unknown[]) => (enqueue as (...x: unknown[]) => unknown)(...a), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let client: typeof import("@/lib/ai/client");
let envm: typeof import("@/lib/env");
const D = () => dbm.db();
const S = () => dbm.schema;
type Sess = import("@/lib/auth").Session;
const sess = (userId: string, businesses: ("polar" | "homestory")[] = ["polar", "homestory"]): Sess =>
  ({ userId, role: "owner", name: "T", job: "owner" as never, businesses, flags: { finance: false, health: false, export: false, approve: true }, approveLimitCents: null, features: {} }) as Sess;
let owner: Sess;

beforeAll(async () => {
  dbm = await import("@/lib/db"); client = await import("@/lib/ai/client"); envm = await import("@/lib/env");
  await import("@/lib/content/d/agents");
  await import("@/lib/content/d/idea-engine-agents");
  await import("@/lib/content/kinds");
});
afterAll(async () => { client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; envm.resetEnvCache();
  await resetAiDb();
  (await import("@/lib/content/d/idea-engine")).resetOwnStatsCache();
  const [o] = await D().insert(S().users).values({ email: "o@t.l", name: "o", passwordHash: "x", role: "owner", job: "owner" as never }).returning();
  owner = sess(o.id);
  client.setFixtureClient(null);
  enqueue.mockClear();
  topic = 0;
});

// ------------------------------------------------------------------ fixture model

const factsOf = (params: Record<string, any>) => {
  const msg = params.messages[0].content;
  const text = typeof msg === "string" ? msg : (msg as { type: string; text?: string }[]).filter((b) => b.type === "text").map((b) => b.text).join("");
  const m = /Факты \(JSON, доверенные\):\n([\s\S]*?)(?:\n\nВходящие тексты|$)/.exec(text);
  return JSON.parse(m![1]) as Record<string, any>;
};
const RUB_FOR: Record<string, string[]> = { story: ["experience", "community", "results"], post: ["education", "community", "experience"], carousel: ["education", "experience", "results"], reel: ["community", "experience", "education"] };
const HOOKS = ["contrast", "process", "question", "mistake", "pov", "local", "myth", "before_after", "number_fact"] as const;
const TOPICS = ["Пар над купелью в снег", "Ковш на камни: звук и пар", "Термометр у воды утром", "Дорога в Пиньки в темноте", "Чай после холода", "Тишина перед входом", "Дыхание с тренером", "Полотенца и правила", "Лёд на краю купели", "Утро до рассвета", "Сауна и пауза", "Первый вход: шаги", "Что взять с собой", "Свет в окнах клуба", "Снег на скамье", "Вечерний пар", "Ритм недели", "Команда готовит воду", "Камни прогреты", "Вход со спины", "Ветер и вода", "Звук капель", "Рассвет над водой", "Деревянный пол", "Холодные ладони", "Тёплый халат", "Пар в фонаре"];
let topic = 0;
function generatorReply(params: Record<string, any>) {
  const f = factsOf(params);
  const leaders = (f.leaders ?? []) as { ref: string }[];
  let k = 0;
  return {
    candidates: (f.slots as { slot: number; format: string }[]).flatMap((s) => [0, 1, 2].map((j) => {
      const t = `${TOPICS[topic % TOPICS.length]}${topic >= TOPICS.length ? ` ${topic}` : ""}`;
      topic++;
      const lineage = leaders.length && k < 3 ? (k === 0 ? "leader-rework" : "leader-similar") : "none";
      const c = {
        slot: s.slot, rubric: RUB_FOR[s.format][j], language: k % 3 === 2 ? "lv" : "ru", title: t, angle: "угол", hook_type: HOOKS[(k + j) % HOOKS.length], hook: `${t}: показываем, как есть`,
        format_plan: s.format === "carousel" ? { slides: [{ n: 1, role: "hook", headline: t, body: "" }] } : s.format === "reel" ? { reel: [{ sec: 0, shot: "пар", onscreen: t, voice: "" }] } : {},
        caption_draft: `${t}. Подпись.`, cta: { type: "save", text: "Сохраните" }, why_it_works: "потому что", evidence_refs: [], effort: "low", materials: { pool_ids: [], shots_needed: [] },
        self_scores: { hook: 5 - j, specificity: 4, proof: 3, local: 4, novelty: 4 }, compliance_notes: "", lineage, leader_ref: lineage === "none" ? "" : "L1",
      };
      k++;
      return c;
    })),
  };
}
/** Analyst: alternatives (texts=false) look like strong selling ideas, the chosen ones like weak ones (to force A4 swaps). */
function analystReply(params: Record<string, any>) {
  const f = factsOf(params);
  return {
    ideas: (f.ideas as { n: number; title: string; hook: string; texts?: boolean }[]).map((i) => {
      const alt = i.texts === false;
      return {
        n: i.n, mix: "base",
        analysis: {
          segment: { who: "Гости клуба", buyingPower: alt ? "premium" : "unknown", priceSensitivity: alt ? "low" : null }, motive: "curiosity", jtbd: "когда холодно, хочу тепла", awareness: alt ? "most" : "unaware",
          hook: { text: i.hook, type: "mini_story" }, triggers: alt ? ["story", "practical", "social_currency"] : [], emotionKind: alt ? "joy" : null, behaviorFit: { motivation: 4, ability: alt ? 5 : 1, prompt: 3 },
          cta: { kind: alt ? "dm" : "none", text: "Напишите нам" }, proofKind: alt ? "catalog_price" : "none", whyItWorks: "Ритуал", risks: [], trendRefs: [], topicClass: "inspiration",
        },
        facebook: { format: "post", text: `${i.title}. А вы бывали у нас зимой?` },
        threads: { kind: "question", text: "Пар или холодная вода — с чего начинаете?", topicTag: "сауна", pollOptions: null, photoBrief: null, replyIdea: null },
      };
    }),
  };
}
const judgeReply = (params: Record<string, any>) => ({ scores: (factsOf(params).items as { n: number }[]).map((i) => ({ n: i.n, hook: 3, concrete: 3, share: 3, step: 3, brandFit: 4, season: 3 })) });
const sys = (params: Record<string, any>) => JSON.stringify(params.system ?? "");
function model(o: { analystDown?: boolean } = {}) {
  return fixture((params) => {
    if (sys(params).includes("аналитик поведения")) { if (o.analystDown) throw new Error("down"); return analystReply(params); }
    if (sys(params).includes("строгий редактор")) return judgeReply(params);
    if (JSON.stringify(params.tools ?? []).includes("candidates")) return generatorReply(params);
    return { ideas: [] };
  });
}

describe("pure parts", () => {
  it("pickByValue keeps the generator's choice unless an alternative is clearly better", async () => {
    const { pickByValue } = await import("@/lib/content/d/idea-engine");
    expect(pickByValue([50, 51, 49])).toBe(0);
    expect(pickByValue([50, 60, 70])).toBe(2);
    expect(pickByValue([null, 90])).toBe(0);
    expect(pickByValue([50, null, 53])).toBe(2);
    expect(pickByValue([50])).toBe(0);
  });
  it("swapWithAlternative keeps date, time and format; the old idea becomes the first alternative", async () => {
    const { swapWithAlternative } = await import("@/lib/content/d/idea-engine");
    const d = { date: "2026-12-08", time: "18:00", format: "reel" as const, rubric: "experience", pillar: "experience" as const, title: "Старая", hook: "h", cta: "c", why: "w", source: "plan" as const, placeholder: false,
      details: { generator: "content_idea_generator", caption_draft: "старый текст", alternatives: [{ title: "Новая", hook: "nh", cta: "nc", why: "nw", rubric: "education", caption_draft: "новый текст" }, { title: "Третья", rubric: "community" }] } };
    const n = swapWithAlternative(d, 0, (r) => (r === "education" ? "education" : undefined));
    expect(n).toMatchObject({ date: "2026-12-08", time: "18:00", format: "reel", title: "Новая", hook: "nh", rubric: "education", pillar: "education" });
    const det = n.details as Record<string, any>;
    expect(det.generator).toBe("content_idea_generator");
    expect(det.caption_draft).toBe("новый текст");
    expect(det.alternatives.map((a: { title: string }) => a.title)).toEqual(["Старая", "Третья"]);
    expect(det.alternatives[0].caption_draft).toBe("старый текст");
  });
  it("queuedMark expires after 30 minutes", async () => {
    const { queuedMark } = await import("@/lib/content/d/idea-queued");
    const at = new Date("2026-12-06T10:00:00Z");
    expect(queuedMark({ ieQueued: { at: at.toISOString(), batch: "b" } }, at.getTime() + 60_000)?.batch).toBe("b");
    expect(queuedMark({ ieQueued: { at: at.toISOString(), batch: "b" } }, at.getTime() + 31 * 60_000)).toBeNull();
    expect(queuedMark({})).toBeNull();
  });
});

describe("IDEA_MEMORY_V1 (A5)", () => {
  it("is pinned, brand-free, passes the AI gateway and opens the generator and analyst prompts", async () => {
    const { IDEA_MEMORY_V1 } = await import("@/lib/content/d/idea-memory");
    const { textHasSpecialCategory } = await import("@/lib/ai/classes");
    const { hookTypes, motives } = await import("@/lib/content/ie/taxonomy");
    expect(createHash("sha256").update(IDEA_MEMORY_V1).digest("hex")).toBe(MEMORY_HASH);
    expect(IDEA_MEMORY_V1.length).toBeGreaterThan(20_000);
    for (const h of hookTypes) expect(IDEA_MEMORY_V1).toContain(h);
    for (const m of motives) expect(IDEA_MEMORY_V1).toContain(m);
    expect(IDEA_MEMORY_V1).toContain("One call is about ONE brand");
    expect(IDEA_MEMORY_V1).not.toMatch(/claude|anthropic|social assist|euroled|polar|homestory|piņķi/i);
    expect(textHasSpecialCategory(IDEA_MEMORY_V1)).toBe(false);
    const { getAgent } = await import("@/lib/ai");
    for (const key of ["content_idea_generator_ie", "content_idea_analyst"]) expect(String(getAgent(key)!.instructions).startsWith(IDEA_MEMORY_V1)).toBe(true);
  });
});

describe("A4: the slot's idea by value among its alternatives", () => {
  it("analyses the alternatives (analysis only) and swaps a weaker chosen idea; the plan keeps its slots", async () => {
    const pl = await import("@/lib/content/d/plan");
    const f = model();
    client.setFixtureClient(f.client);
    const run = await pl.startPlanRun(owner, { businesses: ["polar"], weeks: 1, from: "2026-12-07", ie: true, networks: ["instagram", "facebook", "threads"] });
    const done = await pl.executePlanRun(run.id, { kind: "user", id: owner.userId });
    expect(done.status).toBe("done");
    const analyst = f.calls.filter((c) => sys(c.params).includes("аналитик поведения"));
    const items = analyst.flatMap((c) => factsOf(c.params).ideas as { texts?: boolean }[]);
    expect(items.some((i) => i.texts === false)).toBe(true);
    const rows = await D().select().from(S().contentIdeas).where(eq(S().contentIdeas.planRunId, done.id));
    const parents = rows.filter((r) => r.source !== "threads");
    const swapped = parents.filter((p) => (p.details as { pickedBy?: unknown }).pickedBy);
    expect(swapped.length).toBeGreaterThan(0);
    const { parseIdeaEngineMeta } = await import("@/lib/content/ie/schema");
    for (const p of swapped) {
      const d = p.details as { pickedBy: { value: number; replaced: number }; alternatives: { title: string }[] };
      expect(d.pickedBy.value).toBeGreaterThan(d.pickedBy.replaced);
      expect(d.alternatives.length).toBeGreaterThan(0);
      expect(d.alternatives.some((a) => a.title === p.title)).toBe(false);
      // the winner still has its drafts (one more analyst call for the winners)
      const ie = parseIdeaEngineMeta(p.details)!;
      expect(ie.channels.some((c) => c.network === "facebook")).toBe(true);
    }
    expect(((done.result as { perBusiness: Record<string, { note?: string }> }).perBusiness.polar.note ?? "")).toMatch(/запасную идею/);
  });
});

describe("A6: «Разобрать идею» / «Оценить неделю»", () => {
  async function seed() {
    const ideas = await import("@/lib/content/d/ideas");
    const a = await ideas.createIdea(owner, { title: "Пар над купелью в снег", hook: "Снег, пар и тишина", business: "polar", format: "carousel", date: "2026-12-09" });
    const b = await ideas.createIdea(owner, { title: "Чай после холода", business: "polar", format: "reel", date: "2026-12-10" });
    const h = await ideas.createIdea(owner, { title: "Шторы к приходу гостей", business: "homestory", format: "post", date: "2026-12-10" });
    return { a, b, h };
  }
  it("queues once with a mark, then writes scores, the analysis row and the Threads row; day, format and status stay", async () => {
    const { a, b, h } = await seed();
    const an = await import("@/lib/content/d/idea-analyse");
    const r = await an.requestIdeaAnalysis(owner, [a.id, b.id, h.id]);
    expect(r.queued.sort()).toEqual([a.id, b.id, h.id].sort());
    expect(enqueue).toHaveBeenCalledTimes(1);
    const again = await an.requestIdeaAnalysis(owner, [a.id]);
    expect(again.queued).toEqual([]); // already being analysed
    const { ideaView, getIdea } = await import("@/lib/content/d/ideas");
    expect(ideaView(await getIdea(owner, a.id)).ieQueued).toBeTruthy();

    const f = model();
    client.setFixtureClient(f.client);
    const out = await an.analyseStoredIdeas(r.queued, { kind: "user", id: owner.userId }, r.batch);
    expect(out).toEqual({ done: 3, failed: 0 });
    // one analyst call per business: the brands are never in one prompt
    const analyst = f.calls.filter((c) => sys(c.params).includes("аналитик поведения"));
    expect(analyst).toHaveLength(2);
    for (const c of analyst) { const t = JSON.stringify(factsOf(c.params).ideas); expect(t.includes("Шторы") && t.includes("купел")).toBe(false); }

    for (const id of [a.id, b.id, h.id]) {
      const v = ideaView(await getIdea(owner, id));
      expect(v.ie?.scores).toBeTruthy();
      expect(v.ieQueued).toBeNull();
      expect(v.ie!.channels.map((c) => c.network)).toEqual(expect.arrayContaining(["instagram", "facebook", "threads"]));
    }
    const va = ideaView(await getIdea(owner, a.id));
    expect(va).toMatchObject({ date: "2026-12-09", format: "carousel", status: "planned", postId: null });
    expect(await D().select().from(S().ideaAnalysis)).toHaveLength(3);
    const kids = await D().select().from(S().contentIdeas).where(sql`${S().contentIdeas.details}->'threads'->>'ideaId' = ${a.id}`);
    expect(kids).toHaveLength(1);
    expect(kids[0].business).toBe("polar");

    // analysed again: the untouched Threads draft is replaced, not doubled; the analysis row is replaced
    const r2 = await an.requestIdeaAnalysis(owner, [a.id]);
    await an.analyseStoredIdeas(r2.queued, { kind: "user", id: owner.userId }, r2.batch);
    const kids2 = await D().select().from(S().contentIdeas).where(sql`${S().contentIdeas.details}->'threads'->>'ideaId' = ${a.id}`);
    expect(kids2).toHaveLength(1);
    expect(await D().select().from(S().ideaAnalysis)).toHaveLength(3);
    // an edited Threads text stays and no second one is made
    await D().update(S().contentIdeas).set({ details: sql`jsonb_set(${S().contentIdeas.details}, '{threads,edited}', 'true')` }).where(eq(S().contentIdeas.id, kids2[0].id));
    const r3 = await an.requestIdeaAnalysis(owner, [a.id]);
    await an.analyseStoredIdeas(r3.queued, { kind: "user", id: owner.userId }, r3.batch);
    const kids3 = await D().select().from(S().contentIdeas).where(sql`${S().contentIdeas.details}->'threads'->>'ideaId' = ${a.id}`);
    expect(kids3.map((k) => k.id)).toEqual([kids2[0].id]);
  });

  it("a model failure leaves an honest error and clears the mark; editing words marks the scores stale", async () => {
    const { a } = await seed();
    const an = await import("@/lib/content/d/idea-analyse");
    const r = await an.requestIdeaAnalysis(owner, [a.id]);
    client.setFixtureClient(model({ analystDown: true }).client);
    expect(await an.analyseStoredIdeas(r.queued, { kind: "user", id: owner.userId }, r.batch)).toEqual({ done: 0, failed: 1 });
    const { ideaView, getIdea, updateIdea } = await import("@/lib/content/d/ideas");
    const v = ideaView(await getIdea(owner, a.id));
    expect(v.ie).toBeNull();
    expect(v.ieQueued).toBeNull();
    expect(v.ieError).toMatch(/Разбор не получился/);

    client.setFixtureClient(model().client);
    const r2 = await an.requestIdeaAnalysis(owner, [a.id]);
    await an.analyseStoredIdeas(r2.queued, { kind: "user", id: owner.userId }, r2.batch);
    expect(ideaView(await getIdea(owner, a.id)).ieError).toBeNull();
    await updateIdea(owner, a.id, { title: "Пар над купелью на рассвете" });
    const v2 = ideaView(await getIdea(owner, a.id));
    expect(v2.ieStale).toBe(true);
    expect(v2.ie).toBeTruthy();
  });

  it("Threads rows, dropped ideas and other people's businesses are not analysed", async () => {
    const { a, h } = await seed();
    const ideas = await import("@/lib/content/d/ideas");
    await ideas.dropIdea(owner, a.id);
    const an = await import("@/lib/content/d/idea-analyse");
    const polarOnly = sess(owner.userId, ["polar"]);
    const r = await an.requestIdeaAnalysis(polarOnly, [a.id, h.id]);
    expect(r.queued).toEqual([]);
    expect(enqueue).not.toHaveBeenCalled();
  });
});
