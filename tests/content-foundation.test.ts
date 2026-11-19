/**
 * Wave 5 (A): schema 0010_content_foundation, entities, approvals kinds, can() actions, feature flags, events, nav tabs.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
const D = () => dbm.db();
const S = () => dbm.schema;

beforeAll(async () => { dbm = await import("@/lib/db"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); });

describe("migration 0010_content_foundation", () => {
  it("creates every new table; tests truncate all of them", async () => {
    const { CONTENT_FOUNDATION_TABLES } = await import("@/lib/db/schema");
    const rows = (await D().execute(sql`select table_name from information_schema.tables where table_schema = 'public'`)) as unknown as { table_name: string }[];
    const have = new Set(rows.map((r) => r.table_name));
    for (const t of CONTENT_FOUNDATION_TABLES) expect(have.has(t), t).toBe(true);
    const setup = readFileSync("tests/setup-db.ts", "utf8");
    for (const t of CONTENT_FOUNDATION_TABLES) expect(setup.includes(` ${t},`) || setup.includes(` ${t} restart`), `truncate ${t}`).toBe(true);
  });

  it("only adds: no DROP / RENAME / ALTER TYPE in the migration; old rows get safe defaults", async () => {
    const m = readFileSync("drizzle/0010_content_foundation.sql", "utf8");
    expect(m).not.toMatch(/\bDROP\b|\bRENAME\b|ALTER COLUMN|ALTER TYPE|\bTRUNCATE\b|\bDELETE\b/i);
    const [p] = await D().insert(S().posts).values({ format: "post" }).returning();
    expect(p.currentVersion).toBe(0);
    expect(p.composition).toBeNull();
    const [i] = await D().insert(S().contentIdeas).values({ title: "Идея", format: "post", pillar: "education" }).returning();
    expect(i).toMatchObject({ status: "new", source: "manual", business: null, details: {} });
    const [r] = await D().insert(S().aiRuns).values({ agentKey: "x", mode: "ai", status: "succeeded" }).returning();
    expect(r).toMatchObject({ provider: "anthropic", modality: "text", feature: null });
    expect(m).toContain(`UPDATE "content_ideas" SET "status" = 'done' WHERE "used" = true`);
  });

  it("0011 only adds columns (social_connections.meta, posts.story_asset_ids) and moves the old pseudo scope into meta", async () => {
    const m = readFileSync("drizzle/0011_content_wave5.sql", "utf8");
    expect(m).not.toMatch(/\bDROP\b|\bRENAME\b|ALTER COLUMN|ALTER TYPE|\bTRUNCATE\b|\bDELETE\b/i);
    expect(m).toContain('ADD COLUMN "meta" jsonb');
    expect(m).toContain('ADD COLUMN "story_asset_ids" jsonb');
    const [c] = await D().insert(S().socialConnections).values({ business: "polar", channel: "threads", externalId: "mig-1" }).returning();
    expect(c.meta).toEqual({});
    const [p] = await D().insert(S().posts).values({ format: "carousel" }).returning();
    expect(p.storyAssetIds).toEqual([]);
  });

  it("delivery request_key is unique (idempotent publishing); tags unique per business, case-insensitive", async () => {
    const v = { postId: "00000000-0000-0000-0000-000000000001", business: "polar" as const, channel: "instagram", requestKey: "post:1:v1:ig:feed" };
    await D().insert(S().publicationDeliveries).values(v);
    await expect(D().insert(S().publicationDeliveries).values(v)).rejects.toThrow();
    await D().insert(S().libraryTags).values({ business: "polar", name: "Лето" });
    await expect(D().insert(S().libraryTags).values({ business: "polar", name: "лето" })).rejects.toThrow();
    await D().insert(S().libraryTags).values({ business: "homestory", name: "лето" });
  });
});

describe("platform registration", () => {
  it("entities: content cards resolve through the registry", async () => {
    const ent = await import("@/lib/entities");
    for (const t of ["content_idea", "post_version", "design_lesson", "trend_card", "plan_run", "publication_delivery", "social_connection", "ads_analysis_run", "seo_audit_run", "knowledge_entry"]) {
      expect(ent.isEntityType(t), t).toBe(true);
    }
    const [i] = await D().insert(S().contentIdeas).values({ title: "Сауна зимой", format: "carousel", pillar: "education", business: "polar" }).returning();
    expect(await ent.entityRef("content_idea", i.id)).toMatchObject({ label: "Идея контента", title: "Сауна зимой", href: `/content/plan?idea=${i.id}`, business: "polar" });
    expect(await ent.entityRef("seo_audit_run", "not-a-uuid").catch(() => "x")).toBeNull();
    const [c] = await D().insert(S().socialConnections).values({ business: "homestory", channel: "instagram", externalId: "1784", username: "homestory_riga", tokenCipher: "CIPHER" }).returning();
    const ref = await ent.entityRef("social_connection", c.id);
    expect(JSON.stringify(ref)).not.toContain("CIPHER");
  });

  it("approvals: new kinds are known and registered (group «Контент»)", async () => {
    const ap = await import("@/lib/approvals");
    for (const k of ["content.plan", "content.lesson", "content.connect", "ads.hypothesis"]) {
      expect(ap.KNOWN_KINDS as readonly string[]).toContain(k);
      expect(ap.kindSpec(k).label).not.toBe(k);
      expect(typeof ap.kindSpec(k).version).toBe("function");
    }
    expect(ap.kindSpec("content.plan").group).toBe("Контент");
  });

  it("post.publish fingerprint: unchanged for posts without versions, includes the version for v2 posts", async () => {
    const ap = await import("@/lib/approvals");
    const [p] = await D().insert(S().posts).values({ format: "post", caption: "Текст", hashtags: ["#a"] }).returning();
    const old = createHash("sha1").update(JSON.stringify([p.caption, p.hashtags, p.outputAssetIds, p.coverAssetId, p.format, p.language])).digest("hex").slice(0, 16);
    expect(await ap.kindSpec("post.publish").version!(p.id)).toBe(old);
    await D().update(S().posts).set({ currentVersion: 1, composition: { slides: [] } }).where(eq(S().posts.id, p.id));
    const v1 = await ap.kindSpec("post.publish").version!(p.id);
    expect(v1).not.toBe(old);
    await D().update(S().posts).set({ currentVersion: 2 }).where(eq(S().posts.id, p.id));
    expect(await ap.kindSpec("post.publish").version!(p.id)).not.toBe(v1);
  });

  it("can(): content actions by role; SMM writes content but does not publish or see ads", async () => {
    const { can } = await import("@/lib/auth/can");
    const base = { userId: "u", name: "x", businesses: ["polar", "homestory"] as ("polar" | "homestory")[], flags: { finance: false, health: false, export: false, approve: false }, approveLimitCents: null, features: {} };
    const owner = { ...base, role: "owner" as const, job: "owner" as const };
    const manager = { ...base, role: "manager" as const, job: "manager" as const };
    const smm = { ...base, role: "staff" as const, job: "smm" as const };
    const master = { ...base, role: "staff" as const, job: "master" as const };
    expect(["content.write", "content.publish", "content.lesson", "content.connect", "ads.read", "ads.analyze", "seo.run"].every((a) => can(owner, a as never))).toBe(true);
    expect(can(manager, "content.write")).toBe(true);
    expect(can(manager, "content.publish")).toBe(false);
    expect(can(manager, "content.connect")).toBe(false);
    expect(can(smm, "content.write")).toBe(true);
    expect(can(smm, "seo.run")).toBe(true);
    expect(can(smm, "ads.read")).toBe(false);
    expect(can(master, "content.write")).toBe(false);
    expect(can({ ...manager, businesses: ["polar"] }, "content.write", { business: "homestory" })).toBe(false);
  });

  it("feature flags of wave 5: integrated packages on, remix and shared lessons off; tabs follow their flag", async () => {
    const { FEATURE_DEFAULTS, CONTENT_FLAGS, loadFeatureFlags, setFeatureFlag } = await import("@/lib/auth/flags");
    const OFF = ["content.remix", "content.shared_lessons"];
    for (const f of CONTENT_FLAGS) expect(FEATURE_DEFAULTS[f], f).toBe(!OFF.includes(f));
    const nav = await import("@/components/nav-config");
    const flags = await loadFeatureFlags();
    expect(nav.visibleTabs(nav.CONTENT_TABS, flags).map((t) => t.href)).toEqual(["/content/calendar", "/content/plan", "/content/studio", "/content/pool", "/content/library", "/content/knowledge", "/content/trends", "/content/video", "/content/queue", "/content/seo", "/content/approvals"]);
    expect(nav.visibleTabs(nav.ADS_TABS, flags).map((t) => t.href)).toEqual(["/ads", "/ads/ads", "/ads/analysis", "/ads/history", "/ads/meta", "/ads/google", "/ads/money"]); // read-only cabinets are ON; /ads/funnel needs ads.attribution (off)
    const { MARKETING_FLAGS, ADS_FLAGS } = await import("@/lib/auth/flags");
    const KNOWN = [...CONTENT_FLAGS, ...MARKETING_FLAGS, ...ADS_FLAGS] as readonly string[]; // M0-3: Meta/Google tabs sit behind their own flags
    for (const t of [...nav.CONTENT_TABS, ...nav.ADS_TABS]) if (t.flag) expect(KNOWN.includes(t.flag), t.flag).toBe(true);
    await setFeatureFlag("content.plan", true);
    expect(nav.visibleTabs(nav.CONTENT_TABS, await loadFeatureFlags()).map((t) => t.href)).toContain("/content/plan");
    await setFeatureFlag("content.plan", false);
  });

  it("engine loads the content rules module; events of wave 5 can be emitted in a transaction", async () => {
    expect(readFileSync("src/lib/engine/index.ts", "utf8")).toContain(`import "../content/rules";`);
    await import("@/lib/engine");
    const { withTx, emit, SYSTEM } = await import("@/lib/mutate");
    const id = await withTx((tx) => emit(tx, "post.version_created", { data: { postId: "p1", version: 1, source: "manual" }, entity: { type: "post", id: "p1" }, actor: SYSTEM }));
    expect(id).toBeTruthy();
    const [e] = await D().select().from(S().domainEvents).where(eq(S().domainEvents.name, "post.version_created"));
    expect(e.payload).toEqual({ postId: "p1", version: 1, source: "manual" });
  });
});
