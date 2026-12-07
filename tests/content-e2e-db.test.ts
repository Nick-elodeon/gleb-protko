import { describe, it, expect, beforeAll } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
useTestEnv();
beforeAll(async () => { await resetDb(); });

async function mat(o: { kind?: "photo" | "video"; people?: "none" | "present" | "unknown"; description?: string; business?: "polar" | "homestory"; tagsAi?: string[] }) {
  const { db, schema } = await import("@/lib/db");
  const kind = o.kind ?? "photo";
  const [a] = await db().insert(schema.assets).values({ kind: kind === "photo" ? "image" : "video", mime: kind === "photo" ? "image/jpeg" : "video/mp4", storageKey: "k" + Math.random(), bytes: 1, sha256: String(Math.random()), source: "telegram", visibility: "private", dataClass: "C1" } as never).returning();
  const [m] = await db().insert(schema.materialItems).values({ kind, business: o.business ?? "polar", assetId: a!.id, state: "ready", ingestState: "done", peopleState: o.people ?? "unknown", peopleSource: o.people === "none" ? "detector" : null, description: o.description ?? null, tagsAi: o.tagsAi ?? [] } as never).returning();
  return { a: a!.id, m: m!.id };
}

describe("auto-picked photos are «без людей», whoever chose them", () => {
  it("the idea's own materials (chosen by the engine) drop a photo with people or unknown people; video stays", async () => {
    const { ideaAssets } = await import("@/lib/content/d/ideas");
    const man = await mat({ people: "present", description: "мужчина в купели" });
    const unknown = await mat({ people: "unknown", description: "купель" });
    const clean = await mat({ people: "none", description: "купель со льдом" });
    const clip = await mat({ kind: "video", people: "present", description: "ролик" });
    const idea = { details: { materials: { pool_ids: [man.m, unknown.m, clean.m, clip.m] } }, format: "carousel", business: "polar", title: "Ледяная купель", hook: "" } as never;
    expect(await ideaAssets(idea)).toEqual([clean.a]);
    expect(await ideaAssets({ ...(idea as object), format: "reel" } as never)).toEqual([clip.a, clean.a]);
  });
  it("the pool fallback takes a photo only when it fits the topic (a Latvian idea, Russian descriptions)", async () => {
    const { db, schema } = await import("@/lib/db");
    await db().delete(schema.materialItems);
    const { ideaAssets } = await import("@/lib/content/d/ideas");
    const awning = await mat({ people: "none", business: "homestory", description: "маркиза над террасой" });
    const curtain = await mat({ people: "none", business: "homestory", description: "чистка штор, тюль на окне" });
    const got = await ideaAssets({ details: {}, format: "carousel", business: "homestory", title: "Aizkaru tīrīšana mājās", hook: "Kā mazgāt tīklus" } as never);
    expect(got).toEqual([curtain.a]);
    expect(got).not.toContain(awning.a);
    // nothing fits: no photo at all (the carousel draws or stays typographic), never «the newest»
    expect(await ideaAssets({ details: {}, format: "carousel", business: "homestory", title: "Ziemas akcija", hook: "" } as never)).toEqual([]);
  });
});

describe("Reels that needs montage", () => {
  it("the plan card says «needs_montage»; approval is refused with the reason", async () => {
    const { db, schema } = await import("@/lib/db");
    const { ideaViewsWithPosts } = await import("@/lib/content/d/ideas");
    const { approvePost } = await import("@/lib/posts");
    const [out] = await db().insert(schema.assets).values({ kind: "video", mime: "video/mp4", storageKey: "o" + Math.random(), bytes: 1, source: "render" } as never).returning();
    const [post] = await db().insert(schema.posts).values({ business: "polar", format: "reel", language: "lv", brief: "x", status: "draft", origin: "plan", outputAssetIds: [out!.id],
      videoOptions: { removeSilence: true, maxDurationSec: 90, captions: false, endCard: false, needsMontage: true } } as never).returning();
    const [idea] = await db().insert(schema.contentIdeas).values({ title: "Reel", format: "reel", pillar: "experience", business: "polar", status: "in_work", postId: post!.id, source: "plan" } as never).returning();
    const views = await ideaViewsWithPosts([idea!] as never);
    expect(views[0]!.postStatus).toBe("needs_montage");
    await expect(approvePost(post!.id, "now")).rejects.toThrow(/Нужен монтаж/);
    // after the montage export is attached the flag is gone and the card shows the real status
    await db().update(schema.posts).set({ status: "ready", videoOptions: { removeSilence: false, maxDurationSec: 900, captions: false, endCard: false } } as never).where(eq(schema.posts.id, post!.id));
    expect((await ideaViewsWithPosts([idea!] as never))[0]!.postStatus).toBe("ready");
  });
});

