/**
 * Package E (publishing): idempotency, UNKNOWN without auto-retry, stale fingerprint, double-publish races, rights re-check,
 * retries only for safe errors, windows and limits, manual packages, queue grouping. Network only through fixtures.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { jar, enqueued, freshDb, mkUsers, mkPost, loginAs, FixtureAdapter, ok, type Users } from "./e5-setup";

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

let dbm: typeof import("@/lib/db");
let posts: typeof import("@/lib/posts");
let del: typeof import("@/lib/content/publish/deliveries");
let ad: typeof import("@/lib/content/publish/adapters");
let T: typeof import("@/lib/content/publish/types");
let conns: typeof import("@/lib/content/publish/connections");
let ap: typeof import("@/lib/approvals");
let engine: typeof import("@/lib/engine");
let mut: typeof import("@/lib/mutate");
let U: Users;
const D = () => dbm.db();
const S = () => dbm.schema;
const deliveries = (postId: string) => D().select().from(S().publicationDeliveries).where(eq(S().publicationDeliveries.postId, postId));
const post = async (id: string) => (await D().select().from(S().posts).where(eq(S().posts.id, id)))[0];

const { MetaApiError, MetaNetworkError } = await import("@/lib/content/publish/types");
let igFx: InstanceType<typeof FixtureAdapter>;

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await freshDb();
  posts = await import("@/lib/posts");
  del = await import("@/lib/content/publish/deliveries");
  ad = await import("@/lib/content/publish/adapters");
  T = await import("@/lib/content/publish/types");
  conns = await import("@/lib/content/publish/connections");
  ap = await import("@/lib/approvals");
  engine = await import("@/lib/engine");
  mut = await import("@/lib/mutate");
});
afterAll(async () => { ad.setAdapterOverride("instagram", null); ad.setAdapterOverride("facebook", null); ad.setAdapterOverride("threads", null); await freshDb(); await dbm.closeDb(); });

beforeEach(async () => {
  await D().execute(sql`truncate posts, post_events, assets, publication_deliveries, social_connections, approvals, users, notifications, audit_log, domain_events, ig_account, settings restart identity cascade`);
  enqueued.length = 0;
  U = await mkUsers();
  // старый единый ключ Instagram (env) — аккаунт Polar; посты этих тестов polar
  await (await import("@/lib/settings")).setSetting("content.ig_legacy_business", "polar");
  igFx = new FixtureAdapter("instagram");
  ad.setAdapterOverride("instagram", igFx);
  ad.setAdapterOverride("facebook", new FixtureAdapter("facebook"));
  ad.setAdapterOverride("threads", new FixtureAdapter("threads"));
});

/** Instagram exists through the old env token (tests set IG_USER_ID / IG_ACCESS_TOKEN), so the delivery is automatic. */
const approve = (id: string, opts: Parameters<typeof posts.approvePost>[3] = {}) => posts.approvePost(id, "now", "owner", opts);

describe("idempotency and races", () => {
  it("approving twice (even at once) creates exactly one delivery and one publication", async () => {
    const p = await mkPost();
    await Promise.allSettled([approve(p.id), approve(p.id), approve(p.id)]);
    expect(await deliveries(p.id)).toHaveLength(1);
    await Promise.all([posts.publishPost(p.id), posts.publishPost(p.id)]);
    expect(igFx.calls).toBe(1);
    expect((await post(p.id)).status).toBe("published");
    // a later job and a sweep do nothing more
    await posts.publishPost(p.id);
    await del.enqueueDue();
    expect(igFx.calls).toBe(1);
  });

  it("two workers claiming the same delivery: only one talks to the network", async () => {
    const p = await mkPost();
    await approve(p.id);
    const [d] = await deliveries(p.id);
    const [a, b] = await Promise.all([del.runDelivery(d.id), del.runDelivery(d.id)]);
    expect([a.status, b.status].sort()).toEqual(["published", "skipped"]);
    expect(igFx.calls).toBe(1);
  });

  it("a re-approval after publishing is blocked (no second post), reason is shown", async () => {
    const p = await mkPost();
    await approve(p.id);
    await posts.publishPost(p.id);
    await expect(posts.approvePost(p.id, "now")).rejects.toThrow(/Нельзя одобрить пост в статусе/);
    const plan = await del.ensureDeliveries(p.id, { channels: ["instagram"], at: new Date() });
    expect(plan.created).toHaveLength(0);
    expect(plan.blocked[0].reason).toMatch(/Уже опубликовано/);
    expect(igFx.calls).toBe(1);
  });

  it("request_key is unique per delivery and deterministic for the first one", async () => {
    const p = await mkPost();
    await approve(p.id);
    const [d] = await deliveries(p.id);
    await expect(D().insert(S().publicationDeliveries).values({ postId: p.id, business: "polar", channel: "instagram", requestKey: d.requestKey })).rejects.toThrow();
  });
});

