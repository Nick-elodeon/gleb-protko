/** Review 5b (package E): the stuck-sweep never requeues a delivery a live run holds; a run never continues a `submitting` it did not claim. */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { enqueued, freshDb, mkUsers, mkPost, FixtureAdapter } from "./e5-setup";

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
let del: typeof import("@/lib/content/publish/deliveries");
let ad: typeof import("@/lib/content/publish/adapters");
const D = () => dbm.db();
const S = () => dbm.schema;
const deliveries = (postId: string) => D().select().from(S().publicationDeliveries).where(eq(S().publicationDeliveries.postId, postId));

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await freshDb();
  posts = await import("@/lib/posts");
  del = await import("@/lib/content/publish/deliveries");
  ad = await import("@/lib/content/publish/adapters");
});
afterAll(async () => { ad.setAdapterOverride("instagram", null); await freshDb(); await dbm.closeDb(); });
beforeEach(async () => {
  await D().execute(sql`truncate posts, post_events, assets, publication_deliveries, social_connections, approvals, users, notifications, audit_log, domain_events, ig_account, settings restart identity cascade`);
  enqueued.length = 0;
  await mkUsers();
  // старый единый ключ Instagram (env) — аккаунт Polar; посты этих тестов polar
  await (await import("@/lib/settings")).setSetting("content.ig_legacy_business", "polar");
});

describe("review 5b: stuck sweep and claims", () => {
  it("a delivery approved long ago and claimed now is not «stale»: the sweep leaves it to its run, one publication", async () => {
    let swept: Awaited<ReturnType<typeof del.recoverStuckDeliveries>> | null = null;
    const fx = new FixtureAdapter("instagram", async (n, hooks) => {
      // the minute sweep fires while this run prepares the media
      swept = await del.recoverStuckDeliveries();
      await hooks.beforeSubmit();
      await hooks.onPublished(`fx-${n}`);
      return { remoteIds: [`fx-${n}`], permalink: null };
    });
    ad.setAdapterOverride("instagram", fx);
    const p = await mkPost();
    await posts.approvePost(p.id, "now", "owner");
    // created two hours ago (approved early, time came now)
    await D().update(S().publicationDeliveries).set({ createdAt: new Date(Date.now() - 2 * 3_600_000) }).where(eq(S().publicationDeliveries.postId, p.id));
    await posts.publishPost(p.id);
    expect(swept).toEqual({ unknown: 0, requeued: 0 });
    expect(fx.calls).toBe(1);
    const [d] = await deliveries(p.id);
    expect(d.status).toBe("published");
  });

  it("a really stuck preparing (claimed over 30 minutes ago) still goes back to the queue", async () => {
    const p = await mkPost();
    ad.setAdapterOverride("instagram", new FixtureAdapter("instagram"));
    await posts.approvePost(p.id, "now", "owner");
    const old = new Date(Date.now() - 31 * 60_000);
    await D().update(S().publicationDeliveries).set({ status: "preparing", startedAt: old, createdAt: old }).where(eq(S().publicationDeliveries.postId, p.id));
    expect(await del.recoverStuckDeliveries()).toEqual({ unknown: 0, requeued: 1 });
  });

  it("a run does not go into the irreversible call when another run already holds `submitting`, and does not touch that row", async () => {
    const fx = new FixtureAdapter("instagram", async (n, hooks) => {
      // another run took the row to `submitting` in the meantime
      await D().update(S().publicationDeliveries).set({ status: "submitting", startedAt: new Date() });
      await hooks.beforeSubmit();
      await hooks.onPublished(`fx-${n}`);
      return { remoteIds: [`fx-${n}`], permalink: null };
    });
    ad.setAdapterOverride("instagram", fx);
    const p = await mkPost();
    await posts.approvePost(p.id, "now", "owner");
    const [d0] = await deliveries(p.id);
    const out = await del.runDelivery(d0.id);
    expect(out.status).toBe("skipped");
    const [d] = await deliveries(p.id);
    expect(d.status).toBe("submitting"); // left to its owner, not marked failed
    expect(d.remoteIds).toEqual([]);
  });

  it("stories: the same run passes several irreversible steps", async () => {
    const fx = new FixtureAdapter("instagram", async (_n, hooks) => {
      const ids: string[] = [];
      for (let i = 0; i < 3; i++) { await hooks.beforeSubmit(); await hooks.onPublished(`st-${i}`); ids.push(`st-${i}`); }
      return { remoteIds: ids, permalink: null };
    });
    ad.setAdapterOverride("instagram", fx);
    const p = await mkPost({ format: "story" }, 3);
    await posts.approvePost(p.id, "now", "owner");
    await posts.publishPost(p.id);
    const [d] = await deliveries(p.id);
    expect(d.status).toBe("published");
    expect(d.remoteIds).toEqual(["st-0", "st-1", "st-2"]);
  });
});
