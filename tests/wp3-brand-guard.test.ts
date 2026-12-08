/**
 * WP-3 P1-8 (audit 09.12): never mix brands on the server. A post / carousel of one business refuses pool materials of the other
 * business; «Общее» materials and files outside the pool are fine. Covers /api/posts and every carousel path (createCarouselPost).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { freshDb, mkUsers, loginAs, type Users } from "./e5-setup";

useTestEnv();
vi.mock("@/lib/queue", async () => ({
  Q: { publishPost: "publish-post", renderPost: "render-post", generatePost: "generate-post", notify: "notify", ingestAsset: "ingest-asset", generateCarousel: "generate-carousel" },
  enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(),
}));
vi.mock("next/headers", async () => {
  const s = await import("./e5-setup");
  return {
    cookies: async () => ({ get: (n: string) => (s.jar.has(n) ? { name: n, value: s.jar.get(n)! } : undefined), set: (n: string, v: string) => { s.jar.set(n, v); }, delete: (n: string) => { s.jar.delete(n); } }),
    headers: async () => new Headers(),
  };
});

let dbm: typeof import("@/lib/db");
let U: Users;
const ids: Record<"polar" | "homestory" | "common" | "legacy", string> = { polar: "", homestory: "", common: "", legacy: "" };
const req = (body: unknown) => new Request("http://x/api/posts", { method: "POST", body: JSON.stringify(body) });

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await freshDb();
  await dbm.db().execute(sql`truncate posts, post_events, assets, material_items, users, brand restart identity cascade`);
  U = await mkUsers();
  const { db, schema } = dbm;
  const asset = async () => (await db().insert(schema.assets).values({ kind: "image", mime: "image/jpeg", storageKey: `pool/k${Math.random()}`, sizeBytes: 1, sha256: String(Math.random()), source: "web", visibility: "private", dataClass: "C1" } as never).returning())[0]!.id;
  for (const b of ["polar", "homestory", "common"] as const) {
    ids[b] = await asset();
    await db().insert(schema.materialItems).values({ kind: "photo", business: b === "common" ? null : b, assetId: ids[b], state: "ready", ingestState: "done" } as never);
  }
  ids.legacy = await asset(); // a library file without a pool material
});
afterAll(async () => { await freshDb(); await dbm.closeDb(); });

describe("never mix brands", () => {
  it("foreignAssetIds: only the other brand's materials", async () => {
    const { foreignAssetIds } = await import("@/lib/posts");
    expect(await foreignAssetIds("polar", [ids.polar, ids.common, ids.legacy, ids.homestory])).toEqual([ids.homestory]);
    expect(await foreignAssetIds("homestory", [ids.polar, ids.homestory])).toEqual([ids.polar]);
    expect(await foreignAssetIds("polar", [])).toEqual([]);
  });

  it("POST /api/posts refuses another brand's photo with a human text, accepts own + «Общее»", async () => {
    await loginAs(U.owner);
    const R = await import("@/app/api/posts/route");
    const bad = await R.POST(req({ format: "post", business: "polar", assetIds: [ids.polar, ids.homestory], autoGenerate: false }));
    expect(bad.status).toBe(400);
    const j = await bad.json();
    expect(String(j.error)).toMatch(/другого бренда/u);
    const { db, schema } = dbm;
    expect((await db().select().from(schema.posts)).length).toBe(0);
    const ok = await R.POST(req({ format: "post", business: "polar", assetIds: [ids.polar, ids.common, ids.legacy], autoGenerate: false }));
    expect(ok.status).toBe(200);
  });

  it("every carousel path refuses another brand's photo", async () => {
    const { createCarouselPost } = await import("@/lib/content/carousel/pipeline");
    await expect(createCarouselPost({ business: "homestory", request: "Шторы", assetIds: [ids.homestory, ids.polar], userId: null })).rejects.toThrow(/другого бренда/u);
    const p = await createCarouselPost({ business: "homestory", request: "Шторы", assetIds: [ids.homestory, ids.common], userId: null });
    expect(p.sourceAssetIds).toEqual([ids.homestory, ids.common]);
  });

  it("createPost itself guards every path: a known brand refuses the other's materials; without a brand (bot, assistant) it takes the materials' brand, a mix is refused", async () => {
    const { createPost } = await import("@/lib/posts");
    await expect(createPost({ format: "post", business: "polar", assetIds: [ids.homestory], autoGenerate: false, userId: null })).rejects.toThrow(/другого бренда/u);
    const hs = await createPost({ format: "post", assetIds: [ids.homestory, ids.common], autoGenerate: false, userId: null });
    expect(hs.business).toBe("homestory");
    await expect(createPost({ format: "post", assetIds: [ids.homestory, ids.polar], autoGenerate: false, userId: null })).rejects.toThrow(/обоих брендов/u);
    const common = await createPost({ format: "post", assetIds: [ids.common, ids.legacy], autoGenerate: false, userId: null });
    expect(common.business).toBe("polar");
  });
});
