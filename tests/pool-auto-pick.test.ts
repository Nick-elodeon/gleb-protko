import { it, expect, beforeAll } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";
useTestEnv();
beforeAll(async () => { await resetDb(); });
it("plan footage is the original shoot: never a montage draft or an exported montage", async () => {
  const { db, schema } = await import("@/lib/db");
  const { ideaAssets } = await import("@/lib/content/d/ideas");
  const mk = async (source: string, title: string) => {
    const [a] = await db().insert(schema.assets).values({ kind: "video", mime: "video/mp4", storageKey: "k" + Math.random(), sizeBytes: 1, sha256: String(Math.random()), source, business: "polar", visibility: "private", dataClass: "C1" } as never).returning();
    const [m] = await db().insert(schema.materialItems).values({ kind: "video", business: "polar", assetId: a!.id, state: "ready", title, ingestState: "done" } as never).returning();
    return { a: a!.id, m: m!.id };
  };
  const sys = await mk("system", "Сборка: x"); const raw = await mk("telegram", "raw"); const exp = await mk("web", "export");
  const old = await mk("web", "old export");
  await db().update(schema.assets).set({ originalName: "Ledus vanna Polar: pirmais raunds (LV).mp4" } as never).where((await import("drizzle-orm")).eq(schema.assets.id, old.a));
  await db().insert(schema.videoProjects).values({ business: "polar", title: "Ledus vanna Polar: pirmais raunds", sourceName: "x.mp4", sourceBytes: 1, durationSec: 10, speechLanguage: "lv", currentVersion: 1 } as never);
  await db().insert(schema.videoProjects).values({ business: "polar", title: "p", sourceName: "x.mp4", sourceBytes: 1, durationSec: 10, speechLanguage: "lv", currentVersion: 1, exportAssetId: exp.a } as never);
  const picked = await ideaAssets({ details: {}, format: "reel", business: "polar", title: "x", hook: "" } as never);
  expect(picked).not.toContain(sys.a); expect(picked).not.toContain(exp.a); expect(picked).not.toContain(old.a); expect(picked).toContain(raw.a);
});
