/**
 * Review of wave 5 package A (docs/council/review-wave5a.md): regressions for the defects found.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetAiDb } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let ai: typeof import("@/lib/ai");
let gem: typeof import("@/lib/ai/gemini-client");
let envm: typeof import("@/lib/env");
const D = () => dbm.db();
const GEMINI_KEY = "AIzaSyTEST_0123456789abcdefghijklmnopqrs";
const PNG_B64 = Buffer.from("fake-png-bytes").toString("base64");
const imageReply = () => ({
  candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: PNG_B64 } }] } }],
  usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 1290, candidatesTokensDetails: [{ modality: "IMAGE", tokenCount: 1290 }] },
});

beforeAll(async () => {
  dbm = await import("@/lib/db");
  ai = await import("@/lib/ai");
  gem = await import("@/lib/ai/gemini-client");
  envm = await import("@/lib/env");
});
afterAll(async () => { gem.setGeminiFixture(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.GEMINI_API_KEY = GEMINI_KEY;
  envm.resetEnvCache();
  await resetAiDb();
  gem.setGeminiFixture(null);
});

describe("gateway reservation under load", () => {
  it("more parallel calls than DB pool connections do not deadlock (policy reads run inside the reservation tx)", async () => {
    gem.setGeminiFixture({ generateContent: async () => { await new Promise((r) => setTimeout(r, 20)); return imageReply(); } });
    await D().execute(sql`insert into ai_config (id, max_images_per_day, monthly_cents) values (1, 100, 100000)`);
    const n = 14;
    const all = Promise.all(Array.from({ length: n }, (_, i) => ai.generateImage({ agentKey: "slide_image", prompt: `p${i}` })));
    const timeout = new Promise<"deadlock">((r) => setTimeout(() => r("deadlock"), 15_000));
    const r = await Promise.race([all.then(() => "ok" as const), timeout]);
    expect(r).toBe("ok");
  });
});

describe("direct Gemini calls with an idempotency key", () => {
  it("a failed attempt does not block a retry with the same key; a duplicate of a live call gets a clear error", async () => {
    let fail = true;
    gem.setGeminiFixture({ generateContent: async () => { if (fail) throw new Error("UNAVAILABLE"); return imageReply(); } });
    const call = () => ai.generateImage({ agentKey: "slide_image", prompt: "фон", idempotencyKey: "slide:1:bg" });
    await expect(call()).rejects.toThrow("UNAVAILABLE");
    fail = false;
    const ok = await call();
    expect(ok.images).toHaveLength(1);
    await expect(call()).rejects.toThrow(/уже/);
    const rows = (await D().execute(sql`select status, idempotency_key from ai_runs order by created_at`)) as unknown as { status: string; idempotency_key: string | null }[];
    expect(rows.map((r) => [r.status, r.idempotency_key])).toEqual([["failed", null], ["succeeded", "slide:1:bg"]]);
  });
});

describe("content cards: business scope and SMM", () => {
  const sess = (o: Record<string, unknown>) => ({
    userId: "00000000-0000-4000-8000-0000000000aa", role: "staff", name: "x", job: "smm", businesses: ["polar"],
    flags: { finance: false, health: false, export: false, approve: false }, approveLimitCents: null, features: {}, ...o,
  }) as unknown as import("@/lib/auth").Session;

  it("a post version takes its post's business: a Polar-only person cannot open a HomeStory version", async () => {
    const ent = await import("@/lib/entities");
    const S = dbm.schema;
    const [p] = await D().insert(S.posts).values({ format: "post", caption: "HS", business: "homestory" }).returning();
    const [v] = await D().insert(S.postVersions).values({ postId: p.id, version: 1, source: "manual" }).returning();
    expect((await ent.entityRef("post_version", v.id))?.business).toBe("homestory");
    const row = (await ent.loadEntity("post_version", v.id))!;
    expect(ent.canOnEntity(sess({ role: "manager", job: "manager" }), "entity.read", "post_version", row)).toBe(false);
    expect(ent.canOnEntity(sess({ role: "manager", job: "manager", businesses: ["homestory"] }), "entity.read", "post_version", row)).toBe(true);
    const [orphan] = await D().insert(S.postVersions).values({ postId: "00000000-0000-0000-0000-00000000dead", version: 1, source: "manual" }).returning();
    expect(await ent.entityRef("post_version", orphan.id)).toBeNull();
  });

  it("SMM may read and comment content cards (content.write includes SMM), not connections or ads money", async () => {
    const { can } = await import("@/lib/auth/can");
    const s = sess({});
    for (const type of ["content_idea", "post_version", "design_lesson", "trend_card", "plan_run", "knowledge_entry", "publication_delivery", "seo_audit_run"]) {
      expect(can(s, "entity.read", { type, business: "polar" }), type).toBe(true);
      expect(can(s, "comment.create", { type, business: "polar" }), type).toBe(true);
    }
    expect(can(s, "entity.read", { type: "social_connection", business: "polar" })).toBe(false);
    expect(can(s, "entity.read", { type: "ads_analysis_run", business: "polar" })).toBe(false);
    expect(can(sess({ job: "master" }), "entity.read", { type: "content_idea", business: "polar" })).toBe(false);
  });
});

describe("safe-fetch address edge cases", () => {
  it("the rest of ::/8 (SIIT ::ffff:0:a.b.c.d and friends) is blocked; mapped public stays public", async () => {
    const { isBlockedAddress, checkUrl } = await import("@/lib/safe-fetch");
    for (const ip of ["::ffff:0:127.0.0.1", "::ffff:0:a9fe:a9fe", "0:0:0:1::1", "::1:0:0:1"]) expect(isBlockedAddress(ip), ip).toBe(true);
    expect(isBlockedAddress("::ffff:8.8.8.8")).toBe(false);
    expect(() => checkUrl("http://[::ffff:0:7f00:1]/")).toThrow();
  });
});