describe("UNKNOWN: no automatic retry, manual reconciliation", () => {
  const timeoutAtSubmit = async (_n: number, hooks: import("@/lib/content/publish/types").PublishHooks): Promise<never> => { await hooks.beforeSubmit(); throw new MetaNetworkError("socket hang up"); };

  it("a timeout in the final step → unknown; the job does not retry; the post card says so", async () => {
    igFx.script = timeoutAtSubmit;
    const p = await mkPost({ createdBy: U.staff });
    await approve(p.id);
    await posts.publishPost(p.id); // does not throw: nothing to retry
    const [d] = await deliveries(p.id);
    expect(d.status).toBe("unknown");
    expect(d.errorCode).toBe("no_answer");
    const cur = await post(p.id);
    expect(cur.status).toBe("failed");
    expect(cur.error).toMatch(/неизвестен/);
    // no automatic retry: neither the job, nor the sweep, nor a second run does a thing
    igFx.script = ok;
    await posts.publishPost(p.id).catch(() => undefined);
    await del.runDelivery(d.id);
    await del.recoverStuckDeliveries(new Date(Date.now() + 3600_000));
    await del.enqueueDue();
    expect(igFx.calls).toBe(1);
    expect((await deliveries(p.id))[0].status).toBe("unknown");
    // and a new approval cannot make a second one
    await D().update(S().posts).set({ status: "ready" }).where(eq(S().posts.id, p.id));
    await expect(posts.approvePost(p.id, "now")).rejects.toThrow(/неизвестен/);
    expect(igFx.calls).toBe(1);
  });

  it("5xx or an answer without an error code at the final step is unknown; an explicit rejection is a plain failure", async () => {
    expect(del.classify(new MetaApiError("Internal", 500, 1, undefined, true), true).kind).toBe("unknown");
    expect(del.classify(new MetaApiError("???", 400), true).kind).toBe("unknown");
    expect(del.classify(new MetaApiError("Invalid parameter", 400, 100), true)).toMatchObject({ kind: "fatal", code: "meta_100" });
    expect(del.classify(new MetaApiError("Rate", 400, 4), true).kind).toBe("retry_safe");
    expect(del.classify(new MetaApiError("Token", 400, 190), true)).toMatchObject({ kind: "fatal", code: "token_invalid" });
    expect(del.classify(new MetaNetworkError("ECONNRESET"), true).kind).toBe("unknown");
    expect(del.classify(new MetaNetworkError("ECONNRESET"), false).kind).toBe("retry_safe");
    expect(del.classify(new Error("boom"), true).kind).toBe("unknown");
    expect(del.classify(new Error("boom"), false).kind).toBe("fatal");
    expect(del.classify(new TypeError("fetch failed"), false).kind).toBe("retry_safe");
  });

  it("a worker that died during the final step leaves the delivery unknown (never re-run); a stuck preparation goes back", async () => {
    const p = await mkPost();
    await approve(p.id);
    const [d] = await deliveries(p.id);
    await D().update(S().publicationDeliveries).set({ status: "submitting", startedAt: new Date(Date.now() - 20 * 60_000) }).where(eq(S().publicationDeliveries.id, d.id));
    const r = await del.recoverStuckDeliveries();
    expect(r.unknown).toBe(1);
    expect((await deliveries(p.id))[0].status).toBe("unknown");
    const q = await mkPost();
    await approve(q.id);
    const [d2] = await deliveries(q.id);
    await D().update(S().publicationDeliveries).set({ status: "media_ready", createdAt: new Date(Date.now() - 2 * 3600_000) }).where(eq(S().publicationDeliveries.id, d2.id));
    expect((await del.recoverStuckDeliveries()).requeued).toBe(1);
    expect((await deliveries(q.id))[0].status).toBe("queued");
  });

  it("failures list, owner alert and reconciliation (found it → published; not there → one explicit retry)", async () => {
    igFx.script = timeoutAtSubmit;
    const p = await mkPost();
    await approve(p.id);
    await posts.publishPost(p.id);
    await engine.drainEngine({ maxRounds: 5 });
    const owner = await (await import("@/lib/auth")).sessionFromUser((await D().select().from(S().users).where(eq(S().users.id, U.owner)))[0]);
    const fails = await ap.failureItems(owner);
    expect(fails.some((f) => f.source === "delivery" && /неизвестен/.test(f.title))).toBe(true);
    const notes = await D().select().from(S().notifications).where(eq(S().notifications.userId, U.owner));
    expect(notes.some((n) => /неизвестен/.test(n.title) && n.kind === "run_failed")).toBe(true);
    const [d] = await deliveries(p.id);
    expect((await del.reconcileCandidates(d.id)).length).toBe(1);
    // found it
    const r = await del.resolveUnknown(d.id, { kind: "published", permalink: "https://www.instagram.com/p/abc/", remoteId: "123" }, { userId: U.owner, name: "owner" });
    expect(r.status).toBe("published");
    expect((await post(p.id)).status).toBe("published");
    await expect(del.resolveUnknown(d.id, { kind: "not_published" }, { userId: U.owner, name: "owner" })).rejects.toThrow(/неизвестным/);
    // the other branch
    igFx.script = timeoutAtSubmit;
    const q = await mkPost();
    await approve(q.id);
    await posts.publishPost(q.id);
    const [d2] = await deliveries(q.id);
    igFx.script = ok;
    await del.resolveUnknown(d2.id, { kind: "not_published" }, { userId: U.owner, name: "owner" });
    expect((await deliveries(q.id))[0].status).toBe("queued");
    await posts.publishPost(q.id);
    expect((await post(q.id)).status).toBe("published");
  });

  it("only the owner (content.publish) may reconcile through the route", async () => {
    igFx.script = timeoutAtSubmit;
    const p = await mkPost();
    await approve(p.id);
    await posts.publishPost(p.id);
    const [d] = await deliveries(p.id);
    const R = await import("@/app/api/content/deliveries/[id]/route");
    const call = (body: object) => R.POST(new Request("http://x/api", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }), { params: Promise.resolve({ id: d.id }) });
    for (const who of [U.manager, U.approver, U.staff]) {
      await loginAs(who);
      expect((await call({ action: "resolve", outcome: "published" })).status).toBe(403);
    }
    await loginAs(U.owner);
    const res = await call({ action: "resolve", outcome: "published", url: "https://www.instagram.com/p/abc/" });
    expect(res.status).toBe(200);
    expect((await deliveries(p.id))[0].status).toBe("published");
    // javascript: links are refused
    const [d3] = await D().insert(S().publicationDeliveries).values({ postId: p.id, business: "polar", channel: "manual:facebook", requestKey: "k-x", status: "queued" }).returning();
    const bad = await R.POST(new Request("http://x/api", { method: "POST", body: JSON.stringify({ action: "mark_manual", url: "javascript:alert(1)" }) }), { params: Promise.resolve({ id: d3.id }) });
    expect(bad.status).toBe(400);
  });
});

