/**
 * П8: the publication queue reads «Стоп всё» (`getStopState().active`). While it is on, nothing is sent and nothing is claimed
 * (the row stays `queued`, no attempt is counted); after the release the next sweep sends it exactly once.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { jar, enqueued, freshDb, mkUsers, mkPost, FixtureAdapter, type Users } from "./e5-setup";

useTestEnv();
vi.mock("@/lib/queue", async () => {
  const s = await import("./e5-setup");
  return {
    Q: { publishPost: "publish-post", sendCampaign: "send-campaign", renderPost: "render-post", generatePost: "generate-post", notify: "notify", ingestAsset: "ingest-asset" },
    enqueue: vi.fn(async (name: string, data: Record<string, unknown>, opts?: unknown) => { s.enqueued.push({ name, data, opts }); return "job"; }),
    boss: vi.fn(), stopBoss: vi.fn(),
  };
});
vi.mock("next/headers", async () => {
  const s = await import("./e5-setup");
  return {
    cookies: async () => ({ get: (n: string) => (s.jar.has(n) ? { name: n, value: s.jar.get(n)! } : undefined), set: (n: string, v: string) => { s.jar.set(n, v); }, delete: (n: string) => { s.jar.delete(n); } }),
    headers: async () => new Headers(),
  };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));

let dbm: typeof import("@/lib/db");
let posts: typeof import("@/lib/posts");
let del: typeof import("@/lib/content/publish/deliveries");
let ad: typeof import("@/lib/content/publish/adapters");
let stop: typeof import("@/lib/stop");
let U: Users;
let fx: InstanceType<typeof FixtureAdapter>;
const deliveries = (postId: string) => dbm.db().select().from(dbm.schema.publicationDeliveries).where(eq(dbm.schema.publicationDeliveries.postId, postId));
const ownerSession = () => ({ userId: U.owner, role: "owner" as const, name: "owner", businesses: ["polar", "homestory"] as ("polar" | "homestory")[] });

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await freshDb();
  posts = await import("@/lib/posts");
  del = await import("@/lib/content/publish/deliveries");
  ad = await import("@/lib/content/publish/adapters");
  stop = await import("@/lib/stop");
});
afterAll(async () => { ad.setAdapterOverride("instagram", null); await freshDb(); await dbm.closeDb(); });
beforeEach(async () => {
  await dbm.db().execute(sql`truncate posts, post_events, assets, publication_deliveries, social_connections, approvals, users, notifications, audit_log, domain_events, ig_account, settings restart identity cascade`);
  enqueued.length = 0; jar.clear();
  U = await mkUsers();
  // старый единый ключ Instagram (env) — аккаунт Polar; посты этих тестов polar
  await (await import("@/lib/settings")).setSetting("content.ig_legacy_business", "polar");
  fx = new FixtureAdapter("instagram");
  ad.setAdapterOverride("instagram", fx);
});

describe("publication queue and «Стоп всё»", () => {
  it("while the stop is on nothing is sent or claimed; after the release the sweep sends it once", async () => {
    const p = await mkPost();
    await stop.stopAll(ownerSession());
    expect((await stop.getStopState()).active).toBe(true);
    await posts.approvePost(p.id, "now", "owner"); // approving is not sending
    await posts.publishPost(p.id).catch(() => undefined);
    const [d] = await deliveries(p.id);
    expect(fx.calls).toBe(0);
    expect(d.status).toBe("queued");
    expect(d.attempts).toBe(0);
    const out = await del.runDelivery(d.id);
    expect(out.status).toBe("skipped");
    expect(out.message).toMatch(/Стоп всё/);
    expect(await del.enqueueDue()).toBe(0);
    expect(fx.calls).toBe(0);
    expect((await dbm.db().select().from(dbm.schema.posts).where(eq(dbm.schema.posts.id, p.id)))[0].status).toBe("approved");

    await stop.releaseStop(ownerSession());
    expect((await stop.getStopState()).active).toBe(false);
    expect(await del.enqueueDue()).toBe(1);
    await posts.publishPost(p.id);
    expect(fx.calls).toBe(1);
    expect((await deliveries(p.id))[0].status).toBe("published");
    await posts.publishPost(p.id);
    expect(fx.calls).toBe(1);
  });
});
