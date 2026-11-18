/** M1-6: material_usages from createPost, slide backgrounds, publication, backfill; uses_count / last_used_at stay in step. */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { mkMaterial } from "./pool-helpers";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { generatePost: "generate-post", ingestAsset: "ingest-asset", renderPost: "render-post", publishPost: "publish-post" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }) }));

let dbm: typeof import("@/lib/db");
let U: typeof import("@/lib/pool/usage");
let posts: typeof import("@/lib/posts");
const D = () => dbm.db();
const S = () => dbm.schema;
const mat = async (id: string) => (await D().select().from(S().materialItems).where(eq(S().materialItems.id, id)))[0];

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  U = await import("@/lib/pool/usage");
  posts = await import("@/lib/posts");
});
afterAll(async () => { await dbm.closeDb(); });

describe("material_usages", () => {
  it("createPost records one usage per pool asset and counts it; a non-pool asset leaves no trace", async () => {
    const a = await mkMaterial({ peopleState: "none" }), b = await mkMaterial({ peopleState: "none" });
    const [plain] = await D().insert(S().assets).values({ kind: "image", storageKey: "uploads/plain.jpg", mime: "image/jpeg", bytes: 10, source: "upload" }).returning();
    const post = await posts.createPost({ format: "carousel", language: "ru", brief: "x", assetIds: [a.assetId, b.assetId, plain.id] } as never);
    const us = await D().select().from(S().materialUsages).where(eq(S().materialUsages.postId, post.id));
    expect(us.map((u) => u.materialId).sort()).toEqual([a.id, b.id].sort());
    expect(us.every((u) => u.role === "source" && !u.publishedAt)).toBe(true);
    expect((await mat(a.id)).usesCount).toBe(1);
    expect((await mat(a.id)).lastUsedAt).not.toBeNull();
    // the second post with the same photo: uses_count 2, still one row per (post, material, role)
    await posts.createPost({ format: "post", language: "ru", brief: "y", assetIds: [a.assetId] } as never);
    expect((await mat(a.id)).usesCount).toBe(2);
    await U.recordPostUsage(D(), post.id, [a.assetId]);
    expect((await D().select().from(S().materialUsages).where(eq(S().materialUsages.postId, post.id)))).toHaveLength(2);
  });

  it("a slide background replaces the old usage; the old material is released", async () => {
    const a = await mkMaterial({ peopleState: "none" }), b = await mkMaterial({ peopleState: "none" });
    const [post] = await D().insert(S().posts).values({ format: "carousel", language: "ru", status: "draft" } as never).returning();
    await U.replaceSlideBackground(D(), post.id, 1, a.assetId);
    expect((await mat(a.id)).usesCount).toBe(1);
    await U.replaceSlideBackground(D(), post.id, 1, b.assetId);
    expect((await mat(a.id)).usesCount).toBe(0);
    expect((await mat(b.id)).usesCount).toBe(1);
    const us = await D().select().from(S().materialUsages).where(eq(S().materialUsages.postId, post.id));
    expect(us).toHaveLength(1);
    expect(us[0]).toMatchObject({ role: "slide_bg", slideIndex: 1, materialId: b.id });
  });

  it("publication stamps published_at and last_used_at", async () => {
    const a = await mkMaterial({ peopleState: "none" });
    const [post] = await D().insert(S().posts).values({ format: "post", language: "ru", status: "scheduled" } as never).returning();
    await U.recordPostUsage(D(), post.id, [a.assetId]);
    const at = new Date("2026-11-10T10:00:00Z");
    await U.markPostPublished(post.id, at);
    const [u] = await D().select().from(S().materialUsages).where(eq(S().materialUsages.postId, post.id));
    expect(u.publishedAt?.toISOString()).toBe(at.toISOString());
    expect((await mat(a.id)).lastUsedAt?.toISOString()).toBe(at.toISOString());
  });

  it("backfill: posts made before usages existed get them; running twice adds nothing", async () => {
    const a = await mkMaterial({ peopleState: "none" });
    const [post] = await D().insert(S().posts).values({ format: "post", language: "ru", status: "published", publishedAt: new Date("2026-10-01T09:00:00Z"), sourceAssetIds: [a.assetId] } as never).returning();
    expect(await U.backfillMaterialUsages()).toBeGreaterThan(0);
    const us = await D().select().from(S().materialUsages).where(eq(S().materialUsages.postId, post.id));
    expect(us).toHaveLength(1);
    expect(us[0].publishedAt?.toISOString()).toBe("2026-10-01T09:00:00.000Z");
    expect((await mat(a.id)).usesCount).toBe(1);
    expect(await U.backfillMaterialUsages()).toBe(0);
  });
});
