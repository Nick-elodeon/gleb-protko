/**
 * M0-1 (MARKETING-PLAN A.0-1): «фото с лицом / unknown не уходит в модель». `aiMayDescribe` decides before any call;
 * `describeImage` asks it first; the gateway refuses inline images whose asset is not declared or not allowed.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let ai: typeof import("@/lib/ai");
let client: typeof import("@/lib/ai/client");
let gw: typeof import("@/lib/ai/gateway");
let gate: typeof import("@/lib/pool/gate");
let assets: typeof import("@/lib/assets");
let settings: typeof import("@/lib/settings");
const D = () => dbm.db();
const S = () => dbm.schema;
let img: Buffer;
let f: ReturnType<typeof fixture>;

beforeAll(async () => {
  dbm = await import("@/lib/db");
  ai = await import("@/lib/ai");
  client = await import("@/lib/ai/client");
  gw = await import("@/lib/ai/gateway");
  gate = await import("@/lib/pool/gate");
  assets = await import("@/lib/assets");
  settings = await import("@/lib/settings");
  img = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#6ab" } }).jpeg().toBuffer();
});
afterAll(async () => { client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test";
  (await import("@/lib/env")).resetEnvCache();
  await resetAiDb();
  f = fixture((p) => (p.tool_choice?.name === "save" ? { description: "Купель", tags: ["купель"] } : { pillar: "education", frames: [{ template: "post_quote", assetIndex: null, fields: { quote: "Холод" } }], caption: "Текст", hashtags: [] }));
  client.setFixtureClient(f.client);
});

/** A pool photo with the given people state (business polar). */
async function material(people: "unknown" | "none" | "present", over: Partial<typeof dbm.schema.materialItems.$inferInsert> = {}) {
  const a = await assets.ingestBuffer({ buf: img, mime: "image/jpeg", name: "x.jpg", business: "polar" });
  await D().update(S().materialItems).set({ peopleState: people, peopleSource: people === "unknown" ? null : "human", ...over }).where(eq(S().materialItems.id, a.materialId));
  return a;
}
const imageCalls = () => f.calls.filter((c) => JSON.stringify(c.params.messages).includes("\"type\":\"image\""));

describe("aiMayDescribe (pure)", () => {
  const base = { kind: "photo" as const, peopleState: "none" as const, peopleSource: "human" as const, aiAllowed: false, sensitive: false, minorsPossible: false, state: "inbox" as const, deletedAt: null };
  const on = { describePeopleless: true };
  it("only confirmed «без людей» with the business setting on, or the owner's explicit ai_allowed", () => {
    expect(gate.aiMayDescribe(base, on)).toEqual({ ok: true });
    expect(gate.aiMayDescribe({ ...base, peopleSource: "detector" }, on)).toEqual({ ok: true });
    expect(gate.aiMayDescribe(base, { describePeopleless: false })).toEqual({ ok: false, reason: "business_off" });
    expect(gate.aiMayDescribe({ ...base, peopleSource: null }, on)).toEqual({ ok: false, reason: "people_unconfirmed" });
    expect(gate.aiMayDescribe({ ...base, peopleState: "unknown", peopleSource: null }, on)).toEqual({ ok: false, reason: "people_unknown" });
    expect(gate.aiMayDescribe({ ...base, peopleState: "present" }, on)).toEqual({ ok: false, reason: "people_present" });
    expect(gate.aiMayDescribe({ ...base, peopleState: "present", aiAllowed: true }, { describePeopleless: false })).toEqual({ ok: true });
  });
  it("hard blocks win over ai_allowed: minors, sensitive (health), C3/C4, hold, deleted, no material", () => {
    const allowed = { ...base, aiAllowed: true };
    expect(gate.aiMayDescribe({ ...allowed, minorsPossible: true }, on).ok).toBe(false);
    expect(gate.aiMayDescribe({ ...allowed, sensitive: true }, on).ok).toBe(false);
    expect(gate.aiMayDescribe(allowed, { ...on, assetClass: "C3" })).toEqual({ ok: false, reason: "health_class" });
    expect(gate.aiMayDescribe(allowed, { ...on, assetClass: "C4" }).ok).toBe(false);
    expect(gate.aiMayDescribe({ ...allowed, state: "hold" }, on).ok).toBe(false);
    expect(gate.aiMayDescribe({ ...allowed, deletedAt: new Date() }, on).ok).toBe(false);
    expect(gate.aiMayDescribe({ ...allowed, kind: "voice" }, on).ok).toBe(false);
    expect(gate.aiMayDescribe(null, on)).toEqual({ ok: false, reason: "no_material" });
  });
});

