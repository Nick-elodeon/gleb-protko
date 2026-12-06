/**
 * «Лента Threads → Собрать неделю» = Social Assist's plan engine for one Threads week (SA Z1): one strategist call with THREADS WEEK MODE and
 * the free slots, the judge, the copywriter (fast tier, effort low) with the Threads layout rules; every free slot gets a post of the slot's kind,
 * saved with its forecast (details.threads.ie). Fixture model, private test DB.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { generatePost: "generate-post", generateCarousel: "generate-carousel" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let client: typeof import("@/lib/ai/client");
let envm: typeof import("@/lib/env");
const D = () => dbm.db();
const S = () => dbm.schema;
const WEEK = "2099-01-05";

beforeAll(async () => { dbm = await import("@/lib/db"); client = await import("@/lib/ai/client"); envm = await import("@/lib/env"); await import("@/lib/content/kinds"); });
afterAll(async () => { client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => { process.env.ANTHROPIC_API_KEY = "test"; envm.resetEnvCache(); delete process.env.PLAN_SA_TWO_STEP; await resetAiDb(); await D().execute(sql`truncate content_ideas restart identity cascade`); });

const text = (m: Record<string, any>) => { const c = m.messages[0].content; return typeof c === "string" ? c : c.map((b: { text?: string }) => b.text ?? "").join(""); };
const msg = (t: string) => ({ id: "m", type: "message", role: "assistant", model: "x", stop_reason: "end_turn", stop_sequence: null, content: [{ type: "text", text: t }], usage: { input_tokens: 10, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } });
const KINDS = ["question", "tip", "opinion", "photo", "poll", "story", "light"];
const HOOKS = ["choice_ab", "mistake_n1", "unpopular_opinion", "myth_vs_truth", "mini_story", "behind_scenes", "question_pain"];

describe("Threads week through the SA plan engine", () => {
  it("fills the free slots with posts of the slot kind, stores the forecast; SA texts, tiers and efforts", async () => {
    const f = fixture((p) => {
      const u = text(p);
      if (u.startsWith("STRATEGIST TASK")) {
        const n = Number(/Write exactly (\d+) SHORT ideas/.exec(u)![1]);
        return msg(JSON.stringify({ ideas: Array.from({ length: n }, (_, i) => ({ brand: "homestory", title: `Aizkaru jautājums numur ${String.fromCharCode(65 + i)}`, hook: "Lina vai samts guļamistabai?", audience: "Rīgas iedzīvotāji", emotion: "curiosity", proof: "a customer question", category: "jautājums", buyerStage: "awareness", cta: "Atbildi komentāros", plannedOffsetDays: i % 5, mix: "base", targets: [{ network: "threads", kind: KINDS[i % 7] }], analysis: { segment: { who: "x", buyingPower: "mid", priceSensitivity: null }, motive: "curiosity", awareness: "problem", hook: { text: "Lina vai samts?", type: HOOKS[i % 7] }, triggers: [], emotionKind: "curiosity", behaviorFit: { motivation: 3, ability: 4, prompt: 3 }, cta: { kind: "reply", text: "Atbildi" }, proofKind: "customer_question", whyItWorks: "x", risks: [], trendRefs: [], topicClass: "faq" }, lineage: "none", leaderRef: "" })) }));
      }
      if (u.startsWith("COPYWRITER TASK")) {
        const items = JSON.parse(u.slice(u.indexOf("Ideas (JSON data):\n") + 19).split("\n")[0]!) as { ref: number; targets: { kind: string }[] }[];
        return msg(JSON.stringify({ ideas: items.map((it) => ({ ref: it.ref, channels: [{ network: "threads", kind: it.targets[0]!.kind, text: `Lina vai samts guļamistabai?\n\nMēs abus šuvām šonedēļ ${it.ref}.\n\nKo tu izvēlētos?`, topicTag: "aizkari", pollOptions: it.targets[0]!.kind === "poll" ? ["Lina", "Samts"] : null, photoBrief: it.targets[0]!.kind === "photo" ? "Divi audumi pie loga" : null, replyIdea: "Mēs atbildam" }] })) }));
      }
      if (typeof p.system === "string" && p.system.startsWith("You are an independent reviewer")) { const n = (u.match(/"i":/g) ?? []).length; return msg(JSON.stringify(Array.from({ length: n }, (_, i) => ({ i, hook: 4, concrete: 4, share: 4, step: 4, brandFit: 4, season: 3 })))); }
      if (u.startsWith("REWRITE TASK")) return msg(JSON.stringify({ ideas: [] }));
      const n = (u.match(/"i":/g) ?? []).length; return msg(JSON.stringify(Array.from({ length: n }, (_, i) => ({ i, winner: "A" }))));
    });
    client.setFixtureClient(f.client);
    const [o] = await D().insert(S().users).values({ email: "o@t.l", name: "o", passwordHash: "x", role: "owner", job: "owner" as never }).returning();
    const sess = { userId: o!.id, role: "owner", name: "T", job: "owner", businesses: ["polar", "homestory"], flags: { finance: false, health: false, export: false, approve: true }, approveLimitCents: null, features: {} } as never;
    const tw = await import("@/lib/content/d/threads-week");
    const r = await tw.generateThreadsWeek(sess, { business: "homestory", weekStart: WEEK, language: "lv" });
    const week = await tw.threadsWeekFor("homestory");
    expect(r.saved).toBe(week.length);
    const view = await tw.listThreadsWeek(sess, "homestory", WEEK);
    for (const p of view.posts) {
      expect(week.find((s) => s.key === p.slot)?.kind).toBe(p.kind);
      expect(p.ie?.scores).toBeTruthy();
      expect(p.problems).toEqual([]);
    }
    const strat = f.calls.find((c) => text(c.params).startsWith("STRATEGIST TASK"))!;
    expect(text(strat.params)).toContain("THREADS WEEK MODE");
    expect(text(strat.params)).toContain("Nedēļa ar īsiem Threads ierakstiem zīmolam");
    const copy = f.calls.find((c) => text(c.params).startsWith("COPYWRITER TASK") && c.params.model === envm.env().ANTHROPIC_MODEL_FAST)!;
    expect(copy.params.output_config.effort).toBe("low");
    expect(text(copy.params)).toContain("THREADS FORMAT v1 (layout of every Threads text");
    expect(text(copy.params)).toContain("THREADS WEEK MODE: each idea is one post");
  });
});
