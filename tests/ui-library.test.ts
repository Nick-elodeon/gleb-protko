/** WP8 «Библиотека»: статус по доставке, сортировка, «создаётся N%», видимость постов по бизнесу, returnTo. БД: свой набор постов. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { useTestEnv } from "./setup-db";
import { resetAiDb } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let envm: typeof import("@/lib/env");
const D = () => dbm.db();
const S = () => dbm.schema;
type Sess = import("@/lib/auth").Session;
const sess = (userId: string, role: Sess["role"], businesses: Sess["businesses"]): Sess =>
  ({ userId, role, name: "T", job: "owner" as never, businesses, flags: { finance: false, health: false, export: false, approve: true }, approveLimitCents: null, features: {} }) as Sess;
let owner: Sess, polarOnly: Sess;

beforeAll(async () => { dbm = await import("@/lib/db"); envm = await import("@/lib/env"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; envm.resetEnvCache();
  await resetAiDb();
  const o = (await D().insert(S().users).values({ email: "o@t.l", name: "o", passwordHash: "x", role: "owner", job: "owner" as never }).returning())[0];
  const m = (await D().insert(S().users).values({ email: "m@t.l", name: "m", passwordHash: "x", role: "manager", job: "manager" as never }).returning())[0];
  owner = sess(o.id, "owner", ["polar", "homestory"]);
  polarOnly = sess(m.id, "manager", ["polar"]);
});

const mkPost = async (status: string, o: { business?: "polar" | "homestory"; brief?: string; format?: "carousel" | "post"; out?: string[]; at?: Date } = {}) =>
  (await D().insert(S().posts).values({ format: o.format ?? "carousel", business: o.business ?? "polar", status: status as never, brief: o.brief ?? `запрос ${status}`, outputAssetIds: o.out ?? [], ...(o.at ? { updatedAt: o.at, createdAt: o.at } : {}) }).returning())[0];
const dl = (postId: string, status: string, n: string) => ({ postId, business: "polar" as const, channel: "facebook", format: "feed", requestKey: `ui-lib-${n}-${postId}`, status: status as never });

describe("pure: what a card shows, the order, the build percent", () => {
  it("delivery tells the truth: partial, uncertain, failed publication, and «не создался» without slides", async () => {
    const p = await import("@/lib/content/d/library-status");
    const none = p.NO_DELIVERIES;
    expect(p.shownStatus("approved", true, { ...none, total: 2, published: 1, failed: 1 })).toBe("published_partial");
    expect(p.shownStatus("approved", true, { ...none, total: 2, published: 1, unknown: 1 })).toBe("uncertain");
    expect(p.shownStatus("failed", true, { ...none, total: 1, failed: 1 })).toBe("failed");
    expect(p.shownStatus("failed", false, none)).toBe("creation_failed");
    expect(p.shownStatus("failed", true, none)).toBe("failed");
    expect(p.shownStatus("scheduled", true, { ...none, total: 1, sending: 1 })).toBe("publishing");
    expect(p.shownStatus("approved", true, { ...none, total: 2, published: 2 })).toBe("published");
    expect(p.shownStatus("pending_approval", true, none)).toBe("pending_approval");
  });
  it("«Сначала требующие внимания»: review, failures, drafts, approved, scheduled, published last; ties keep the incoming order", async () => {
    const p = await import("@/lib/content/d/library-status");
    const rows = ["published", "draft", "failed", "pending_approval", "scheduled", "approved", "uncertain", "published_partial"].map((shown, i) => ({ shown, at: 100 - i, scheduleAt: 0 }));
    expect(p.sortRows(rows, "attention").map((r) => r.shown)).toEqual(["pending_approval", "failed", "uncertain", "draft", "approved", "scheduled", "published_partial", "published"]);
    expect(p.sortRows(rows, "new").map((r) => r.shown)[0]).toBe("published");
    expect(p.sortRows(rows, "old").map((r) => r.shown)[0]).toBe("published_partial");
  });
  it("«Сделать ещё одну такую» только у готовой карусели с запросом; процент сборки по достигнутым этапам", async () => {
    const p = await import("@/lib/content/d/library-status");
    const base = { format: "carousel", status: "approved", shown: "approved", brief: "лето", hasOutput: true };
    expect(p.canMakeAnother(base)).toBe(true);
    expect(p.canMakeAnother({ ...base, format: "reel" })).toBe(false);
    expect(p.canMakeAnother({ ...base, hasOutput: false })).toBe(false);
    expect(p.canMakeAnother({ ...base, brief: "  " })).toBe(false);
    expect(p.canMakeAnother({ ...base, status: "draft", shown: "draft" })).toBe(false);
    expect(p.buildPercent([])).toBe(0);
    expect(p.buildPercent(["brief", "compose"])).toBe(40);
    expect(p.buildPercent(["brief", "compose", "images", "checks", "done"])).toBe(95);
  });
  it("returnTo: только путь внутри панели", async () => {
    const r = await import("@/lib/ui/return-to");
    expect(r.safeReturnTo("/content/library?status=failed&q=a")).toBe("/content/library?status=failed&q=a");
    expect(r.safeReturnTo("/")).toBe("/");
    for (const bad of ["//evil.com", "https://evil.com", "/\\evil", "/content/x\n", "/content/a#h", "javascript:alert(1)", "/api/secret", "", null, undefined]) expect(r.safeReturnTo(bad as never)).toBeNull();
    expect(r.withReturnTo("/content/posts/1", "/content/library?q=a")).toBe("/content/posts/1?returnTo=%2Fcontent%2Flibrary%3Fq%3Da");
    expect(r.withReturnTo("/content/posts/1", "//evil")).toBe("/content/posts/1");
  });
});

describe("libraryList: статус по доставке, сортировка, страницы, прогресс", () => {
  it("shown status and counts come from deliveries; the status filter and «attention» order use them", async () => {
    const lib = await import("@/lib/content/d/library");
    const partial = await mkPost("approved", { out: [crypto.randomUUID()] }), unc = await mkPost("approved", { out: [crypto.randomUUID()] }), done = await mkPost("approved", { out: [crypto.randomUUID()] }), dead = await mkPost("failed"), draft = await mkPost("draft");
    await D().insert(S().publicationDeliveries).values([dl(partial.id, "published", "1"), { ...dl(partial.id, "failed", "2"), channel: "instagram" }, dl(unc.id, "unknown", "3"), dl(done.id, "published", "4")]);
    const all = await lib.libraryList(owner, { sort: "attention" });
    const shown = Object.fromEntries(all.items.map((i) => [i.post.id, i.shown]));
    expect(shown).toMatchObject({ [partial.id]: "published_partial", [unc.id]: "uncertain", [done.id]: "published", [dead.id]: "creation_failed", [draft.id]: "draft" });
    expect(all.counts).toMatchObject({ published_partial: 1, uncertain: 1, published: 1, creation_failed: 1, draft: 1 });
    expect(all.items.map((i) => i.shown).slice(0, 2).sort()).toEqual(["creation_failed", "uncertain"]);
    expect(all.items.at(-1)!.shown).toBe("published");
    expect((await lib.libraryList(owner, { statuses: ["published_partial"] })).items.map((i) => i.post.id)).toEqual([partial.id]);
    expect((await lib.libraryList(owner, { statuses: ["uncertain", "draft"] })).total).toBe(2);
    // deletable = never out on a network: the failed post without slides yes, the one with a published delivery no
    expect(all.items.find((i) => i.post.id === dead.id)!.deletable).toBe(true);
    expect(all.items.find((i) => i.post.id === partial.id)!.deletable).toBe(false);
  });
  it("sort new / old by last change and paging by offset", async () => {
    const lib = await import("@/lib/content/d/library");
    const mk = (n: number) => mkPost("draft", { brief: `п${n}`, at: new Date(Date.UTC(2026, 10, n)) });
    const ids = [(await mk(1)).id, (await mk(2)).id, (await mk(3)).id];
    expect((await lib.libraryList(owner, { sort: "new" })).items.map((i) => i.post.id)).toEqual([ids[2], ids[1], ids[0]]);
    expect((await lib.libraryList(owner, { sort: "old" })).items.map((i) => i.post.id)).toEqual(ids);
    const p2 = await lib.libraryList(owner, { sort: "old", limit: 2, offset: 2 });
    expect(p2.total).toBe(3); expect(p2.items.map((i) => i.post.id)).toEqual([ids[2]]);
  });
  it("a building carousel carries a percent from its phases; the poll gives the live state and never another business's post", async () => {
    const lib = await import("@/lib/content/d/library");
    const b = await mkPost("generating"), hs = await mkPost("generating", { business: "homestory" });
    for (const t of ["carousel.brief", "carousel.compose"]) await D().insert(S().postEvents).values({ postId: b.id, type: t, message: "" });
    const row = (await lib.libraryList(owner, { statuses: ["generating"] })).items.find((i) => i.post.id === b.id)!;
    expect(row.progress).toBe(40);
    const live = await lib.libraryProgress(polarOnly, [b.id, hs.id]);
    expect(live[b.id]).toMatchObject({ status: "generating", percent: 40 });
    expect(live[hs.id]).toBeUndefined();
    await D().update(S().posts).set({ status: "ready", outputAssetIds: [crypto.randomUUID()] }).where((await import("drizzle-orm")).eq(S().posts.id, b.id));
    expect((await lib.libraryProgress(polarOnly, [b.id]))[b.id]).toMatchObject({ status: "ready", shown: "ready", percent: null });
  });
  it("tag rename keeps the post links and refuses a name that already exists", async () => {
    const lib = await import("@/lib/content/d/library");
    const p = await mkPost("draft");
    const a = (await lib.createTag(owner, "polar", "акция")).tag, b = (await lib.createTag(owner, "polar", "зима")).tag;
    await lib.organize(owner, [p.id], { op: "addTag", tagId: a.id });
    await lib.renameTag(owner, a.id, "скидка");
    const r = await lib.libraryList(owner, { tagIds: [a.id] });
    expect(r.items.map((i) => i.post.id)).toEqual([p.id]);
    expect((await lib.listTags(owner)).find((t) => t.id === a.id)!.name).toBe("скидка");
    await expect(lib.renameTag(owner, b.id, "Скидка")).rejects.toMatchObject({ httpStatus: 409 });
  });
});
