/** Owner 13.12 «Библиотека»: slide count of the current version, video posters, «⋯» actions (soft delete + undo, archive, rights). */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetAiDb } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let envm: typeof import("@/lib/env");
const D = () => dbm.db();
const S = () => dbm.schema;
type Sess = import("@/lib/auth").Session;
const sess = (userId: string, role: Sess["role"], businesses: Sess["businesses"], job = "owner"): Sess =>
  ({ userId, role, name: "T", job: job as never, businesses, flags: { finance: false, health: false, export: false, approve: role === "owner" }, approveLimitCents: null, features: {} }) as Sess;
let owner: Sess, polarOnly: Sess, viewer: Sess;
const uuid = () => crypto.randomUUID();

beforeAll(async () => { dbm = await import("@/lib/db"); envm = await import("@/lib/env"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; envm.resetEnvCache();
  await resetAiDb();
  const mk = async (email: string, role: "owner" | "manager" | "viewer", job: string) => (await D().insert(S().users).values({ email, name: email, passwordHash: "x", role, job: job as never }).returning())[0];
  owner = sess((await mk("o@t.l", "owner", "owner")).id, "owner", ["polar", "homestory"]);
  polarOnly = sess((await mk("m@t.l", "manager", "manager")).id, "manager", ["polar"], "manager");
  viewer = sess((await mk("v@t.l", "viewer", "owner")).id, "viewer", ["polar", "homestory"], "viewer");
});

const mkPost = async (o: { status?: string; business?: "polar" | "homestory"; format?: "carousel" | "reel" | "post"; out?: string[]; src?: string[]; slides?: number; brief?: string } = {}) =>
  (await D().insert(S().posts).values({
    format: o.format ?? "carousel", business: o.business ?? "polar", status: (o.status ?? "draft") as never, brief: o.brief ?? "Blackout guļamistabai: 3 lietas",
    outputAssetIds: o.out ?? [], sourceAssetIds: o.src ?? [], ...(o.slides ? { composition: { slides: Array.from({ length: o.slides }, (_, i) => ({ role: i ? "body" : "hook" })) } } : {}),
  }).returning())[0];

describe("slide count = the current version", () => {
  it("pure: composition slides win; never sources + outputs summed", async () => {
    const { slideCountOf } = await import("@/lib/content/d/library-status");
    const ids = (n: number) => Array.from({ length: n }, () => uuid());
    expect(slideCountOf({ format: "carousel", composition: { slides: [1, 2, 3, 4, 5] }, outputAssetIds: ids(5), sourceAssetIds: ids(6) })).toBe(5);
    expect(slideCountOf({ format: "carousel", composition: null, outputAssetIds: ids(5), sourceAssetIds: ids(3) })).toBe(5);
    expect(slideCountOf({ format: "carousel", composition: null, outputAssetIds: [], sourceAssetIds: ids(3) })).toBe(3);
    expect(slideCountOf({ format: "post", outputAssetIds: ids(1), sourceAssetIds: ids(4) })).toBe(1);
  });
  it("libraryList: a 5-slide carousel with 6 sources and 5 outputs says 5 (owner: «11 слайдов»)", async () => {
    const lib = await import("@/lib/content/d/library");
    const p = await mkPost({ status: "ready", slides: 5, out: Array.from({ length: 5 }, uuid), src: Array.from({ length: 6 }, uuid) });
    const r = await lib.libraryList(owner, {});
    expect(r.items.find((i) => i.post.id === p.id)?.assetCount).toBe(5);
  });
});

describe("«⋯ → Удалить»: soft delete, undo, published only archived, rights", () => {
  it("delete hides the draft from the list and the counts; restore brings it back with its tags and favourite", async () => {
    const lib = await import("@/lib/content/d/library");
    const a = await mkPost(), b = await mkPost({ status: "published" });
    const tag = (await lib.createTag(owner, "polar", "Зима")).tag;
    await lib.organize(owner, [a.id], { op: "addTag", tagId: tag.id });
    await lib.organize(owner, [a.id], { op: "favorite" });
    const del = await lib.organize(owner, [a.id], { op: "delete" });
    expect(del).toMatchObject({ changed: 1, changedIds: [a.id] });
    const after = await lib.libraryList(owner, {});
    expect(after.items.map((i) => i.post.id)).toEqual([b.id]);
    expect(after.counts.draft ?? 0).toBe(0);
    // the row stays (soft): materials and history are untouched
    expect((await D().select().from(S().posts).where(eq(S().posts.id, a.id)))[0].deletedAt).not.toBeNull();
    const back = await lib.organize(owner, [a.id], { op: "restore" });
    expect(back.changed).toBe(1);
    const again = await lib.libraryList(owner, {});
    const item = again.items.find((i) => i.post.id === a.id)!;
    expect(item).toBeTruthy(); expect(item.favorite).toBe(true); expect(item.tagIds).toEqual([tag.id]);
  });
  it("a published post cannot be deleted (409) — only archived; archive hides it, «Архив» shows it, unarchive returns it", async () => {
    const lib = await import("@/lib/content/d/library");
    const p = await mkPost({ status: "published" });
    await expect(lib.organize(owner, [p.id], { op: "delete" })).rejects.toMatchObject({ httpStatus: 409 });
    expect((await lib.libraryList(owner, {})).items[0].deletable).toBe(false);
    await lib.organize(owner, [p.id], { op: "archive" });
    expect((await lib.libraryList(owner, {})).total).toBe(0);
    const arch = await lib.libraryList(owner, { archived: true });
    expect(arch.items.map((i) => i.post.id)).toEqual([p.id]); expect(arch.items[0].archived).toBe(true);
    await lib.organize(owner, [p.id], { op: "unarchive" });
    expect((await lib.libraryList(owner, {})).total).toBe(1);
    const { cardActions } = await import("@/lib/content/d/library-status");
    expect(cardActions({ canWrite: true, deletable: false, archived: false, canEdit: true, canDuplicate: true, canDownload: true })).toEqual(["open", "edit", "duplicate", "download", "archive"]);
  });
  it("rights: a viewer cannot delete/archive/restore (403); another business's post is not found (404); no write → only «Открыть»", async () => {
    const lib = await import("@/lib/content/d/library");
    const p = await mkPost(), hs = await mkPost({ business: "homestory" });
    await expect(lib.organize(viewer, [p.id], { op: "delete" })).rejects.toMatchObject({ httpStatus: 403 });
    await expect(lib.organize(viewer, [p.id], { op: "archive" })).rejects.toMatchObject({ httpStatus: 403 });
    await expect(lib.organize(polarOnly, [hs.id], { op: "delete" })).rejects.toMatchObject({ httpStatus: 404 });
    await lib.organize(owner, [p.id], { op: "delete" });
    await expect(lib.organize(viewer, [p.id], { op: "restore" })).rejects.toMatchObject({ httpStatus: 403 });
    const { cardActions } = await import("@/lib/content/d/library-status");
    expect(cardActions({ canWrite: false, deletable: true, archived: false, canEdit: true, canDuplicate: true, canDownload: false })).toEqual(["open"]);
  });
});

describe("video cards: poster, duration, project delete / undo / duplicate", () => {
  const doc = async (sourceAssetId?: string) => {
    const engine = await import("@/lib/video-editor/engine"), styles = await import("@/lib/montage/styles");
    return { ...engine.toDoc(engine.emptyProject(styles.euroledStyle(), 42)), ...(sourceAssetId ? { sourceAssetId } : {}) } as Record<string, unknown>;
  };
  it("a Reels post card carries its project, duration and a poster url; the poster falls back to the source's pool thumbnail", async () => {
    const lib = await import("@/lib/content/d/library");
    const { libraryPoster } = await import("@/lib/content/d/library-poster");
    const post = await mkPost({ format: "reel", status: "draft" });
    const src = uuid();
    const [proj] = await D().insert(S().videoProjects).values({ business: "polar", title: "Сауна", postId: post.id, durationSec: 42, currentVersion: 1 }).returning();
    await D().insert(S().videoVersions).values({ projectId: proj.id, version: 1, doc: await doc(src) });
    const it = (await lib.libraryList(owner, { formats: ["reel"] })).items[0];
    expect(it.video).toMatchObject({ projectId: proj.id, durationSec: 42 });
    expect(await libraryPoster(owner, { kind: "post", id: post.id })).toEqual({ redirect: `/api/pool/${src}/thumb` });
    expect(await libraryPoster(owner, { kind: "project", id: proj.id })).toEqual({ redirect: `/api/pool/${src}/thumb` });
    // another business: nothing (no leak)
    const hsPost = await mkPost({ format: "reel", business: "homestory" });
    expect(await libraryPoster(polarOnly, { kind: "post", id: hsPost.id })).toBeNull();
  });
  it("a montage draft: delete hides it (list + editor), undo restores, duplicate copies the current version; the footage is untouched", async () => {
    const svc = await import("@/lib/video-editor/service");
    const [p] = await D().insert(S().videoProjects).values({ business: "polar", title: "Ролик", durationSec: 42, currentVersion: 1 }).returning();
    await D().insert(S().videoVersions).values({ projectId: p.id, version: 1, doc: await doc() });
    await expect(svc.deleteProject(viewer, p.id, true)).rejects.toMatchObject({ status: 403 });
    await svc.deleteProject(owner, p.id, true);
    expect((await svc.listProjects(owner)).map((x) => x.id)).not.toContain(p.id);
    await expect(svc.getProject(owner, p.id)).rejects.toMatchObject({ status: 404 });
    await svc.deleteProject(owner, p.id, false);
    expect((await svc.listProjects(owner)).map((x) => x.id)).toContain(p.id);
    const copy = await svc.duplicateProject(owner, p.id);
    const [c] = await D().select().from(S().videoProjects).where(eq(S().videoProjects.id, copy.id));
    expect(c).toMatchObject({ business: "polar", postId: null, currentVersion: 1 });
    expect(c.title).toContain("Ролик");
  });
  it("a project of a published post is not deleted", async () => {
    const svc = await import("@/lib/video-editor/service");
    const post = await mkPost({ format: "reel", status: "published" });
    const [p] = await D().insert(S().videoProjects).values({ business: "polar", title: "Вышел", postId: post.id, durationSec: 10, currentVersion: 1 }).returning();
    await expect(svc.deleteProject(owner, p.id, true)).rejects.toMatchObject({ status: 409 });
  });
});

describe("owner 13.12: a deleted post is gone from Content; its plan idea goes back to «В плане» and «Отменить» relinks it", () => {
  it("calendar, queue, Today overview and the review counts no longer show it; undo brings it back", async () => {
    const lib = await import("@/lib/content/d/library");
    const { readCalendar } = await import("@/lib/content/d/calendar-read");
    const { loadQueue } = await import("@/lib/content/publish/queue-view");
    const { contentOverview } = await import("@/lib/content/home-overview");
    const at = new Date(Date.now() + 2 * 86_400_000);
    const [p] = await D().insert(S().posts).values({ format: "carousel", business: "polar", status: "failed", brief: "Ziemas sauna", scheduledAt: at }).returning();
    const range = { from: new Date(Date.now() - 86_400_000), to: new Date(Date.now() + 7 * 86_400_000) };
    const seen = async () => ({
      cal: JSON.stringify(await readCalendar(owner, ["polar"], range)).includes(p.id),
      queue: JSON.stringify(await loadQueue(["polar"])).includes(p.id),
      today: JSON.stringify(await contentOverview(owner, "all")).includes(p.id),
    });
    expect(await seen()).toEqual({ cal: true, queue: true, today: true });
    await lib.organize(owner, [p.id], { op: "delete" });
    expect(await seen()).toEqual({ cal: false, queue: false, today: false });
    await lib.organize(owner, [p.id], { op: "restore" });
    expect(await seen()).toEqual({ cal: true, queue: true, today: true });
  });
  it("delete: the idea is «В плане» again (no post, «Реализовать» available); undo relinks it with its old status", async () => {
    const lib = await import("@/lib/content/d/library");
    const p = await mkPost();
    const [idea] = await D().insert(S().contentIdeas).values({ title: "Blackout", format: "carousel", pillar: "education", business: "polar", status: "in_work" as never, postId: p.id }).returning();
    await lib.organize(owner, [p.id], { op: "delete" });
    let [i] = await D().select().from(S().contentIdeas).where(eq(S().contentIdeas.id, idea.id));
    expect(i).toMatchObject({ postId: null, status: "planned", used: false });
    await lib.organize(owner, [p.id], { op: "restore" });
    [i] = await D().select().from(S().contentIdeas).where(eq(S().contentIdeas.id, idea.id));
    expect(i).toMatchObject({ postId: p.id, status: "in_work" });
  });
  it("undo does not steal an idea that was realised again in the meantime", async () => {
    const lib = await import("@/lib/content/d/library");
    const p = await mkPost(), q = await mkPost();
    const [idea] = await D().insert(S().contentIdeas).values({ title: "X", format: "carousel", pillar: "education", business: "polar", status: "in_work" as never, postId: p.id }).returning();
    await lib.organize(owner, [p.id], { op: "delete" });
    await D().update(S().contentIdeas).set({ postId: q.id, status: "in_work" as never }).where(eq(S().contentIdeas.id, idea.id));
    await lib.organize(owner, [p.id], { op: "restore" });
    const [i] = await D().select().from(S().contentIdeas).where(eq(S().contentIdeas.id, idea.id));
    expect(i.postId).toBe(q.id);
  });
});
