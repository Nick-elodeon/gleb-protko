/** M1-6/M1-11: «люди согласны» is one tap per shoot, organic only; later files of the shoot inherit it; removing it holds and asks to take posts down. */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { writeFile, mkdtemp } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { useTestEnv, resetDb } from "./setup-db";
import { mkMaterial, jpegSeed } from "./pool-helpers";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { ingestAsset: "ingest-asset" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }) }));

let dbm: typeof import("@/lib/db");
let C: typeof import("@/lib/pool/consent");
const D = () => dbm.db();
const S = () => dbm.schema;
let owner: { kind: "user"; id: string };

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  C = await import("@/lib/pool/consent");
  const [u] = await D().insert(S().users).values({ email: "o@local", name: "Глеб", role: "owner", job: "owner" as never, passwordHash: "x" }).returning();
  owner = { kind: "user", id: u.id };
});
afterAll(async () => { await dbm.closeDb(); });

async function shoot(n: number) {
  const [col] = await D().insert(S().materialCollections).values({ kind: "shoot", sourceRef: `t:${Math.random()}` }).returning();
  const ms = [];
  for (let i = 0; i < n; i++) { const m = await mkMaterial({ peopleState: "present" }); ms.push(m); await D().insert(S().materialCollectionItems).values({ collectionId: col.id, materialId: m.id }); }
  return { col, ms };
}

describe("one-tap mark", () => {
  it("writes one organic/verbal row per material with the sign version, author and time; never covers ads or AI", async () => {
    const { col, ms } = await shoot(3);
    const r = await C.markCollectionPeopleOk(col.id, owner);
    expect(r.materials).toBe(3);
    const rows = await D().select().from(S().materialConsents).where(eq(S().materialConsents.collectionId, col.id));
    expect(rows).toHaveLength(3);
    for (const x of rows) {
      expect(x).toMatchObject({ scope: "photo_organic", basis: "verbal_logged", policyVersion: "sign:v1", obtainedBy: owner.id, contactId: null });
      expect(x.validUntil.getTime() - x.obtainedAt.getTime()).toBeGreaterThan(23 * 30 * 86_400_000);
    }
    expect((await C.checkMaterials(ms.map((m) => m.id), "organic")).every((c) => c.outcome.ok)).toBe(true);
    expect((await C.checkMaterials(ms.map((m) => m.id), "paid_ads")).every((c) => !c.outcome.ok)).toBe(true);
    const { aiGateForAsset } = await import("@/lib/pool/gate");
    expect((await aiGateForAsset(ms[0].assetId)).ok).toBe(false);
    // idempotent
    await C.markCollectionPeopleOk(col.id, owner);
    expect(await D().select().from(S().materialConsents).where(eq(S().materialConsents.collectionId, col.id))).toHaveLength(3);
  });

  it("a file that arrives in a marked shoot later inherits the mark (ingestMaterial)", async () => {
    const { col } = await shoot(1);
    await C.markCollectionPeopleOk(col.id, owner);
    const { ingestMaterial } = await import("@/lib/pool/ingest");
    const buf = await jpegSeed(77);
    const dir = await mkdtemp(path.join(tmpdir(), "gp-po-"));
    const file = path.join(dir, "x.jpg");
    await writeFile(file, buf);
    const r = await ingestMaterial({ externalId: "late-1", filePath: file, sha256: createHash("sha256").update(buf).digest("hex"), size: buf.length, mime: "image/jpeg", name: "x.jpg", collectionId: col.id, userId: owner.id, peopleState: "present" });
    expect(r.status).toBe("created");
    if (r.status !== "created") return;
    const cs = await D().select().from(S().materialConsents).where(eq(S().materialConsents.materialId, r.materialId));
    expect(cs).toHaveLength(1);
    expect(cs[0].scope).toBe("photo_organic");
  });

  it("removing the mark revokes its rows, holds materials with people, and asks to take a published post down within 3 working days", async () => {
    const { col, ms } = await shoot(2);
    await C.markCollectionPeopleOk(col.id, owner);
    const [post] = await D().insert(S().posts).values({ format: "post", language: "ru", status: "published", caption: "Пост со съёмки", business: "polar" } as never).returning();
    await D().insert(S().materialUsages).values({ materialId: ms[0].id, assetId: ms[0].assetId, postId: post.id, role: "source" });
    const r = await C.unmarkCollectionPeopleOk(col.id, owner);
    expect(r.held).toBe(2);
    const rows = await D().select().from(S().materialConsents).where(eq(S().materialConsents.collectionId, col.id));
    expect(rows.every((x) => x.revokedAt)).toBe(true);
    const held = await D().select().from(S().materialItems).where(eq(S().materialItems.id, ms[0].id));
    expect(held[0]).toMatchObject({ state: "hold", holdReason: "quick_mark_removed" });
    const tasks = await D().select().from(S().tasks);
    expect(tasks.some((t) => /Снять публикацию/.test(t.title) && t.dueAt)).toBe(true);
    // marking again brings them back to the inbox
    await C.markCollectionPeopleOk(col.id, owner);
    expect((await D().select().from(S().materialItems).where(eq(S().materialItems.id, ms[0].id)))[0].state).not.toBe("hold");
  });

  it("a material without people needs no mark; «no people» is not turned into consent", async () => {
    const m = await mkMaterial({ peopleState: "none" });
    expect((await C.checkMaterials([m.id], "organic"))[0].outcome.ok).toBe(true);
    expect(await D().select().from(S().materialConsents).where(and(eq(S().materialConsents.materialId, m.id)))).toHaveLength(0);
  });
});