describe("retries only for explicitly safe errors", () => {
  it("rate limit before the final step: back to the queue, then published once", async () => {
    igFx.script = async (n, hooks) => { if (n === 1) throw new MetaApiError("rate", 400, 4); return ok(n, hooks, {} as never, {} as never); };
    const p = await mkPost();
    await approve(p.id);
    await expect(posts.publishPost(p.id)).rejects.toThrow(/rate/);
    expect((await deliveries(p.id))[0].status).toBe("queued");
    expect((await post(p.id)).status).toBe("scheduled");
    // backoff: a rate limit waits at least 15 minutes (the sweep must not burn the attempts)
    expect((await deliveries(p.id))[0].scheduledAt!.getTime()).toBeGreaterThan(Date.now() + 14 * 60_000);
    await posts.publishPost(p.id);
    expect(igFx.calls).toBe(1);
    await D().update(S().publicationDeliveries).set({ scheduledAt: new Date(Date.now() - 1000) }).where(eq(S().publicationDeliveries.postId, p.id));
    await posts.publishPost(p.id);
    expect((await deliveries(p.id))[0].status).toBe("published");
    expect(igFx.calls).toBe(2);
  });

  it("retries run out → failed (and nothing was published twice); a fatal error is not retried", async () => {
    igFx.script = async () => { throw new MetaApiError("503 temporarily", 503, 2, undefined, true); };
    const p = await mkPost();
    await approve(p.id);
    await posts.publishPost(p.id, { finalAttempt: true });
    const [d] = await deliveries(p.id);
    expect(d.status).toBe("failed");
    expect(d.errorCode).toBe("retries_exhausted");
    igFx.script = async () => { throw new MetaApiError("Invalid parameter", 400, 100); };
    const q = await mkPost();
    await approve(q.id);
    const before = igFx.calls;
    await posts.publishPost(q.id);
    expect(igFx.calls).toBe(before + 1);
    expect((await deliveries(q.id))[0]).toMatchObject({ status: "failed", errorCode: "meta_100" });
    // «Повторить» is explicit and only for failed ones
    igFx.script = ok;
    await del.retryDelivery((await deliveries(q.id))[0].id, { userId: U.owner, name: "o" });
    await posts.publishPost(q.id);
    expect((await post(q.id)).status).toBe("published");
  });

  it("partial result: one network published, the other failed → the post says so, only the failed one is retried", async () => {
    const conn = await conns.saveConnection({ business: "polar", channel: "facebook", externalId: "1001", username: "Page", token: "EAAB-secret-token-abcdef123456", scopes: conns.PUBLISH_SCOPES.facebook, status: "active" });
    expect(conn.status).toBe("active");
    const fb = new FixtureAdapter("facebook", async () => { throw new MetaApiError("Invalid", 400, 100); });
    ad.setAdapterOverride("facebook", fb);
    const p = await mkPost();
    await approve(p.id, { channels: ["instagram", "facebook"] });
    await posts.publishPost(p.id);
    const ds = await deliveries(p.id);
    expect(ds.map((d) => d.status).sort()).toEqual(["failed", "published"]);
    const cur = await post(p.id);
    expect(cur.status).toBe("failed");
    expect(cur.error).toMatch(/частично/);
    fb.script = ok;
    await del.retryDelivery(ds.find((d) => d.status === "failed")!.id, { userId: U.owner, name: "o" });
    await posts.publishPost(p.id);
    expect(igFx.calls).toBe(1); // Instagram is not published again
    expect((await post(p.id)).status).toBe("published");
  });
});