describe("runRender: the state of a machine-made Reels", () => {
  it("raw footage → draft + needsMontage + no card in «Решения»; the montage export → ready + card; an uploaded video → ready", async () => {
    const { vi } = await import("vitest");
    vi.resetModules();
    const approvals = vi.fn(async () => null);
    vi.doMock("@/lib/video", () => ({ processReel: async () => ({ mp4: Buffer.from("mp4"), cover: Buffer.from("jpg"), duration: 12 }), frameFromBuffer: async () => Buffer.from("jpg") }));
    vi.doMock("@/lib/render", () => ({ renderFrame: async () => ({ jpeg: Buffer.from("jpg"), width: 1080, height: 1920 }) }));
    vi.doMock("@/lib/content/reel-covers", () => ({ makeCoverOptions: async () => [] }));
    vi.doMock("@/lib/approvals/posts", () => ({ ensurePostApproval: approvals, closePostApproval: async () => undefined }));
    vi.doMock("@/lib/video-editor/service", () => ({ ensureProjectForPost: async () => ({ projectId: "p", url: "/x", created: false }) }));
    const { db, schema } = await import("@/lib/db");
    const st = await import("@/lib/storage");
    const posts = await import("@/lib/posts");
    const key = "pool/2026/12/raw.mp4";
    await st.putObject(key, Buffer.from("raw video"), "video/mp4");
    const [src] = await db().insert(schema.assets).values({ kind: "video", mime: "video/mp4", storageKey: key, bytes: 9, source: "telegram" } as never).returning();
    const base = { business: "polar", format: "reel", language: "lv", brief: "x", status: "generating", sourceAssetIds: [src!.id], frames: [{ template: "reel_cover", assetId: null, fields: { title: "ZIEMA" } }],
      videoOptions: { removeSilence: true, maxDurationSec: 90, captions: false, endCard: false } };
    const [plan] = await db().insert(schema.posts).values({ ...base, origin: "plan", ideaId: undefined } as never).returning();
    const [idea] = await db().insert(schema.contentIdeas).values({ title: "R", format: "reel", pillar: "experience", business: "polar", status: "in_work", source: "plan" } as never).returning();
    await db().update(schema.posts).set({ ideaId: idea!.id }).where(eq(schema.posts.id, plan!.id));
    await posts.runRender(plan!.id, { sendPreview: false });
    const after = (await db().select().from(schema.posts).where(eq(schema.posts.id, plan!.id)))[0]!;
    expect(after.status).toBe("draft");
    expect(after.videoOptions?.needsMontage).toBe(true);
    expect(after.outputAssetIds.length).toBe(1);
    expect(approvals).not.toHaveBeenCalled();
    // the montage export is attached (project export = the post's source): ready, no flag, one card
    const [exp] = await db().insert(schema.assets).values({ kind: "video", mime: "video/mp4", storageKey: key, bytes: 9, source: "upload" } as never).returning();
    await db().insert(schema.videoProjects).values({ business: "polar", title: "montage", sourceName: "x.mp4", sourceBytes: 1, durationSec: 10, speechLanguage: "lv", currentVersion: 1, exportAssetId: exp!.id, postId: plan!.id } as never);
    await db().update(schema.posts).set({ sourceAssetIds: [exp!.id], status: "draft" }).where(eq(schema.posts.id, plan!.id));
    await posts.runRender(plan!.id, { sendPreview: false });
    const done = (await db().select().from(schema.posts).where(eq(schema.posts.id, plan!.id)))[0]!;
    expect(done.status).toBe("ready");
    expect(done.videoOptions?.needsMontage).toBeUndefined();
    expect(approvals).toHaveBeenCalledTimes(1);
    // a Reels a person uploaded as a finished video (no plan idea): ready as before
    const [own] = await db().insert(schema.posts).values({ ...base, origin: "manual" } as never).returning();
    await posts.runRender(own!.id, { sendPreview: false });
    expect((await db().select().from(schema.posts).where(eq(schema.posts.id, own!.id)))[0]!.status).toBe("ready");
  });
});

describe("a finished carousel with a stop-check is not «waiting for approval»", () => {
  it("the plan card says needs_fix", async () => {
    const { db, schema } = await import("@/lib/db");
    const { ideaViewsWithPosts } = await import("@/lib/content/d/ideas");
    const [post] = await db().insert(schema.posts).values({ business: "polar", format: "carousel", language: "lv", brief: "x", status: "ready", currentVersion: 1, origin: "plan", quality: { pass: false, blocks: [{ label: "Русские слова", code: "LANG_LEAK", severity: "block", detail: "" }], warns: [], version: 1, at: "" } } as never).returning();
    const [idea] = await db().insert(schema.contentIdeas).values({ title: "C", format: "carousel", pillar: "experience", business: "polar", status: "in_work", postId: post!.id, source: "plan" } as never).returning();
    expect((await ideaViewsWithPosts([idea!] as never))[0]!.postStatus).toBe("needs_fix");
    await db().update(schema.posts).set({ quality: { pass: true, blocks: [], warns: [], version: 1, at: "" } } as never).where(eq(schema.posts.id, post!.id));
    expect((await ideaViewsWithPosts([idea!] as never))[0]!.postStatus).toBe("ready");
  });
});

