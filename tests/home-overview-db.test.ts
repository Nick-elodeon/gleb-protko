/**
 * WP1: «Ваша работа» / «Ближайшие публикации» / «Недавние материалы» read from the panel's posts and plan (SA buildWorkspaceOverview),
 * one business at a time (a HomeStory post never counts for Polar); and the «Дизайн» picked on the home composer is the look
 * of the first build (no second rebuild). Private test DB.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
const enqueue = vi.fn(async (..._a: unknown[]) => "job");
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: (...a: unknown[]) => enqueue(...a), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
const who: { id: string | null } = { id: null };
vi.mock("@/lib/content/carousel/guard", async (orig) => ({ ...(await orig<typeof import("@/lib/content/carousel/guard")>()),
  guard: async () => ({ s: { userId: who.id, role: "owner", businesses: ["polar", "homestory"] }, actor: { kind: "user", id: who.id } }) }));

let dbm: typeof import("@/lib/db");
let O: typeof import("@/lib/content/home-overview");
const D = () => dbm.db();
const S = () => dbm.schema;
type Sess = import("@/lib/auth").Session;
const sess = (businesses: ("polar" | "homestory")[]): Sess => ({ userId: "00000000-0000-0000-0000-000000000001", role: "owner", name: "T", job: "owner", businesses, flags: { finance: false, health: false, export: false, approve: true }, approveLimitCents: null, features: {} } as unknown as Sess);
const NOW = new Date("2026-12-07T12:00:00Z");
const ago = (d: number) => new Date(NOW.getTime() - d * 86_400_000);

beforeAll(async () => { dbm = await import("@/lib/db"); O = await import("@/lib/content/home-overview"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); });

async function seed() {
  const [img] = await D().insert(S().assets).values({ kind: "image", storageKey: "out/cover.jpg", mime: "image/jpeg", bytes: 1, source: "render", visibility: "public" }).returning();
  const [priv] = await D().insert(S().assets).values({ kind: "image", storageKey: "pool/x.jpg", mime: "image/jpeg", bytes: 1, source: "web", visibility: "private" }).returning();
  const p = (o: Record<string, unknown>) => ({ format: "carousel" as const, business: "polar" as const, brief: "b", caption: "", ...o });
  await D().insert(S().posts).values([
    p({ status: "pending_approval", caption: "Review one\nsecond line", updatedAt: ago(0.1), coverAssetId: img!.id }),
    p({ status: "pending_approval", updatedAt: ago(5) }),
    p({ status: "scheduled", scheduledAt: new Date(NOW.getTime() + 3 * 3_600_000), brief: "Soon", updatedAt: ago(2), outputAssetIds: [priv!.id] }),
    p({ status: "scheduled", scheduledAt: new Date(NOW.getTime() + 48 * 3_600_000), brief: "Later", updatedAt: ago(3) }),
    p({ status: "scheduled", scheduledAt: ago(1), brief: "Past (missed)", updatedAt: ago(4) }),
    p({ status: "published", publishedAt: ago(1), updatedAt: ago(6) }),
    p({ status: "published", publishedAt: ago(2), updatedAt: ago(6) }),
    p({ status: "published", publishedAt: ago(9), updatedAt: ago(9) }),
    // HomeStory: never in Polar's numbers
    p({ business: "homestory", status: "pending_approval", updatedAt: ago(0) }),
    p({ business: "homestory", status: "scheduled", scheduledAt: new Date(NOW.getTime() + 3_600_000), updatedAt: ago(0) }),
  ] as never);
  await D().insert(S().contentIdeas).values([
    { title: "i1", business: "polar", status: "new" }, { title: "i2", business: "polar", status: "planned" },
    { title: "i3", business: "polar", status: "done" }, { title: "i4", business: "homestory", status: "new" }, { title: "old", business: null, status: "new" },
  ].map((i) => ({ format: "carousel", pillar: "experience", ...i })) as never);
}

describe("contentOverview", () => {
  it("Polar only: counts, the week delta, future scheduled in time order, recent by change, covers only public pictures", async () => {
    await seed();
    const o = await O.contentOverview(sess(["polar", "homestory"]), "polar", NOW);
    expect(o.reviewCount).toBe(2);
    expect(o.scheduledCount).toBe(2); // the missed past one is not «upcoming»
    expect(o.ideaCount).toBe(2); // done is out; the business-less idea shows only under «Все»
    expect(o.published).toEqual({ week: 2, prevWeek: 1 });
    expect(o.upcoming.map((u) => u.title)).toEqual(["Soon", "Later"]);
    expect(o.upcoming.every((u) => u.business === "polar")).toBe(true);
    expect(o.recent).toHaveLength(4);
    expect(o.recent[0]!.title).toBe("Review one");
    expect(o.recent[0]!.coverUrl).toBe("/api/files/out/cover.jpg");
    expect(o.upcoming[0]!.coverUrl).toBeNull(); // a private pool file is not shown as a cover
    expect(O.contentOverviewSchema.safeParse(o).success).toBe(true);
  });

  it("«Все» for a person with both businesses adds HomeStory and the business-less idea; a one-business person never sees the other", async () => {
    await seed();
    const all = await O.contentOverview(sess(["polar", "homestory"]), "all", NOW);
    expect(all.reviewCount).toBe(3);
    expect(all.scheduledCount).toBe(3);
    expect(all.ideaCount).toBe(4);
    const hsOnly = await O.contentOverview(sess(["homestory"]), "polar", NOW);
    expect(hsOnly).toEqual({ reviewCount: 0, ideaCount: 0, scheduledCount: 0, published: { week: 0, prevWeek: 0 }, upcoming: [], recent: [] });
    const hsAll = await O.contentOverview(sess(["homestory"]), "all", NOW);
    expect(hsAll.reviewCount).toBe(1);
    expect(hsAll.ideaCount).toBe(1);
  });
});

describe("design picked on the home composer", () => {
  it("a template / the brand style is recorded at creation and is the look of the first build; «auto» and unknown values are ignored", async () => {
    const pipe = await import("@/lib/content/carousel/pipeline");
    const store = await import("@/lib/content/carousel/design-store");
    const brand = await import("@/lib/content/carousel/brand");
    const tpl = (await import("@/lib/content/carousel/design")).PICKABLE_TEMPLATES[0]!;
    const kit = await brand.getKit("polar");
    const mk = async (design?: string) => pipe.createCarouselPost({ business: "polar", request: "Pirts rituāls ziemā", language: "lv", userId: null, design });
    const a = await mk(tpl), b = await mk("style"), c = await mk("auto"), d = await mk("bogus");
    expect(await store.requestedPostDesign(a.id, kit)).toEqual({ mode: "template", template: tpl });
    expect(await store.requestedPostDesign(b.id, kit)).toEqual({ mode: "style" });
    const def = await store.defaultPostDesign(kit);
    expect(await store.requestedPostDesign(c.id, kit)).toEqual(def);
    expect(await store.requestedPostDesign(d.id, kit)).toEqual(def);
    const ev = await D().select().from(S().postEvents).where(eq(S().postEvents.postId, d.id));
    expect(ev.some((e) => e.type === store.DESIGN_REQUEST_EVENT)).toBe(false);
  });
});

describe("D1: one home request = at most one carousel (server idempotency)", () => {
  it("the same launch key returns the same carousel and queues one build; another person or another key creates its own", async () => {
    const [u1] = await D().insert(S().users).values({ email: "a@t.l", name: "a", passwordHash: "x", role: "owner" } as never).returning();
    const [u2] = await D().insert(S().users).values({ email: "b@t.l", name: "b", passwordHash: "x", role: "owner" } as never).returning();
    const { POST } = await import("@/app/api/content/carousel/route");
    const key = "6f1c0a52-3c1e-4f39-9c55-2f4f3b1d7a10";
    const call = async (launchKey?: string) => {
      const r = await POST(new Request("http://x/api/content/carousel", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ business: "polar", request: "Pirts rituāls ziemā, trīs slaidi", language: "lv", launchKey }) }));
      expect(r.status).toBe(200);
      return (await r.json()) as { id: string; reused?: boolean };
    };
    enqueue.mockClear();
    who.id = u1!.id;
    const first = await call(key);
    const again = await call(key); // «Назад» / second tab / double start
    expect(again.id).toBe(first.id);
    expect(again.reused).toBe(true);
    expect(enqueue).toHaveBeenCalledTimes(1);
    const other = await call("0c9e3f1e-1b7c-4c0e-8a55-6d3a2b1c0f99");
    expect(other.id).not.toBe(first.id);
    const manual = await call(); // a deliberate «Собрать карусель» without a key always creates
    expect(manual.id).not.toBe(first.id);
    who.id = u2!.id;
    const foreign = await call(key);
    expect(foreign.id).not.toBe(first.id); // a key never opens another person's carousel
    const posts = await D().select().from(S().posts);
    expect(posts).toHaveLength(4);
  });

  it("F1: two parallel requests with the same key make one post and one build (unique index, ON CONFLICT)", async () => {
    const [u] = await D().insert(S().users).values({ email: "c@t.l", name: "c", passwordHash: "x", role: "owner" } as never).returning();
    const { POST } = await import("@/app/api/content/carousel/route");
    const key = "a3c2b1d0-0f1e-4d2c-9b8a-7f6e5d4c3b2a";
    const req = (business: string) => POST(new Request("http://x/api/content/carousel", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ business, request: "Pirts rituāls ziemā, trīs slaidi", language: "lv", launchKey: key }) }));
    enqueue.mockClear();
    who.id = u!.id;
    const rs = await Promise.all([req("polar"), req("polar"), req("polar")]);
    const ids = await Promise.all(rs.map(async (r) => { expect(r.status).toBe(200); return ((await r.json()) as { id: string }).id; }));
    expect(new Set(ids).size).toBe(1);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(await D().select().from(S().posts)).toHaveLength(1);
    // F2: the same key for the other business is another request: a new HomeStory post, never Polar's
    const hs = (await (await req("homestory")).json()) as { id: string };
    expect(hs.id).not.toBe(ids[0]);
    const [row] = await D().select().from(S().posts).where(eq(S().posts.id, hs.id));
    expect(row!.business).toBe("homestory");
    expect(enqueue).toHaveBeenCalledTimes(2);
  });

  it("a twin of a request whose first call died after the insert resumes the build once; a running or finished one is not re-queued", async () => {
    const [u] = await D().insert(S().users).values({ email: "d@t.l", name: "d", passwordHash: "x", role: "owner" } as never).returning();
    const { POST } = await import("@/app/api/content/carousel/route");
    const call = (key: string) => POST(new Request("http://x/api/content/carousel", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ business: "polar", request: "Pirts rituāls ziemā, trīs slaidi", language: "lv", launchKey: key }) }));
    who.id = u!.id;
    enqueue.mockClear();
    // 1) the queue refuses on the first call: the post stays a draft (not a «generating» ghost)
    enqueue.mockImplementationOnce(async () => { throw new Error("queue down"); });
    const key = "5d4c3b2a-1f0e-4d9c-8b7a-6e5f4d3c2b1a";
    const r1 = await call(key);
    expect(r1.status).toBeGreaterThanOrEqual(500);
    const [dead] = await D().select().from(S().posts);
    expect(dead!.status).toBe("draft");
    // 2) the retry with the same key resumes it: the build is queued once; parallel retries still queue once
    enqueue.mockClear();
    const rs = await Promise.all([call(key), call(key)]);
    const bodies = await Promise.all(rs.map((r) => r.json() as Promise<{ id: string; resumed: boolean }>));
    expect(bodies.every((b) => b.id === dead!.id)).toBe(true);
    expect(bodies.filter((b) => b.resumed)).toHaveLength(1);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect((await D().select().from(S().posts).where(eq(S().posts.id, dead!.id)))[0]!.status).toBe("generating");
    // 3) a build in progress or finished is never queued again
    enqueue.mockClear();
    const again = (await (await call(key)).json()) as { resumed: boolean };
    expect(again.resumed).toBe(false);
    await D().update(S().posts).set({ status: "ready", currentVersion: 1 }).where(eq(S().posts.id, dead!.id));
    expect(((await (await call(key)).json()) as { resumed: boolean }).resumed).toBe(false);
    // a draft that already has build steps (stopped by a person) is left alone too
    await D().update(S().posts).set({ status: "draft", currentVersion: 0 }).where(eq(S().posts.id, dead!.id));
    await D().insert(S().postEvents).values({ postId: dead!.id, type: "carousel.cancelled", message: "" });
    expect(((await (await call(key)).json()) as { resumed: boolean }).resumed).toBe(false);
    expect(enqueue).not.toHaveBeenCalled();
  });
});