describe("the approved version is fixed", () => {
  it("a post edited after the approval is not published; it goes back to «Решения» as a new request", async () => {
    const p = await mkPost();
    await approve(p.id);
    await D().update(S().posts).set({ caption: "Совсем другой текст" }).where(eq(S().posts.id, p.id));
    await posts.publishPost(p.id);
    expect(igFx.calls).toBe(0);
    const [d] = await deliveries(p.id);
    expect(d).toMatchObject({ status: "failed", errorCode: "content_changed" });
    const cur = await post(p.id);
    expect(cur.status).toBe("ready");
    const open = await D().select().from(S().approvals).where(eq(S().approvals.entityId, p.id));
    expect(open.some((a) => a.status === "pending" && a.kind === "post.publish")).toBe(true);
    // retrying the stale delivery is refused; a new approval starts it again with the new text
    await expect(del.retryDelivery(d.id, { userId: U.owner, name: "o" })).rejects.toThrow(/согласуйте/);
    await approve(p.id);
    await posts.publishPost(p.id);
    expect(igFx.specs[0].caption).toBe("Совсем другой текст");
    expect((await post(p.id)).status).toBe("published");
  });

  it("the approval fingerprint and the delivery hash are the same function, also for posts with versions (no instant «Устарел»)", async () => {
    const p = await mkPost({ currentVersion: 2, composition: { slides: [{ a: 1 }] } });
    const id = await (await import("@/lib/approvals/posts")).ensurePostApproval(p.id);
    const [a] = await D().select().from(S().approvals).where(eq(S().approvals.id, id!));
    expect(await ap.isStale(a)).toBe(false);
    await D().update(S().posts).set({ currentVersion: 3 }).where(eq(S().posts.id, p.id));
    expect(await ap.isStale(a)).toBe(true);
  });

  it("an approved post that is edited in the editor drops its queued deliveries and asks again", async () => {
    const p = await mkPost();
    await approve(p.id);
    await loginAs(U.owner);
    const R = await import("@/app/api/posts/[id]/route");
    const res = await R.PATCH(new Request("http://x/api", { method: "PATCH", body: JSON.stringify({ caption: "Правка текста" }) }), { params: Promise.resolve({ id: p.id }) });
    expect(res.status).toBe(200);
    expect((await deliveries(p.id))[0].status).toBe("cancelled");
    expect((await post(p.id)).status).toBe("ready");
  });
});

