/**
 * Ported from Social Assist (off-sa-content), DB part: the carousel brand memory (leader carousels, recurring edit requests) of ONE business,
 * and the plan goal reaching the idea generator. Fixture model client only (no network), private test DB.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { generatePost: "generate-post", generateCarousel: "generate-carousel" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let client: typeof import("@/lib/ai/client");
let envm: typeof import("@/lib/env");
const D = () => dbm.db();
const S = () => dbm.schema;
type Sess = import("@/lib/auth").Session;
let owner: Sess;

beforeAll(async () => {
  dbm = await import("@/lib/db"); client = await import("@/lib/ai/client"); envm = await import("@/lib/env");
  await import("@/lib/content/d/agents");
  await import("@/lib/content/kinds");
});
afterAll(async () => { client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; envm.resetEnvCache();
  await resetAiDb();
  const [o] = await D().insert(S().users).values({ email: "o@t.l", name: "o", passwordHash: "x", role: "owner", job: "owner" as never }).returning();
  owner = ({ userId: o.id, role: "owner", name: "T", job: "owner" as never, businesses: ["polar", "homestory"], flags: { finance: false, health: false, export: false, approve: true }, approveLimitCents: null, features: {} }) as Sess;
  client.setFixtureClient(null);
});

const comp = (headline: string) => ({ slides: [{ role: "hook", copy: { headline } }, { role: "benefit", copy: { headline: "Шаг" } }, { role: "cta", copy: { headline: "Пишите" } }] });

describe("carousel brand memory (SA carousel-brand-block)", () => {
  it("recurring requests and first-version approvals of ONE business; the other business never leaks in", async () => {
    const mem = await import("@/lib/content/carousel/memory");
    const [hs] = await D().insert(S().posts).values({ business: "homestory", format: "carousel", status: "published", composition: comp("Блэкаут в спальне"), caption: "Кому подходит\nещё", preset: "education", currentVersion: 1 }).returning();
    const [pl] = await D().insert(S().posts).values({ business: "polar", format: "carousel", status: "approved", composition: comp("Пар над купелью"), caption: "Утро в клубе", currentVersion: 1 }).returning();
    const [later] = await D().insert(S().posts).values({ business: "homestory", format: "carousel", status: "approved", composition: comp("Второй вариант"), caption: "x", currentVersion: 2 }).returning();
    await D().insert(S().postSlideSignals).values([
      { postId: hs.id, version: 1, business: "homestory", kind: "approve", score: 1 },
      { postId: pl.id, version: 1, business: "polar", kind: "approve", score: 1 },
      { postId: later.id, version: 2, business: "homestory", kind: "approve", score: 1 },
      ...["Сделай заголовок короче", "заголовок короче, пожалуйста", "Virsraksts īsāks"].map((comment) => ({ postId: hs.id, version: 1, business: "homestory" as const, kind: "revise", score: -1, comment })),
      ...["теплее", "теплее", "теплее"].map((comment) => ({ postId: pl.id, version: 1, business: "polar" as const, kind: "revise", score: -1, comment })),
    ]);
    const h = await mem.loadCarouselBrandMemory("homestory");
    expect(h.repeatedRequests).toEqual(["shorter-headline"]);
    expect(h.leaders.map((l) => [l.coverHeadline, l.basis])).toEqual([["Блэкаут в спальне", "no-data"]]);
    expect(h.leaders[0]!.captionOpening).toBe("Кому подходит");
    const p = await mem.loadCarouselBrandMemory("polar");
    expect(p.repeatedRequests).toEqual(["warmer-tone"]);
    expect(p.leaders.map((l) => l.coverHeadline)).toEqual(["Пар над купелью"]);
    // the carousel being made is never its own leader
    expect((await mem.loadCarouselBrandMemory("polar", pl.id)).leaders).toEqual([]);
  });

  it("a measured idea leader comes first and replaces the «no data» examples", async () => {
    const mem = await import("@/lib/content/carousel/memory");
    const [idea] = await D().insert(S().contentIdeas).values({ business: "polar", title: "Пар над купелью утром", format: "carousel", pillar: "experience", hook: "Пар", status: "done", source: "plan" }).returning();
    await D().insert(S().posts).values({ business: "polar", format: "carousel", status: "published", composition: comp("Снег и пар"), caption: "Утро", ideaId: idea.id, currentVersion: 3 });
    const [o] = await D().insert(S().ideaOutcomes).values({ business: "polar", ideaId: idea.id, network: "instagram", format: "feed", remoteId: "ig-1", windowKind: "final", metrics: {}, engagement: 100, publishedAt: new Date() }).returning();
    await D().insert(S().ideaLeaders).values({ business: "polar", outcomeId: o.id, ideaId: idea.id, network: "instagram", format: "feed", lift: 2, liftShrunk: 1.8, groupSize: 9, reasons: [{ kind: "format", value: "feed" }], weekStart: "2026-11-30" });
    const p = await mem.loadCarouselBrandMemory("polar");
    expect(p.leaders).toEqual([expect.objectContaining({ coverHeadline: "Снег и пар", basis: "measured", reason: "format=feed" })]);
    expect((await mem.loadCarouselBrandMemory("homestory")).leaders).toEqual([]);
  });
});

describe("plan goal → idea generator", () => {
  it("the owner's goal is in the generator facts of every window", async () => {
    let t = 0;
    const f = fixture((params) => {
      const msg = params.messages[0].content;
      const text = typeof msg === "string" ? msg : (msg as { type: string; text?: string }[]).filter((b) => b.type === "text").map((b) => b.text).join("");
      const m = /Факты \(JSON, доверенные\):\n([\s\S]*?)(?:\n\nВходящие тексты|$)/.exec(text);
      const facts = m ? JSON.parse(m[1]!) as { slots?: { slot: number; format: string }[] } : {};
      return { candidates: (facts.slots ?? []).flatMap((s) => [0, 1, 2].map(() => ({ slot: s.slot, rubric: "experience", language: "ru", title: `Идея про пар ${++t}`, angle: "угол", hook_type: "question", hook: "Пар или холод?", format_plan: {}, caption_draft: "Подпись.", cta: { type: "save", text: "Сохраните" }, why_it_works: "потому что", evidence_refs: [], effort: "low", materials: { pool_ids: [], shots_needed: [] }, self_scores: { hook: 4, specificity: 4, proof: 3, local: 4, novelty: 4 }, compliance_notes: "" }))) };
    });
    client.setFixtureClient(f.client);
    const pl = await import("@/lib/content/d/plan");
    const run = await pl.startPlanRun(owner, { businesses: ["polar"], weeks: 1, from: "2026-12-07", goal: "  Зимние ритуалы\nдля новичков ", ie: false });
    await pl.executePlanRun(run.id, { kind: "user", id: owner.userId });
    const gen = f.calls.filter((c) => JSON.stringify(c.params.tools ?? []).includes("candidates"));
    expect(gen.length).toBeGreaterThan(0);
    for (const c of gen) expect(JSON.stringify(c.params.messages)).toContain("Зимние ритуалы для новичков");
  });
});
