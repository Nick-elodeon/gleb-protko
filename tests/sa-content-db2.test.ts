/**
 * Ported from Social Assist (off-sa-content, round 2), DB part: the rewrite pass of weak plan ideas (better version stays), «Threads из идеи»
 * (one draft per idea, no AI), the vision check agent (pictures go as checked asset ids, 4 per call). Fixture model client only, private test DB.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture } from "./ai-setup";
import { scenePng } from "./scene-png";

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
let owner: Sess;

beforeAll(async () => {
  dbm = await import("@/lib/db"); client = await import("@/lib/ai/client"); envm = await import("@/lib/env");
  await import("@/lib/content/d/agents");
  await import("@/lib/content/d/idea-engine-agents");
  await import("@/lib/content/carousel/picture-vision");
  await import("@/lib/content/kinds");
});
afterAll(async () => { client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; envm.resetEnvCache();
  await resetAiDb();
  (await import("@/lib/content/d/idea-engine")).resetOwnStatsCache();
  const [o] = await D().insert(S().users).values({ email: "o@t.l", name: "o", passwordHash: "x", role: "owner", job: "owner" as never }).returning();
  owner = ({ userId: o.id, role: "owner", name: "T", job: "owner" as never, businesses: ["polar", "homestory"], flags: { finance: false, health: false, export: false, approve: true }, approveLimitCents: null, features: {} }) as Sess;
  client.setFixtureClient(null);
});

const factsOf = (params: Record<string, any>) => {
  const msg = params.messages[0].content;
  const text = typeof msg === "string" ? msg : (msg as { type: string; text?: string }[]).filter((b) => b.type === "text").map((b) => b.text).join("");
  const m = /Факты \(JSON, доверенные\):\n([\s\S]*?)(?:\n\nВходящие тексты|$)/.exec(text);
  return JSON.parse(m![1]!) as Record<string, any>;
};
const sys = (params: Record<string, any>) => JSON.stringify(params.system ?? "");
const TOPICS = ["Пар над купелью", "Ковш на камни", "Термометр у воды", "Дорога в Пиньки", "Чай после холода", "Тишина перед входом", "Дыхание с тренером", "Полотенца и правила", "Лёд на краю", "Утро до рассвета", "Сауна и пауза", "Первый вход", "Что взять с собой", "Свет в окнах", "Снег на скамье", "Вечерний пар", "Ритм недели", "Команда готовит воду", "Камни прогреты", "Ветер и вода", "Звук капель", "Рассвет над водой", "Деревянный пол", "Тёплый халат", "Пар в фонаре", "Холодные ладони", "Вход в клуб"];

describe("rewrite of weak plan ideas (SA plan-two-step REWRITE TASK)", () => {
  it("ideas under 60 get one rewrite; the rewrite stays only when it scores higher", async () => {
    let topic = 0;
    const f = fixture((params) => {
      const s = sys(params);
      if (s.includes("ЗАДАЧА ПЕРЕПИСАТЬ")) {
        return { ideas: (factsOf(params).ideas as { n: number; format: string }[]).map((i) => ({ n: i.n, title: `Сильная версия ${TOPICS[i.n]}`, angle: "сильнее", hook: "Сильная первая фраза: что слышно в парной", cta: "Сохраните", caption_draft: "Сильная подпись.", format_plan: {} })) };
      }
      if (s.includes("аналитик поведения")) {
        return { ideas: (factsOf(params).ideas as { n: number; hook: string }[]).map((i) => ({ n: i.n, mix: "base",
          analysis: { segment: { who: "Гости клуба", buyingPower: "mid", priceSensitivity: "mid" }, motive: "curiosity", jtbd: "когда холодно, хочу тепла", awareness: "solution", hook: { text: i.hook, type: "mini_story" }, triggers: ["story"], emotionKind: "curiosity", behaviorFit: { motivation: 3, ability: 3, prompt: 3 }, cta: { kind: "save", text: "Сохраните" }, proofKind: "real_photo", whyItWorks: "ритуал", risks: [], trendRefs: [], topicClass: "inspiration" },
          facebook: null, threads: null })) };
      }
      if (s.includes("строгий редактор")) {
        return { scores: (factsOf(params).items as { n: number; title: string }[]).map((i) => { const v = i.title.startsWith("Сильная") ? 5 : 1; return { n: i.n, hook: v, concrete: v, share: v, step: v, brandFit: v, season: v }; }) };
      }
      if (JSON.stringify(params.tools ?? []).includes("candidates")) {
        return { candidates: (factsOf(params).slots as { slot: number; format: string }[]).flatMap((sl) => [0, 1, 2].map((j) => { const t = `${TOPICS[topic++ % TOPICS.length]} ${topic}`; return { slot: sl.slot, rubric: "experience", language: (factsOf(params).languages?.output ?? "lv"), title: t, angle: "угол", hook_type: ["question", "process", "local"][j], hook: `${t}: как есть`, format_plan: {}, caption_draft: `${t}.`, cta: { type: "save", text: "Сохраните" }, why_it_works: "потому что", evidence_refs: [], effort: "low", materials: { pool_ids: [], shots_needed: [] }, self_scores: { hook: 4, specificity: 4, proof: 3, local: 4, novelty: 4 }, compliance_notes: "" }; })) };
      }
      return { ideas: [] };
    });
    client.setFixtureClient(f.client);
    const pl = await import("@/lib/content/d/plan");
    const run = await pl.startPlanRun(owner, { businesses: ["polar"], weeks: 1, from: "2026-12-07", ie: true, networks: ["instagram"] });
    const done = await pl.executePlanRun(run.id, { kind: "user", id: owner.userId });
    expect(done.status).toBe("done");
    const rw = f.calls.filter((c) => sys(c.params).includes("ЗАДАЧА ПЕРЕПИСАТЬ"));
    expect(rw).toHaveLength(1);
    const asked = factsOf(rw[0]!.params).ideas as { weak: string[] }[];
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.length).toBeLessThanOrEqual(4);
    expect(asked.every((i) => i.weak.length >= 1)).toBe(true);
    const rows = await D().select().from(S().contentIdeas).where(eq(S().contentIdeas.planRunId, done.id));
    const rewritten = rows.filter((r) => r.title.startsWith("Сильная"));
    expect(rewritten.length).toBe(asked.length);
    expect((rewritten[0]!.details as { rewritten?: { from: { title: string } } }).rewritten?.from.title).toBeTruthy();
    // the carousel brief made from an analysed idea carries audience and emotion (SA ideaBrief)
    const { ideaPlanLine } = await import("@/lib/content/carousel/composer");
    const line = ideaPlanLine(rows.find((r) => r.source !== "threads")!);
    expect(line).toContain("Для кого: Гости клуба");
    expect(line).toContain("Эмоция: любопытство");
    expect(line).not.toContain("real_photo");
  });
});

describe("«Threads из идеи» (SA CAL D4)", () => {
  it("one draft per idea, from the idea's own words, in the idea's week; a dropped draft comes back; a Threads row is refused", async () => {
    const { threadsFromIdea } = await import("@/lib/content/d/threads-from-idea");
    const [idea] = await D().insert(S().contentIdeas).values({ business: "homestory", title: "Блэкаут в спальне", format: "carousel", pillar: "education", hook: "Почему в спальне светло в 5 утра?", status: "new", source: "plan", plannedAt: new Date("2026-12-09T10:00:00Z") }).returning();
    const a = await threadsFromIdea(owner, idea!.id);
    expect(a).toMatchObject({ created: true, weekStart: "2026-12-07" });
    const [row] = await D().select().from(S().contentIdeas).where(eq(S().contentIdeas.id, a.id));
    expect(row!.source).toBe("threads");
    expect(row!.business).toBe("homestory");
    const t = (row!.details as { threads: Record<string, any> }).threads;
    expect(t).toMatchObject({ ideaId: idea!.id, text: "Почему в спальне светло в 5 утра?", kind: "tip", origin: "plan", weekStart: "2026-12-07" });
    const b = await threadsFromIdea(owner, idea!.id);
    expect(b).toEqual({ id: a.id, weekStart: "2026-12-07", created: false });
    await D().update(S().contentIdeas).set({ status: "dropped" }).where(eq(S().contentIdeas.id, a.id));
    expect((await threadsFromIdea(owner, idea!.id)).id).toBe(a.id);
    expect((await D().select().from(S().contentIdeas).where(eq(S().contentIdeas.id, a.id)))[0]!.status).toBe("new");
    const all = await D().select().from(S().contentIdeas).where(and(eq(S().contentIdeas.source, "threads"), eq(S().contentIdeas.business, "homestory")));
    expect(all).toHaveLength(1);
    await expect(threadsFromIdea(owner, a.id)).rejects.toThrow(/Threads/);
    const polarOnly = { ...owner, businesses: ["polar"] } as Sess;
    await expect(threadsFromIdea(polarOnly, idea!.id)).rejects.toThrow();
  });
});

describe("vision check of slide pictures (SA carousel-image-check)", () => {
  it("sends the pictures as checked assets, 4 per call, and reads the problems per slide", async () => {
    const st = await import("@/lib/storage");
    const ids: string[] = [];
    for (let k = 0; k < 2; k++) {
      const key = `t/vision-${k}-${Math.random()}.png`;
      await st.putObject(key, await scenePng(k, 200, 250), "image/png");
      const [a] = await D().insert(S().assets).values({ kind: "image", storageKey: key, mime: "image/png", bytes: 10, dataClass: "C1", visibility: "public", source: "ai" }).returning();
      ids.push(a!.id);
    }
    const f = fixture(() => ({ pictures: [
      { slide: 1, showsSubject: true, text: false, cut: false, box: { x0: 10, y0: 10, x1: 90, y1: 90 }, framed: false, slab: false, defect: "none" },
      { slide: 2, showsSubject: true, text: true, cut: true, box: null, framed: true, slab: false, defect: "none" },
      { slide: 7, showsSubject: false, text: true, cut: true, box: null, framed: true, slab: true, defect: "artifacts" },
    ] }));
    client.setFixtureClient(f.client);
    const { runAgent } = await import("@/lib/ai");
    const pv = await import("@/lib/content/carousel/picture-vision");
    const postId = "11111111-1111-4111-8111-111111111111";
    const r = await runAgent<import("@/lib/content/carousel/picture-vision").PictureVisionInput, import("@/lib/content/carousel/picture-vision").PictureVisionOutput>("slide_picture_check", { type: "post", id: postId },
      { postId, pictures: [{ slide: 1, assetId: ids[0]!, subject: "Шторы в спальне" }, { slide: 2, assetId: ids[1]!, subject: "Ткань крупно" }] }, { kind: "user", id: owner.userId }, { business: "homestory", noManualStep: true });
    expect(r.mode).toBe("ai");
    const content = f.calls[0]!.params.messages[0].content as { type: string }[];
    expect(content.filter((b) => b.type === "image")).toHaveLength(2);
    const p = pv.visionProblems(r.output!, [1, 2]);
    expect(p.get(1)).toEqual([]);
    expect(p.get(2)).toEqual(["text", "cropped", "framed"]);
    expect(p.has(7)).toBe(false);
  });
});