describe("rights and approvals", () => {
  it("the decision carries channels; the approver is re-checked at publishing time", async () => {
    const p = await mkPost({ createdBy: U.staff });
    const id = (await (await import("@/lib/approvals/posts")).ensurePostApproval(p.id))!;
    const r = await ap.decide({ userId: U.approver }, id, "approve", { editedPayload: { when: "now", channels: ["instagram"] } });
    expect(r.outcome).toBe("approved");
    const [d] = await deliveries(p.id);
    expect(d.approvalId).toBe(id);
    expect(d.channel).toBe("instagram");
    // the approver loses the right before the time comes
    await D().update(S().users).set({ canApprove: false }).where(eq(S().users.id, U.approver));
    await posts.publishPost(p.id);
    expect(igFx.calls).toBe(0);
    expect((await deliveries(p.id))[0]).toMatchObject({ status: "failed", errorCode: "permission_revoked" });
  });

  it("a deactivated approver also stops the publication", async () => {
    const p = await mkPost({ createdBy: U.staff });
    const id = (await (await import("@/lib/approvals/posts")).ensurePostApproval(p.id))!;
    await ap.decide({ userId: U.approver }, id, "approve", { editedPayload: { when: "now" } });
    await D().update(S().users).set({ active: false }).where(eq(S().users.id, U.approver));
    await posts.publishPost(p.id);
    expect((await deliveries(p.id))[0].errorCode).toBe("permission_revoked");
  });

  it("who may approve through the post route: owner and an approving manager, not staff or a plain manager", async () => {
    const R = await import("@/app/api/posts/[id]/route");
    const call = async (who: string) => {
      const p = await mkPost({ createdBy: U.staff });
      await loginAs(who);
      return R.POST(new Request("http://x/api", { method: "POST", body: JSON.stringify({ action: "approve", when: "now" }) }), { params: Promise.resolve({ id: p.id }) });
    };
    expect((await call(U.staff)).status).toBe(403);
    expect((await call(U.manager)).status).toBe(403);
    expect((await call(U.approver)).status).toBe(200);
    expect((await call(U.owner)).status).toBe(200);
  });

  it("the author does not approve their own post (manager-author)", async () => {
    const p = await mkPost({ createdBy: U.approver });
    await loginAs(U.approver);
    const R = await import("@/app/api/posts/[id]/route");
    const res = await R.POST(new Request("http://x/api", { method: "POST", body: JSON.stringify({ action: "approve", when: "now" }) }), { params: Promise.resolve({ id: p.id }) });
    expect(res.status).toBe(403);
  });
});

