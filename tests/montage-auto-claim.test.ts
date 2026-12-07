/**
 * The automatic montage of «Ролик из материалов» is claimed once on the server (controller 07.12): a second tab, browser, incognito
 * window or person, and a restored older version, never start a second paid run. DB test.
 */
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { resetDb, useTestEnv } from "./setup-db";

let dbm: typeof import("@/lib/db");
let claim: typeof import("@/lib/video-editor/auto-montage-claim");
beforeAll(async () => {
  useTestEnv();
  dbm = await import("@/lib/db");
  claim = await import("@/lib/video-editor/auto-montage-claim");
});
beforeEach(async () => { await resetDb(); });

const at = "2026-12-07T10:00:00.000Z";
async function project(versions: number) {
  const { db, schema } = dbm;
  const [p] = await db().insert(schema.videoProjects).values({ business: "polar", title: "Polar", currentVersion: versions }).returning();
  for (let v = 1; v <= versions; v++) {
    await db().insert(schema.videoVersions).values({ projectId: p.id, version: v, doc: { duration: 20, words: [], autoMontage: { request: "visi kopā foajē", genre: "vlog", frames: true, at } }, source: "import" });
  }
  return p.id;
}

describe("claimAutoMontage", () => {
  it("only the first of two simultaneous claims wins; every version loses the request (a restored v1 cannot re-run it)", async () => {
    const id = await project(2);
    const results = await Promise.all([claim.claimAutoMontage(id, at), claim.claimAutoMontage(id, at)]);
    expect(results.sort()).toEqual([false, true]);
    const rows = await dbm.db().select().from(dbm.schema.videoVersions).where(eq(dbm.schema.videoVersions.projectId, id));
    expect(rows.every((r) => !("autoMontage" in (r.doc as object)))).toBe(true);
    expect(rows.every((r) => (r.doc as { duration: number }).duration === 20)).toBe(true);
    expect(await claim.claimAutoMontage(id, at)).toBe(false);
  });
  it("another request (`at`) is not taken by an old one", async () => {
    const id = await project(1);
    expect(await claim.claimAutoMontage(id, "2026-12-01T10:00:00.000Z")).toBe(false);
    expect(await claim.claimAutoMontage(id, at)).toBe(true);
  });
});
