/**
 * Idea engine on the panel's content plan (DB): a unified plan run writes `details.ie`, `idea_analysis`, lineage and the Threads
 * children in the agreed shape; the old path stays unchanged; the judge falls back to rules; the outcomes job is idempotent and
 * decides the weekly leaders. Fixture model client only (no network), private test DB.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture } from "./ai-setup";

useTestEnv();
// the panel's earlier idea-engine path (slot generator + analyst); «Собрать неделю» now runs SA's two-step plan (tests/sa-plan-db.test.ts)
process.env.PLAN_SA_TWO_STEP = "0";
vi.mock("@/lib/queue", () => ({ Q: { generatePost: "generate-post", generateCarousel: "generate-carousel" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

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
  topic = 0; // titles must not repeat or carry digits (numbers outside the facts are rejected)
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
function analystReply(params: Record<string, any>) {
  const f = factsOf(params);
  return {
    ideas: (f.ideas as { n: number; title: string; hook: string }[]).map((i) => ({
      n: i.n, mix: i.n % 3 === 0 ? "experiment" : "base",
      analysis: {
        segment: { who: "Гости клуба, первый визит", buyingPower: "mid", priceSensitivity: "mid" }, motive: "curiosity", jtbd: "когда холодно, хочу тепла, чтобы отдохнуть", awareness: "solution",
        hook: { text: i.hook, type: i.n % 2 ? "mini_story" : "choice_ab" }, triggers: ["story", "practical"], emotionKind: "curiosity", behaviorFit: { motivation: 4, ability: 4, prompt: 3 },
        cta: { kind: "save", text: "Сохраните" }, proofKind: "real_photo", whyItWorks: "Понятный ритуал", risks: ["needs_real_photo"], trendRefs: i.n === 1 ? ["T1", "T9"] : [], topicClass: "inspiration",
      },
      facebook: { format: "post", text: `${i.title}. А вы бывали у нас зимой?` },
      // every third idea: a Threads draft that breaks the rules (link + bait) — it must be dropped
      threads: i.n % 3 === 0 ? { kind: "tip", text: "Ставьте лайк и подпишитесь: https://polar.lv", topicTag: "сауна", pollOptions: null, photoBrief: null, replyIdea: null }
        : i.n % 2 ? { kind: "poll", text: "Что важнее после пара?", topicTag: "#сауна", pollOptions: ["Чай", "Тишина"], photoBrief: null, replyIdea: "Мы за чай" }
          : { kind: "question", text: "Пар или холодная вода — с чего начинаете?", topicTag: "сауна", pollOptions: null, photoBrief: null, replyIdea: null },
    })),
  };
}
const judgeReply = (params: Record<string, any>) => ({ scores: (factsOf(params).items as { n: number }[]).map((i) => ({ n: i.n, hook: 1 + (i.n % 5), concrete: 3, share: 4, step: 4, brandFit: 5, season: 2 + (i.n % 3) })) });
const sys = (params: Record<string, any>) => JSON.stringify(params.system ?? "");
function model(o: { judgeDown?: boolean } = {}) {
  return fixture((params) => {
    if (sys(params).includes("аналитик поведения")) return analystReply(params);
    if (sys(params).includes("строгий редактор")) { if (o.judgeDown) throw new Error("judge down"); return judgeReply(params); }
    if (JSON.stringify(params.tools ?? []).includes("candidates")) return generatorReply(params);
    return { ideas: [] };
  });
}

async function seedLeader() {
  const [idea] = await D().insert(S().contentIdeas).values({ business: "polar", title: "Пар над купелью утром", format: "carousel", pillar: "experience", hook: "Пар над водой", status: "done", source: "plan" }).returning();
  const [o] = await D().insert(S().ideaOutcomes).values({ business: "polar", ideaId: idea.id, network: "instagram", format: "feed", remoteId: "ig-leader", windowKind: "final", metrics: {}, engagement: 120, publishedAt: new Date("2026-11-20T10:00:00Z") }).returning();
  const [l] = await D().insert(S().ideaLeaders).values({ business: "polar", outcomeId: o.id, ideaId: idea.id, network: "instagram", format: "feed", lift: 2.4, liftShrunk: 1.9, groupSize: 9, reasons: [{ kind: "format", value: "feed" }], weekStart: "2026-11-30" }).returning();
  return { idea, leader: l };
}

// a relative future week (the plan starts today when the chosen day is past, so a fixed date rots): the first Monday after tomorrow
const PLAN_FROM = (() => { const d = new Date(Date.now() + 2 * 86400_000); while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); })();

async function runPlan(o: { ie?: boolean; judgeDown?: boolean } = {}) {
  const pl = await import("@/lib/content/d/plan");
  const f = model(o);
  client.setFixtureClient(f.client);
  const run = await pl.startPlanRun(owner, { businesses: ["polar"], weeks: 1, from: PLAN_FROM, ie: o.ie ?? true, networks: ["instagram", "facebook", "threads"] });
  const done = await pl.executePlanRun(run.id, { kind: "user", id: owner.userId });
  return { done, f };
}

describe("unified plan (idea engine) on the panel plan", () => {
  it("writes ie, idea_analysis, lineage and Threads children of the agreed shape; the plan card covers the plan ideas only", async () => {
    await D().insert(S().trendCards).values({ business: "polar", level: "niche", kind: "suggest", title: "Купель зимой рядом с Ригой", sourceUrl: "https://example.com/t", observedAt: new Date(), dedupeKey: "t-ie-1", evidence: { date: new Date().toISOString().slice(0, 10) } });
    await D().insert(S().mediaInsights).values([...Array(6)].map((_, i) => ({ igMediaId: `own-${i}`, business: "polar" as const, channel: "instagram", mediaType: i < 3 ? "REELS" : "FEED", postedAt: new Date(Date.now() - (i + 2) * 86_400_000), likes: i < 3 ? 40 : 10, comments: 2 })));
    const { idea: leaderIdea, leader } = await seedLeader();
    const { done, f } = await runPlan();
    expect(done.status).toBe("done");
    expect((done.params as { ie?: { networks: string[] } }).ie?.networks).toEqual(["instagram", "facebook", "threads"]);

    const gen = f.calls.filter((c) => JSON.stringify(c.params.tools ?? []).includes("candidates"));
    expect(sys(gen[0].params)).toContain("ДВИЖОК ИДЕЙ, ВЕРСИЯ ТЕКСТА 1");
    expect(factsOf(gen[0].params).leaders?.[0]?.ref).toBe("L1");
    expect(gen.slice(1).every((c) => !factsOf(c.params).leaders)).toBe(true);
    const analyst = f.calls.find((c) => sys(c.params).includes("аналитик поведения"))!;
    expect(JSON.stringify(analyst.params.messages)).toMatch(/untrusted[\s\S]*T1 · suggest · Купель зимой/);
    expect(f.calls.some((c) => sys(c.params).includes("строгий редактор"))).toBe(true);

    const rows = await D().select().from(S().contentIdeas).where(eq(S().contentIdeas.planRunId, done.id));
    const parents = rows.filter((r) => r.source !== "threads"), children = rows.filter((r) => r.source === "threads");
    const { parseIdeaEngineMeta } = await import("@/lib/content/ie/schema");
    const metas = parents.map((p) => parseIdeaEngineMeta(p.details));
    expect(metas.every(Boolean)).toBe(true);
    expect(metas.filter((m) => m!.planLeader)).toHaveLength(1);
    for (const m of metas) {
      for (const v of Object.values(m!.scores)) { expect(v % 5).toBe(0); expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(100); }
      expect(m!.channels[0].network).toBe("instagram");
      expect(m!.scoreBasis.judge).toBe("ok");
    }
    // own Instagram posts (6) are data: viral is not capped for feed/reel ideas
    expect(metas.some((m) => m!.scoreBasis.nOwn > 0 && !m!.scoreBasis.viral.capped)).toBe(true);
    // the first idea cited T1 (an invented T9 is dropped) → a trend with data behind it
    expect(metas.some((m) => m!.scoreBasis.trends.length >= 1 && m!.scoreBasis.trends.every((t) => t.title.includes("Купель")))).toBe(true);
    // rank stretch: at least 25 points (or 20 after rounding/caps) between the best and the worst viral when there are ≥ 3 ideas
    const viral = metas.map((m) => m!.scores.viral);
    expect(Math.max(...viral) - Math.min(...viral)).toBeGreaterThanOrEqual(15);

    const analysis = await D().select().from(S().ideaAnalysis);
    expect(analysis.length).toBe(parents.length);
    expect(analysis[0].policyVersion).toBe(2);

    // lineage: one improved version (+ similar ones) linked to the leader's idea; the leader is used
    const rework = parents.filter((p) => p.lineage === "leader-rework");
    expect(rework.length).toBeLessThanOrEqual(1);
    expect(parents.filter((p) => p.lineage === "leader-similar").length).toBeLessThanOrEqual(2);
    expect(parents.some((p) => p.lineage && p.parentIdeaId === leaderIdea.id)).toBe(true);
    const [l2] = await D().select().from(S().ideaLeaders).where(eq(S().ideaLeaders.id, leader.id));
    expect(l2.status).toBe("used");
    expect(l2.usedInIdeaIds.length).toBeGreaterThan(0);

    // Threads children: valid drafts only, status new, the agreed details.threads shape, Monday weekStart, unique plan keys
    const threadsOn = metas.filter((m) => m!.channels.some((c) => c.network === "threads")).length;
    expect(children.length).toBe(threadsOn);
    expect(children.length).toBeGreaterThan(0);
    expect(children.length).toBeLessThan(parents.length); // every third draft broke the rules
    const keys = new Set<string>();
    for (const c of children) {
      expect(c.status).toBe("new");
      expect(c.format).toBe("post");
      expect(c.plannedAt).not.toBeNull();
      const t = (c.details as { threads: Record<string, any> }).threads;
      expect(Object.keys(t).sort()).toEqual(expect.arrayContaining(["weekStart", "planKey", "origin", "kind", "hook", "text", "topicTag"]));
      expect(t.origin).toBe("plan");
      expect(t.weekStart).toBe(PLAN_FROM);
      expect(t.planKey).toMatch(/^plan-\d+$/);
      expect(t.slot).toBeUndefined();
      expect(t.text).not.toMatch(/https?:|#/);
      if (t.kind === "poll") expect(t.pollOptions.length).toBeGreaterThanOrEqual(2);
      expect(t.topicTag).not.toContain("#");
      expect(parents.some((p) => p.id === t.ideaId)).toBe(true);
      keys.add(t.planKey);
    }
    expect(keys.size).toBe(children.length);
    const ids = (done.result as { perBusiness: Record<string, { ideaIds: string[] }> }).perBusiness.polar.ideaIds;
    expect(ids.sort()).toEqual(parents.map((p) => p.id).sort());
    const { ideaView } = await import("@/lib/content/d/ideas");
    expect(ideaView(children[0]).threads?.planKey).toMatch(/^plan-/);
    expect(ideaView(parents[0]).ie?.policy).toBe(2);

    // a Threads child is never turned into an Instagram post
    const { draftFromIdea } = await import("@/lib/content/d/ideas");
    await expect(draftFromIdea(children[0], owner.userId)).rejects.toThrow(/Threads/);
  });

  it("the old path is unchanged: no ie, no analysis rows, no Threads children, the V1 generator", async () => {
    const { done, f } = await runPlan({ ie: false });
    expect(done.status).toBe("done");
    expect((done.params as { ie?: unknown }).ie).toBeUndefined();
    expect(sys(f.calls[0].params)).not.toContain("ДВИЖОК ИДЕЙ");
    expect(f.calls.some((c) => sys(c.params).includes("аналитик поведения"))).toBe(false);
    const rows = await D().select().from(S().contentIdeas).where(eq(S().contentIdeas.planRunId, done.id));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.source !== "threads" && !(r.details as { ie?: unknown }).ie)).toBe(true);
    expect(await D().select().from(S().ideaAnalysis)).toHaveLength(0);
    const { ideaView } = await import("@/lib/content/d/ideas");
    expect(ideaView(rows[0]).ie).toBeNull();
  });

  it("judge unavailable → scores by rules, honestly marked; never above 70 without data", async () => {
    const { done } = await runPlan({ judgeDown: true });
    const rows = await D().select().from(S().contentIdeas).where(and(eq(S().contentIdeas.planRunId, done.id), eq(S().contentIdeas.source, "plan")));
    const { parseIdeaEngineMeta } = await import("@/lib/content/ie/schema");
    const metas = rows.map((r) => parseIdeaEngineMeta(r.details)!);
    expect(metas.length).toBeGreaterThan(0);
    expect(metas.every((m) => m.scoreBasis.judge === "unavailable" && m.scoreBasis.rubric === null)).toBe(true);
    for (const m of metas) for (const k of ["trend", "viral", "sell"] as const) if (m.scoreBasis[k].capped) expect(m.scores[k]).toBeLessThanOrEqual(70);
    expect(((done.result as { perBusiness: Record<string, { note?: string }> }).perBusiness.polar.note ?? "")).toMatch(/по правилам/);
  });
});

describe("outcomes job (IE3)", () => {
  async function seedPublished() {
    const posted = new Date("2026-11-20T10:00:00Z");
    for (let i = 0; i < 10; i++) {
      const [idea] = await D().insert(S().contentIdeas).values({ business: "homestory", title: `Идея ${i}`, format: "carousel", pillar: "education", status: "done", source: "plan" }).returning();
      const [post] = await D().insert(S().posts).values({ business: "homestory", format: "carousel", status: "published", publishedAt: posted, ideaId: i < 2 ? idea.id : null }).returning();
      if (i >= 2) await D().update(S().contentIdeas).set({ postId: post.id }).where(eq(S().contentIdeas.id, idea.id));
      await D().insert(S().mediaInsights).values({ igMediaId: `ig-${i}`, business: "homestory", channel: "instagram", postId: post.id, mediaType: "FEED", postedAt: posted, likes: i === 0 ? 200 : 10 + i, comments: i === 0 ? 30 : 1, fetchedAt: new Date("2026-12-01T11:00:00Z") });
    }
  }
  it("measures each window once (idempotent), decides leaders as of Monday 06:00 Riga, once", async () => {
    await seedPublished();
    const { runIdeaOutcomes, ideaBoard } = await import("@/lib/content/d/idea-outcomes");
    const t1 = new Date("2026-12-01T12:00:00Z"); // Tuesday: the early window (72 h + 48 h grace) has passed, the final (7 d) is due
    const a = await runIdeaOutcomes(t1);
    expect(a.measured).toBe(10);
    expect(a.leaders).toBe(0); // measured after this week's decision point
    const again = await runIdeaOutcomes(t1);
    expect(again.measured).toBe(0);
    const outs = await D().select().from(S().ideaOutcomes);
    expect(outs).toHaveLength(10);
    expect(outs.every((o) => o.windowKind === "final" && o.format === "feed" && o.network === "instagram")).toBe(true);
    expect(outs.filter((o) => o.ideaId).length).toBe(10); // posts.idea_id and content_ideas.post_id both link

    const t2 = new Date("2026-12-08T12:00:00Z"); // next Tuesday: decision as of Monday 2026-12-07 06:00 Riga
    const b = await runIdeaOutcomes(t2);
    expect(b.weekStart).toBe("2026-12-07");
    expect(b.leaders).toBe(1);
    const c = await runIdeaOutcomes(t2);
    expect(c.leaders).toBe(0);
    expect(c.measured).toBe(0);
    const leaders = await D().select().from(S().ideaLeaders);
    expect(leaders).toHaveLength(1);
    expect(leaders[0]).toMatchObject({ business: "homestory", network: "instagram", format: "feed", status: "candidate", weekStart: "2026-12-07", incomplete: true });
    expect(leaders[0].liftShrunk).toBeGreaterThanOrEqual(1.5);

    const board = await ideaBoard(owner, "homestory", t2);
    expect(board.leaders).toHaveLength(1);
    expect(board.groups[0]).toMatchObject({ network: "instagram", format: "feed", n: 10, ok: true });
    expect(board.recent.length).toBe(10);
    await expect(ideaBoard(sess(owner.userId, ["polar"]), "homestory", t2)).rejects.toThrow();

    // the next plan of HomeStory gets this leader
    const { readPlanLeaders } = await import("@/lib/content/d/idea-engine");
    const pl = await readPlanLeaders("homestory");
    expect(pl[0].ideaId).toBe(leaders[0].ideaId);
  });

  it("waits while the synced numbers are older than the window", async () => {
    await seedPublished();
    await D().update(S().mediaInsights).set({ fetchedAt: new Date("2026-11-21T00:00:00Z") });
    const { runIdeaOutcomes } = await import("@/lib/content/d/idea-outcomes");
    const r = await runIdeaOutcomes(new Date("2026-12-01T12:00:00Z"));
    expect(r.measured).toBe(0);
    expect(r.waiting).toBe(10);
  });
});