describe("describeImage: the model is not called for faces / unknown / no class", () => {
  it("people present → no call; unknown → no call; no asset → no call; even with the business setting on", async () => {
    await settings.setSetting("pool.ai", { describePeopleless: true }, "polar");
    const withFace = await material("present");
    const unknown = await material("unknown");
    expect(await ai.describeImage(img, { assetId: withFace.id })).toEqual({ description: "", tags: [] });
    expect(await ai.describeImage(img, { assetId: unknown.id })).toEqual({ description: "", tags: [] });
    expect(await ai.describeImage(img)).toEqual({ description: "", tags: [] });
    expect(f.calls).toHaveLength(0);
    expect(await D().select().from(S().aiRuns)).toHaveLength(0);
  });

  it("a fresh upload (people unknown by default) is never described", async () => {
    await settings.setSetting("pool.ai", { describePeopleless: true }, "polar");
    const a = await assets.ingestBuffer({ buf: img, mime: "image/jpeg", name: "fresh.jpg", business: "polar" });
    expect(await ai.describeImage(img, { assetId: a.id })).toEqual({ description: "", tags: [] });
    expect(f.calls).toHaveLength(0);
  });

  it("«без людей» confirmed but the business setting off → no call; on → one call, image declared", async () => {
    const none = await material("none");
    await settings.setSetting("pool.ai", { describePeopleless: false }, "polar"); // default is on since 19.11
    expect(await ai.describeImage(img, { assetId: none.id })).toEqual({ description: "", tags: [] });
    expect(f.calls).toHaveLength(0);
    await settings.setSetting("pool.ai", { describePeopleless: true }, "polar");
    expect(await ai.describeImage(img, { assetId: none.id })).toEqual({ description: "Купель", tags: ["купель"] });
    expect(f.calls).toHaveLength(1);
    const [run] = await D().select().from(S().aiRuns);
    expect(run).toMatchObject({ agentKey: "describe_image", status: "succeeded", business: "polar" });
    expect(JSON.stringify(run.input)).not.toContain("base64");
  });

  it("owner's explicit ai_allowed opens a photo with people (not minors, not sensitive)", async () => {
    const allowed = await material("present", { aiAllowed: true });
    expect((await ai.describeImage(img, { assetId: allowed.id })).description).toBe("Купель");
    const kid = await material("present", { aiAllowed: true, minorsPossible: true });
    expect(await ai.describeImage(img, { assetId: kid.id })).toEqual({ description: "", tags: [] });
    expect(f.calls).toHaveLength(1);
  });
});

describe("gateway: inline images are checked like asset references", () => {
  const call = (ids?: string[]) => gw.callModel({
    agentKey: "describe_image", tier: "fast", maxTokens: 50, inlineImageAssetIds: ids,
    messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: img.toString("base64") } }, { type: "text", text: "?" }] }],
    tools: [{ name: "save", description: "x", input_schema: { type: "object", properties: {} } }], toolChoice: { type: "tool", name: "save" },
  });

  it("an inline image without a declared asset (no class) → the gateway throws asset_class, no call, refusal logged", async () => {
    await expect(call()).rejects.toMatchObject({ name: "AiUnavailable", reason: "asset_class" });
    expect(f.calls).toHaveLength(0);
    const [run] = await D().select().from(S().aiRuns);
    expect(run).toMatchObject({ status: "cancelled", reason: "asset_class" });
  });

  it("declared but not allowed: pool photo with a face, legacy public C2 upload → refused; public C1 library file → allowed", async () => {
    await settings.setSetting("pool.ai", { describePeopleless: true }, "polar");
    const face = await material("present");
    await expect(call([face.id])).rejects.toMatchObject({ reason: "asset_class" });
    const [legacy] = await D().insert(S().assets).values({ kind: "image", storageKey: "img/2026/11/00000000-0000-4000-8000-0000000000c2.jpg", mime: "image/jpeg", visibility: "public", dataClass: "C2" }).returning();
    await expect(call([legacy.id])).rejects.toMatchObject({ reason: "asset_class" });
    const [health] = await D().insert(S().assets).values({ kind: "image", storageKey: "att/2026/00000000-0000-4000-8000-0000000000c3.jpg", mime: "image/jpeg", visibility: "public", dataClass: "C3" }).returning();
    await expect(call([health.id])).rejects.toMatchObject({ reason: "asset_class" });
    // Count mismatch (two images, one id) is refused too.
    const [lib] = await D().insert(S().assets).values({ kind: "image", storageKey: "img/2026/11/00000000-0000-4000-8000-0000000000c1.jpg", mime: "image/jpeg", visibility: "public", dataClass: "C1" }).returning();
    expect(f.calls).toHaveLength(0);
    await call([lib.id]);
    expect(f.calls).toHaveLength(1);
    // The allowlist holds only agents with their own per-call human act (receipt photos, wave 5C; the photo attached to one estimate request, 15.12).
    expect([...gw.INLINE_IMAGE_AGENTS]).toEqual(["receipt_reader", "estimate_assistant", "estimate_price_reader"]);
  });
});

describe("post generation shows the model only allowed photos", () => {
  it("a photo with people in the post sources goes as text only (no image block)", async () => {
    const face = await material("present");
    const posts = await import("@/lib/posts");
    vi.spyOn(posts, "runRender").mockResolvedValue(undefined as never);
    const [p] = await D().insert(S().posts).values({ format: "post", language: "ru", brief: "Холод", business: "polar", sourceAssetIds: [face.id] } as never).returning();
    await posts.runGenerate(p.id).catch(() => undefined);
    expect(f.calls.length).toBeGreaterThan(0);
    expect(imageCalls()).toHaveLength(0);
  });

  it("a confirmed people-free photo (business setting on) is shown, with its asset declared", async () => {
    await settings.setSetting("pool.ai", { describePeopleless: true }, "polar");
    const none = await material("none");
    const posts = await import("@/lib/posts");
    const [p] = await D().insert(S().posts).values({ format: "post", language: "ru", brief: "Холод", business: "polar", sourceAssetIds: [none.id] } as never).returning();
    await posts.runGenerate(p.id).catch(() => undefined);
    expect(imageCalls()).toHaveLength(1);
  });
});