describe("limits, windows, schedule", () => {
  it("the files are checked before any network call; the reason is in the delivery", async () => {
    igFx.opts.issues = [{ code: "ig_jpeg", message: "Картинка 1: Instagram принимает только JPEG." }];
    const p = await mkPost();
    await approve(p.id);
    await posts.publishPost(p.id);
    expect(igFx.calls).toBe(0);
    expect((await deliveries(p.id))[0]).toMatchObject({ status: "failed", errorCode: "limits" });
  });

  it("the real checkers: Instagram JPEG/8 MB/ratio, carousel size, story ratio, Threads text and tag", async () => {
    const L = await import("@/lib/content/publish/limits");
    const img = (over: object = {}) => ({ assetId: "a", kind: "image" as const, url: "u", mime: "image/jpeg", bytes: 1000, width: 1080, height: 1350, durationSec: null, ...over });
    const spec = (over: object = {}) => ({ network: "instagram" as const, format: "feed" as const, postFormat: "post" as const, caption: "x", hashtags: [], media: [img()], cover: null, ...over });
    expect(L.checkInstagram(spec())).toEqual([]);
    expect(L.checkInstagram(spec({ media: [img({ mime: "image/png" })] })).map((i) => i.code)).toContain("ig_jpeg");
    expect(L.checkInstagram(spec({ media: [img({ bytes: 9 * 1024 * 1024 })] })).map((i) => i.code)).toContain("ig_8mb");
    expect(L.checkInstagram(spec({ media: [img({ width: 1000, height: 2000 })] })).map((i) => i.code)).toContain("ig_ratio");
    expect(L.checkInstagram(spec({ postFormat: "carousel", media: Array.from({ length: 11 }, () => img()) })).map((i) => i.code)).toContain("ig_carousel_max");
    expect(L.checkInstagram(spec({ postFormat: "carousel", media: [img()] })).map((i) => i.code)).toContain("ig_carousel_min");
    expect(L.checkInstagram(spec({ format: "story", media: [img({ width: 1080, height: 1920 })] }))).toEqual([]);
    expect(L.checkInstagram(spec({ format: "story", media: [img()] })).map((i) => i.code)).toContain("story_ratio");
    expect(L.checkInstagram(spec({ media: [img({ bytes: 21 * 1024 * 1024 })] })).map((i) => i.code)).toContain("image_big");
    expect(L.checkThreads(spec({ network: "threads", format: "story" })).map((i) => i.code)).toContain("threads_story");
    const long = "я".repeat(600) + " #tag1 #tag2";
    const t = L.captionFor("threads", long, ["#a", "#b"]);
    expect(t.length).toBeLessThanOrEqual(500);
    expect(L.captionFor("threads", "коротко", ["#a", "#b"])).toBe("коротко\n#a");
    expect(L.captionFor("instagram", "x".repeat(3000), ["#a"]).length).toBe(2200);
    expect(L.captionFor("instagram", "x", ["a", "#a", "#b"])).toBe("x\n\n#a #b");
    expect(L.captionFor("instagram", "x", ["#a"], "story")).toBe("");
  });

  it("the daily window: a full window defers the delivery instead of failing it; the schedule horizon is limited", async () => {
    const L = await import("@/lib/content/publish/limits");
    const now = new Date();
    const sent = Array.from({ length: 100 }, (_, i) => new Date(now.getTime() - (i + 1) * 60_000));
    const w = L.windowState("instagram", sent, now);
    expect(w.full).toBe(true);
    expect(w.freeAt!.getTime()).toBeGreaterThan(now.getTime());
    expect(L.windowState("instagram", sent.slice(0, 50), now).full).toBe(false);
    expect(L.scheduleProblem(new Date(now.getTime() + 80 * 86_400_000), now)).toMatch(/75 дней/);
    expect(L.scheduleProblem(new Date(now.getTime() + 5 * 86_400_000), now)).toBeNull();
    const p0 = await mkPost();
    await expect(posts.approvePost(p0.id, new Date(Date.now() + 90 * 86_400_000))).rejects.toThrow(/75 дней/);
    // 100 already sent today by this (legacy) account → the next one waits
    for (let i = 0; i < 100; i++) await D().insert(S().publicationDeliveries).values({ postId: p0.id, business: "polar", channel: "instagram", requestKey: `old-${i}`, status: "published", startedAt: new Date(Date.now() - (i + 1) * 60_000), finishedAt: new Date() });
    const p = await mkPost();
    await approve(p.id);
    await posts.publishPost(p.id);
    const d = (await deliveries(p.id))[0];
    expect(igFx.calls).toBe(0);
    expect(d.status).toBe("queued");
    expect(d.errorCode).toBe("rate_window");
    expect(d.scheduledAt!.getTime()).toBeGreaterThan(Date.now());
  });

  it("a future time keeps the delivery waiting; a job that fires early does not publish", async () => {
    const p = await mkPost();
    const r = await posts.approvePost(p.id, new Date(Date.now() + 3 * 3600_000));
    expect(r.future).toBe(true);
    await posts.publishPost(p.id);
    expect(igFx.calls).toBe(0);
    expect((await post(p.id)).status).toBe("scheduled");
    const q = enqueued.filter((e) => e.name === "publish-post").at(-1)!;
    expect((q.opts as { startAfter?: Date }).startAfter).toBeInstanceOf(Date);
  });
});

