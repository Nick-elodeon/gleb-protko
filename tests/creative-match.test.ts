/** M3-6: ad thumbnail ↔ pool material by SHA-256 / dHash; only a proposal until a person confirms; then a hash_match link. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import sharp from "sharp";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { sess } from "./meta-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
let M: typeof import("@/lib/marketing/creative/match"), dbm: typeof import("@/lib/db");
beforeAll(async () => { M = await import("@/lib/marketing/creative/match"); dbm = await import("@/lib/db"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); });

const img = (seed: number) => sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 10, g: 10, b: 10 } } })
  .composite([{ input: Buffer.from(`<svg width="64" height="64"><rect x="${seed}" y="0" width="20" height="64" fill="white"/><circle cx="40" cy="40" r="${10 + seed / 4}" fill="gray"/></svg>`), top: 0, left: 0 }]).jpeg({ quality: 90 }).toBuffer();

describe("creative ↔ material", () => {
  it("near-duplicate thumbnail → proposed by dHash; unrelated → nothing; confirm → link + material_id", async () => {
    const original = await img(4);
    const recompressed = await sharp(original).jpeg({ quality: 40 }).toBuffer();
    const other = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 200, g: 30, b: 30 } } }).composite([{ input: Buffer.from(`<svg width="64" height="64"><rect x="40" y="0" width="5" height="64" fill="black"/></svg>`), top: 0, left: 0 }]).jpeg().toBuffer();
    const [mat] = await dbm.db().insert(dbm.schema.materialItems).values({ business: "polar", kind: "image", phash: await M.dhash(original) } as never).returning();
    await dbm.db().insert(dbm.schema.adsObjects).values([
      { platform: "meta", accountId: "act", level: "ad", externalId: "a1", business: "polar", name: "a1", creative: { thumbnailUrl: "https://cdn.example/t1.jpg" } },
      { platform: "meta", accountId: "act", level: "ad", externalId: "a2", business: "polar", name: "a2", creative: { thumbnailUrl: "https://cdn.example/t2.jpg" } },
    ]);
    const fetched: string[] = [];
    const n = await M.proposeMatches("polar", async (u) => { fetched.push(u); return u.endsWith("t1.jpg") ? recompressed : other; });
    expect(n).toBe(1);
    expect(fetched).toHaveLength(2);
    const [m] = await dbm.db().select().from(dbm.schema.adMaterialMatches);
    expect(m).toMatchObject({ adExternalId: "a1", materialId: mat.id, method: "dhash", status: "proposed" });
    // a proposal does not link anything yet
    expect(await dbm.db().select().from(dbm.schema.adCreativeLinks)).toHaveLength(0);
    await expect(M.decideMatch(sess("manager", ["homestory"]), m.id, true)).rejects.toThrow();
    await M.decideMatch(sess("owner"), m.id, true);
    const [link] = await dbm.db().select().from(dbm.schema.adCreativeLinks);
    expect(link).toMatchObject({ linkSource: "hash_match", materialIds: [mat.id] });
    const [ad] = await dbm.db().select().from(dbm.schema.adsObjects).where(eq(dbm.schema.adsObjects.externalId, "a1"));
    expect(ad.materialId).toBe(mat.id);
  });

  it("hamming distance basics", () => {
    expect(M.hamming(0n, 0n)).toBe(0);
    expect(M.hamming(0n, -1n)).toBe(64);
    expect(M.hamming(5n, 4n)).toBe(1);
  });
});
