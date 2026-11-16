/**
 * Wave 5 integration (B + D + E + F together): one post fingerprint, carousel stop-checks block every approval path, tasks are
 * created once per refKey, story frames reach package E, migration 0011, nothing in a package setup pushes a schema.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { eq, sql } from "drizzle-orm";
import sharp from "sharp";
import { useTestEnv } from "./setup-db";
import { enqueued, freshDb, mkUsers, mkPost, FixtureAdapter, type Users } from "./e5-setup";

useTestEnv();
vi.mock("@/lib/queue", async () => {
  const s = await import("./e5-setup");
  return {
    Q: { publishPost: "publish-post", sendCampaign: "send-campaign", renderPost: "render-post", generatePost: "generate-post", notify: "notify", ingestAsset: "ingest-asset" },
    enqueue: vi.fn(async (name: string, data: Record<string, unknown>, opts?: unknown) => { s.enqueued.push({ name, data, opts }); return "job"; }),
    boss: vi.fn(), stopBoss: vi.fn(),
  };
});

let dbm: typeof import("@/lib/db");
let posts: typeof import("@/lib/posts");
let ad: typeof import("@/lib/content/publish/adapters");
let U: Users;
const D = () => dbm.db();
const S = () => dbm.schema;

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await freshDb();
  posts = await import("@/lib/posts");
  ad = await import("@/lib/content/publish/adapters");
});
afterAll(async () => { for (const n of ["instagram", "facebook", "threads"] as const) ad.setAdapterOverride(n, null); await freshDb(); await dbm.closeDb(); });
beforeEach(async () => {
  await D().execute(sql`truncate posts, post_events, assets, publication_deliveries, social_connections, approvals, users, notifications, audit_log, domain_events, ig_account, settings, tasks restart identity cascade`);
  enqueued.length = 0;
  U = await mkUsers();
  for (const n of ["instagram", "facebook", "threads"] as const) ad.setAdapterOverride(n, new FixtureAdapter(n));
});

const versioned = (quality: unknown) => ({ currentVersion: 2, composition: { slides: [{ role: "hook" }] }, quality: quality as never, format: "carousel" as const });

describe("one fingerprint of a post", () => {
  it("the card, the stale check and the delivery use the same value; a versioned post is not «Устарел» right away", async () => {
    const reg = await import("@/lib/approvals/registry");
    const { describePost } = await import("@/lib/approvals/describe");
    const p = await mkPost(versioned({ pass: true, blocks: [], warns: [], version: 2, at: new Date().toISOString() }));
    const d = await describePost(p.id);
    expect(d!.entityVersion).toBe(reg.postFingerprint(p));
    expect(await reg.kindSpec("post.publish").version!(p.id)).toBe(d!.entityVersion);
    // a new version changes it; an old post without versions keeps the wave 2 value
    const [p2] = await D().update(S().posts).set({ currentVersion: 3 }).where(eq(S().posts.id, p.id)).returning();
    expect(reg.postFingerprint(p2)).not.toBe(d!.entityVersion);
    const old = await mkPost();
    expect(reg.postFingerprint(old)).toBe(reg.hash([old.caption, old.hashtags, old.outputAssetIds, old.coverAssetId, old.format, old.language]));
  });
});

describe("carousel stop-checks", () => {
  it("approvePost refuses a carousel whose quality gate has blocks, on any path", async () => {
    const bad = await mkPost(versioned({ pass: false, blocks: [{ code: "TEXT_OVERFLOW", severity: "block", slide: 3, label: "Текст не помещается", detail: "" }], warns: [], version: 2, at: "" }), 3);
    await expect(posts.approvePost(bad.id, "now")).rejects.toThrow(/стоп-проверки.*Текст не помещается \(слайд 3\)/);
    await expect(posts.approvePost(bad.id, "slot", "telegram:7")).rejects.toThrow(/стоп-проверки/);
    expect((await D().select().from(S().publicationDeliveries)).length).toBe(0);
    const good = await mkPost(versioned({ pass: true, blocks: [], warns: [{ code: "X", severity: "warn", label: "Мелочь", detail: "" }], version: 2, at: "" }), 3);
    await expect(posts.approvePost(good.id, "now")).resolves.toBeTruthy();
    const plain = await mkPost();
    await expect(posts.approvePost(plain.id, "now")).resolves.toBeTruthy();
  });
});

describe("tasks once per refKey", () => {
  it("createTaskOnce: the second call (also in parallel, also after the task is done) creates nothing", async () => {
    const { createTaskOnce } = await import("@/lib/crm/tasks");
    const { withTx } = await import("@/lib/mutate");
    const mk = () => withTx((tx) => createTaskOnce(tx, { title: "Собрать неделю", refKey: "content:week_plan:polar:2026-11-16", assigneeId: U.owner }));
    const r = await Promise.all([mk(), mk(), mk()]);
    expect(r.filter(Boolean)).toHaveLength(1);
    await D().update(S().tasks).set({ status: "done" });
    expect(await mk()).toBeNull();
    expect(await D().select().from(S().tasks)).toHaveLength(1);
  });
});

describe("stories from a carousel", () => {
  it("B's 9:16 frames are what E sends and packs for a story; stale frames are ignored", async () => {
    const del = await import("@/lib/content/publish/deliveries");
    const { toStoryJpeg } = await import("@/lib/content/carousel/render");
    const slide = await sharp({ create: { width: 1080, height: 1350, channels: 3, background: "#336" } }).png().toBuffer();
    const meta = await sharp(await toStoryJpeg(slide)).metadata();
    expect([meta.width, meta.height]).toEqual([1080, 1920]);
    const p = await mkPost({ format: "carousel" }, 3);
    const frames = ["a", "b", "c"].map(() => crypto.randomUUID());
    const withStory = { ...p, storyAssetIds: frames };
    expect(del.mediaIdsFor(withStory, "story")).toEqual(frames);
    expect(del.mediaIdsFor(withStory, "feed")).toEqual(p.outputAssetIds);
    expect(del.mediaIdsFor({ ...withStory, storyAssetIds: frames.slice(1) }, "story")).toEqual(p.outputAssetIds);
    expect(del.mediaIdsFor({ ...p, format: "story", storyAssetIds: frames }, "story")).toEqual(p.outputAssetIds);
  });
});

describe("migration 0011 and test setup", () => {
  it("meta is filled from the old pseudo scope; scopes keep their values", async () => {
    const sqlText = readFileSync("drizzle/0011_content_wave5.sql", "utf8");
    const update = sqlText.split("--> statement-breakpoint").pop()!.trim();
    await D().execute(sql`insert into social_connections (business, channel, external_id, scopes) values ('polar', 'threads', 'old-1', '["threads_basic", "@uid:META-77"]'::jsonb), ('polar', 'threads', 'old-2', '["threads_basic"]'::jsonb)`);
    await D().execute(sql.raw(update));
    const rows = await D().select().from(S().socialConnections).orderBy(S().socialConnections.externalId);
    expect(rows[0].meta).toEqual({ metaUid: "META-77" });
    expect(rows[0].scopes).toEqual(["threads_basic", "@uid:META-77"]);
    expect(rows[1].meta).toEqual({});
    const conns = await import("@/lib/content/publish/connections");
    expect(conns.metaUidOf(rows[0])).toBe("META-77");
    expect(conns.visibleScopes(rows[0].scopes)).toEqual(["threads_basic"]);
  });

  it("no test setup pushes a schema: tables come from the migrations; the truncate list holds every table of wave 5", async () => {
    for (const f of readdirSync("tests").filter((x) => /setup/.test(x))) expect(readFileSync(`tests/${f}`, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ""), f).not.toMatch(/drizzle-kit|pushSchema|execSync|spawn/);
    const { CONTENT_FOUNDATION_TABLES } = await import("@/lib/db/schema");
    const setup = readFileSync("tests/setup-db.ts", "utf8");
    for (const t of CONTENT_FOUNDATION_TABLES) expect(setup, t).toMatch(new RegExp(`\\b${t}\\b`));
    const { TEST_DB } = await import("./setup-db");
    expect(new URL(TEST_DB).pathname).toMatch(/test/);
  });
});