describe("manual mode (no accounts)", () => {
  it("Facebook and Threads without a connection become manual deliveries; the story format of Threads too", async () => {
    const p = await mkPost();
    await approve(p.id, { channels: ["instagram", "facebook", "threads"] });
    const ds = await deliveries(p.id);
    expect(ds.map((d) => d.channel).sort()).toEqual(["instagram", "manual:facebook", "manual:threads"]);
    await posts.publishPost(p.id);
    expect(igFx.calls).toBe(1);
    // Instagram published, the manual ones wait: the post is published, the chips tell the rest
    expect((await post(p.id)).status).toBe("published");
    const manual = (await deliveries(p.id)).filter((d) => d.channel.startsWith("manual"));
    expect(manual.every((d) => d.status === "queued")).toBe(true);
    const r = await del.markManualPublished(manual[0].id, { permalink: "https://facebook.com/x/1" }, { userId: U.staff, name: "smm" });
    expect(r.status).toBe("published");
    await expect(del.markManualPublished(manual[0].id, {}, { userId: U.staff, name: "smm" })).rejects.toThrow();
  });

  it("with no Instagram token at all everything is manual and the post becomes published only when each package is done", async () => {
    const saved = { id: process.env.IG_USER_ID, tok: process.env.IG_ACCESS_TOKEN };
    delete process.env.IG_USER_ID; delete process.env.IG_ACCESS_TOKEN;
    try {
      (await import("@/lib/env")).resetEnvCache();
      const p = await mkPost();
      await approve(p.id, { channels: ["instagram", "facebook"] });
      const ds = await deliveries(p.id);
      expect(ds.every((d) => d.channel.startsWith("manual:"))).toBe(true);
      await posts.publishPost(p.id);
      expect(igFx.calls).toBe(0);
      expect((await post(p.id)).status).toBe("approved");
      for (const d of ds) await del.markManualPublished(d.id, {}, { userId: U.owner, name: "o" });
      expect((await post(p.id)).status).toBe("published");
    } finally {
      process.env.IG_USER_ID = saved.id; process.env.IG_ACCESS_TOKEN = saved.tok;
      (await import("@/lib/env")).resetEnvCache();
    }
  });

  it("the manual reminder is sent once per package", async () => {
    const M = await import("@/lib/content/publish/maintenance");
    const p = await mkPost();
    await D().insert(S().publicationDeliveries).values({ postId: p.id, business: "polar", channel: "manual:facebook", requestKey: "m-1", status: "queued", scheduledAt: new Date(Date.now() - 1000) });
    await D().update(S().posts).set({ status: "approved" }).where(eq(S().posts.id, p.id));
    expect(await M.remindManual()).toBe(1);
    expect(await M.remindManual()).toBe(0);
    const n = await D().select().from(S().notifications).where(eq(S().notifications.userId, U.owner));
    expect(n.some((x) => /вручную/.test(x.title))).toBe(true);
  });

  it("rejecting the post cancels what is queued", async () => {
    const p = await mkPost();
    await approve(p.id, { channels: ["instagram", "facebook"] });
    await posts.rejectPost(p.id);
    expect((await deliveries(p.id)).every((d) => d.status === "cancelled")).toBe(true);
    await posts.publishPost(p.id);
    expect(igFx.calls).toBe(0);
  });
});

describe("owner 13.12: a soft-deleted post is never published", () => {
  it("approved, then deleted (deleted_at): the job, the sweep and a direct run publish nothing", async () => {
    const p = await mkPost();
    await approve(p.id);
    await dbm.db().update(dbm.schema.posts).set({ deletedAt: new Date() }).where(eq(dbm.schema.posts.id, p.id));
    expect(await del.enqueueDue(new Date(Date.now() + 86_400_000))).toBe(0);
    const [d] = await deliveries(p.id);
    expect((await del.runDelivery(d.id)).status).not.toBe("published");
    await posts.publishPost(p.id);
    expect(igFx.calls).toBe(0);
    expect((await post(p.id)).status).not.toBe("published");
  });
});