describe("migration 0039: the Reels rendered before the rule are marked once", () => {
  it("a raw plan Reels becomes a draft that needs montage and loses its pending card; a montaged one and an uploaded one stay", async () => {
    const { readFileSync } = await import("node:fs");
    const { sql } = await import("drizzle-orm");
    const { db, schema } = await import("@/lib/db");
    const mk = async (o: Record<string, unknown>) => (await db().insert(schema.posts).values({ business: "polar", format: "reel", language: "lv", brief: "x", status: "ready", outputAssetIds: ["out"], sourceAssetIds: ["src"], ...o } as never).returning())[0]!;
    const [idea] = await db().insert(schema.contentIdeas).values({ title: "R2", format: "reel", pillar: "experience", business: "polar", status: "in_work", source: "plan" } as never).returning();
    const rawPlan = await mk({ ideaId: idea!.id, origin: "plan", status: "pending_approval" });
    const montaged = await mk({ ideaId: idea!.id, origin: "plan", sourceAssetIds: ["11111111-1111-1111-1111-111111111111"] });
    await db().insert(schema.videoProjects).values({ business: "polar", title: "m", sourceName: "x", sourceBytes: 1, durationSec: 1, speechLanguage: "lv", currentVersion: 1, postId: montaged.id, exportAssetId: "11111111-1111-1111-1111-111111111111" } as never);
    const uploaded = await mk({ origin: "manual" });
    const locked = await mk({ ideaId: idea!.id, origin: "plan", status: "scheduled" });
    const [card] = await db().insert(schema.approvals).values({ kind: "post.publish", entityType: "post", entityId: rawPlan.id, title: "Reels", status: "pending", payload: {} } as never).returning();
    await db().execute(sql.raw(readFileSync("drizzle/0039_raw_plan_reels_need_montage.sql", "utf8")));
    const get = async (id: string) => (await db().select().from(schema.posts).where(eq(schema.posts.id, id)))[0]!;
    expect((await get(rawPlan.id)).status).toBe("draft");
    expect((await get(rawPlan.id)).videoOptions?.needsMontage).toBe(true);
    expect((await get(montaged.id)).status).toBe("ready");
    expect((await get(uploaded.id)).status).toBe("ready");
    expect((await get(locked.id)).status).toBe("scheduled");
    expect((await db().select().from(schema.approvals).where(eq(schema.approvals.id, card!.id)))[0]!.status).toBe("cancelled");
  });
});

describe("F1/F3 in the database", () => {
  it("a one-word match counts for any row of the pool, the manual title counts, and an all-filtered engine choice falls back to the pool", async () => {
    const { db, schema } = await import("@/lib/db");
    await db().delete(schema.materialItems);
    const { ideaAssets } = await import("@/lib/content/d/ideas");
    for (let i = 0; i < 4; i++) await mat({ people: "none", business: "homestory", description: "случайный кадр" });
    const titled = (await mat({ people: "none", business: "homestory" }));
    await db().update(schema.materialItems).set({ title: "Чистка штор" }).where(eq(schema.materialItems.id, titled.m));
    const man = await mat({ people: "present", business: "homestory", description: "штора" });
    const idea = { details: { materials: { pool_ids: [man.m] } }, format: "post", business: "homestory", title: "Aizkaru tīrīšana", hook: "" } as never;
    expect(await ideaAssets(idea)).toEqual([titled.a]);
  });
  it("a needsMontage Reels stays a draft with no card after a caption-only save path, a Telegram preview and ensurePostApproval", async () => {
    const { db, schema } = await import("@/lib/db");
    const { ensurePostApproval } = await import("@/lib/approvals/posts");
    const { sendPreview } = await import("@/lib/posts");
    const [post] = await db().insert(schema.posts).values({ business: "polar", format: "reel", language: "lv", brief: "x", status: "draft", origin: "plan", outputAssetIds: ["o"],
      videoOptions: { removeSilence: true, maxDurationSec: 90, captions: false, endCard: false, needsMontage: true } } as never).returning();
    expect(await ensurePostApproval(post!.id)).toBeNull();
    await expect(sendPreview(post!.id, "1")).rejects.toThrow(/Нужен монтаж/);
    expect((await db().select().from(schema.approvals).where(eq(schema.approvals.entityId, post!.id))).length).toBe(0);
    expect((await db().select().from(schema.posts).where(eq(schema.posts.id, post!.id)))[0]!.status).toBe("draft");
  });
});
