/**
 * Post scheduling and publishing fixes (w1): planned time, default channels, retry backoff, idea ↔ post, draft → approval,
 * unschedule, reject guards, past dates, the story seed. Network only through fixtures.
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
let lim: typeof import("@/lib/content/publish/limits");
let U: Users;
const D = () => dbm.db();
const S = () => dbm.schema;
const deliveries = (postId: string) => D().select().from(S().publicationDeliveries).where(eq(S().publicationDeliveries.postId, postId));
const post = async (id: string) => (await D().select().from(S().posts).where(eq(S().posts.id, id)))[0];
const idea = async (id: string) => (await D().select().from(S().contentIdeas).where(eq(S().contentIdeas.id, id)))[0];
const { MetaApiError } = await import("@/lib/content/publish/types");
let igFx: InstanceType<typeof FixtureAdapter>;
const MIN = 60_000;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, body: unknown) => new Request("http://x/api", { method, body: JSON.stringify(body) });

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await freshDb();
  posts = await import("@/lib/posts");
  del = await import("@/lib/content/publish/deliveries");
  ad = await import("@/lib/content/publish/adapters");
  lim = await import("@/lib/content/publish/limits");
});
afterAll(async () => { ad.setAdapterOverride("instagram", null); ad.setAdapterOverride("facebook", null); ad.setAdapterOverride("threads", null); await freshDb(); await dbm.closeDb(); });

beforeEach(async () => {
  await D().execute(sql`truncate posts, post_events, assets, publication_deliveries, social_connections, approvals, users, notifications, audit_log, domain_events, ig_account, settings, content_ideas, brand restart identity cascade`);
  enqueued.length = 0;
  U = await mkUsers();
  await (await import("@/lib/settings")).setSetting("content.ig_legacy_business", "polar");
  igFx = new FixtureAdapter("instagram");
  ad.setAdapterOverride("instagram", igFx);
  ad.setAdapterOverride("facebook", new FixtureAdapter("facebook"));
  ad.setAdapterOverride("threads", new FixtureAdapter("threads"));
});

const approvalOf = async (postId: string) => (await D().select().from(S().approvals).where(eq(S().approvals.entityId, postId))).filter((a) => a.status === "pending")[0];

describe("1. the planned time of a post is not ignored", () => {
  it("the approval card carries the planned time; without one it says «slot»", async () => {
    const { ensurePostApproval } = await import("@/lib/approvals/posts");
    const at = new Date(Date.now() + 3 * 86_400_000);
    const p = await mkPost({ scheduledAt: at });
    await ensurePostApproval(p.id);
    expect((await approvalOf(p.id)).payload).toMatchObject({ when: at.toISOString(), channels: ["instagram"] });
    const q = await mkPost();
    await ensurePostApproval(q.id);
    expect((await approvalOf(q.id)).payload).toMatchObject({ when: "slot" });
    const old = await mkPost({ scheduledAt: new Date(Date.now() - 5 * MIN) });
    await ensurePostApproval(old.id);
    expect((await approvalOf(old.id)).payload).toMatchObject({ when: "slot" });
  });

  it("approving «в слот» keeps the planned time when it is still ahead", async () => {
    const at = new Date(Date.now() + 2 * 86_400_000);
    const p = await mkPost({ scheduledAt: at });
    const r = await posts.approvePost(p.id, "slot");
    expect(r.at.toISOString()).toBe(at.toISOString());
    expect((await post(p.id)).status).toBe("scheduled");
    expect((await deliveries(p.id))[0].scheduledAt!.toISOString()).toBe(at.toISOString());
  });

  it("nextSlot treats the planned time of a draft/ready post as taken", async () => {
    const first = await posts.nextSlot("post", new Date(), "polar");
    for (const status of ["draft", "ready", "pending_approval"] as const) {
      await D().delete(S().posts);
      await mkPost({ scheduledAt: first, status });
      const next = await posts.nextSlot("post", new Date(), "polar");
      expect(next.getTime(), status).not.toBe(first.getTime());
    }
  });
});

describe("2. default channels", () => {
  it("every active usable connection of the business: Instagram + Facebook; none → Instagram", async () => {
    const p = await mkPost();
    expect(await del.defaultChannels(p)).toEqual(["instagram"]);
    for (const channel of ["instagram", "facebook"] as const) {
      await D().insert(S().socialConnections).values({
        business: "polar", channel, externalId: `x-${channel}`, username: channel, status: "active", health: "ok", scopes: (await import("@/lib/content/publish/connections")).PUBLISH_SCOPES[channel], tokenCipher: "c", tokenKid: "k0",
      } as never);
    }
    expect(await del.defaultChannels(p)).toEqual(["instagram", "facebook"]);
  });
});

describe("3. retry backoff", () => {
  it("2^attempts minutes (max 60), a rate limit at least 15", () => {
    expect(del.retryDelayMs(1, "network")).toBe(2 * MIN);
    expect(del.retryDelayMs(3, "transient")).toBe(8 * MIN);
    expect(del.retryDelayMs(9, "transient")).toBe(60 * MIN);
    expect(del.retryDelayMs(1, "rate_limited")).toBe(15 * MIN);
    expect(del.retryDelayMs(5, "rate_limited")).toBe(32 * MIN);
  });

  it("a safe error moves the time ahead: the sweep does not pick the delivery up again at once", async () => {
    igFx.script = async () => { throw new MetaApiError("503", 503, 2, undefined, true); };
    const p = await mkPost();
    await posts.approvePost(p.id, "now");
    await expect(posts.publishPost(p.id)).rejects.toThrow();
    const [d] = await deliveries(p.id);
    expect(d.status).toBe("queued");
    expect(d.scheduledAt!.getTime()).toBeGreaterThan(Date.now() + MIN);
    expect(await del.enqueueDue(new Date())).toBe(0);
    expect(await del.enqueueDue(new Date(Date.now() + 3 * MIN))).toBe(1);
  });
});

describe("4–5. an idea becomes a post and is done when the post is published", () => {
  const mkIdea = async () => (await D().insert(S().contentIdeas).values({ title: "Идея", format: "post", pillar: "education" as never, business: "polar" }).returning())[0];

  it("POST /api/posts with ideaId links both ways, sets in_work and does not duplicate", async () => {
    await loginAs(U.owner);
    const R = await import("@/app/api/posts/route");
    const i = await mkIdea();
    const body = { format: "post", business: "polar", ideaId: i.id, autoGenerate: false };
    const r1 = await (await R.POST(req("POST", body))).json();
    const i1 = await idea(i.id);
    expect(i1).toMatchObject({ postId: r1.id, status: "in_work", used: true });
    expect((await post(r1.id)).ideaId).toBe(i.id);
    const r2 = await (await R.POST(req("POST", body))).json();
    expect(r2.id).toBe(r1.id);
    expect((await D().select().from(S().posts))).toHaveLength(1);
  });

  it("publishing the post sets the idea to done (also through «опубликовано вручную»)", async () => {
    const i = await mkIdea();
    const p = await mkPost({ ideaId: i.id });
    await D().update(S().contentIdeas).set({ postId: p.id, status: "in_work" }).where(eq(S().contentIdeas.id, i.id));
    await posts.approvePost(p.id, "now");
    await posts.publishPost(p.id);
    expect((await post(p.id)).status).toBe("published");
    expect((await idea(i.id)).status).toBe("done");

    const j = await mkIdea();
    const q = await mkPost({ ideaId: j.id });
    await loginAs(U.owner);
    const R = await import("@/app/api/posts/[id]/route");
    const res = await R.POST(req("POST", { action: "mark_published" }), ctx(q.id));
    expect(res.status).toBe(200);
    expect((await idea(j.id)).status).toBe("done");
  });
});

describe("9. approving a draft or a rejected post that has a render", () => {
  it("allowed with output files; a draft without a render is refused", async () => {
    const d = await mkPost({ status: "draft" });
    await posts.approvePost(d.id, "now");
    expect((await post(d.id)).status).toBe("approved");
    const r = await mkPost({ status: "rejected" });
    await posts.approvePost(r.id, "now");
    expect((await post(r.id)).status).toBe("approved");
    const empty = await mkPost({ status: "draft", outputAssetIds: [] });
    await expect(posts.approvePost(empty.id, "now")).rejects.toThrow(/Нельзя одобрить/);
    const gen = await mkPost({ status: "generating" });
    await expect(posts.approvePost(gen.id, "now")).rejects.toThrow(/Нельзя одобрить/);
  });
});

describe("10. unschedule", () => {
  it("POST /api/posts/:id {action:'unschedule'}: scheduled → ready, queued deliveries cancelled, time kept, journal, new approval", async () => {
    const at = new Date(Date.now() + 2 * 86_400_000);
    const p = await mkPost();
    await posts.approvePost(p.id, at, "owner");
    expect((await post(p.id)).status).toBe("scheduled");
    await loginAs(U.owner);
    const R = await import("@/app/api/posts/[id]/route");
    const res = await R.POST(req("POST", { action: "unschedule" }), ctx(p.id));
    expect(res.status).toBe(200);
    const after = await post(p.id);
    expect(after.status).toBe("ready");
    expect(after.scheduledAt!.toISOString()).toBe(at.toISOString());
    expect((await deliveries(p.id)).every((d) => d.status === "cancelled")).toBe(true);
    const ev = await D().select().from(S().postEvents).where(eq(S().postEvents.postId, p.id));
    expect(ev.some((e) => e.message === "Снят с расписания")).toBe(true);
    expect(await approvalOf(p.id)).toBeTruthy();
    // an unscheduled post does not publish even if the job fires
    await posts.publishPost(p.id);
    expect(igFx.calls).toBe(0);
    // and can be approved again
    await posts.approvePost(p.id, at);
    expect((await post(p.id)).status).toBe("scheduled");
    expect((await deliveries(p.id)).filter((d) => d.status === "queued")).toHaveLength(1);
  });

  it("refused while publishing/published/not scheduled; staff without write is not special-cased (same right as reject)", async () => {
    await loginAs(U.owner);
    const R = await import("@/app/api/posts/[id]/route");
    for (const status of ["publishing", "published", "draft"] as const) {
      const p = await mkPost({ status });
      const res = await R.POST(req("POST", { action: "unschedule" }), ctx(p.id));
      expect(res.status, status).toBe(409);
      expect((await post(p.id)).status).toBe(status);
    }
    const body = await (await R.POST(req("POST", { action: "unschedule" }), ctx((await mkPost({ status: "publishing" })).id))).json();
    expect(body.error).toMatch(/публикуется/);
  });
});

describe("11. reject is refused while publishing / published", () => {
  it("plain Russian error, status untouched", async () => {
    for (const status of ["publishing", "published"] as const) {
      const p = await mkPost({ status });
      await expect(posts.rejectPost(p.id)).rejects.toThrow(status === "published" ? /уже опубликован/ : /сейчас публикуется/);
      expect((await post(p.id)).status).toBe(status);
    }
    const s = await mkPost();
    await posts.approvePost(s.id, new Date(Date.now() + 86_400_000));
    await posts.rejectPost(s.id);
    expect((await post(s.id)).status).toBe("rejected");
    expect((await deliveries(s.id))[0].status).toBe("cancelled");
  });
});

describe("12. times in the past", () => {
  it("scheduleProblem: more than 2 minutes back is refused, «now» is fine", () => {
    const now = new Date();
    expect(lim.scheduleProblem(new Date(now.getTime() - 3 * MIN), now)).toBe("Это время уже прошло. Выберите время позже");
    expect(lim.scheduleProblem(new Date(now.getTime() - 1 * MIN), now)).toBeNull();
    expect(lim.scheduleProblem(now, now)).toBeNull();
  });

  it("approvePost with an explicit past time throws a user error; the API answers 400", async () => {
    const p = await mkPost();
    await expect(posts.approvePost(p.id, new Date(Date.now() - 10 * MIN))).rejects.toThrow(/время уже прошло/);
    expect((await deliveries(p.id))).toHaveLength(0);
    await loginAs(U.owner);
    const R = await import("@/app/api/posts/[id]/route");
    const res = await R.POST(req("POST", { action: "approve", when: new Date(Date.now() - 10 * MIN).toISOString() }), ctx(p.id));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/время уже прошло/);
  });
});

describe("6. draft → approval; changed content cancels queued deliveries", () => {
  it("a caption edit of a draft with a render makes it ready and opens the approval", async () => {
    const p = await mkPost({ status: "draft" });
    await loginAs(U.owner);
    const R = await import("@/app/api/posts/[id]/route");
    const res = await R.PATCH(req("PATCH", { caption: "Другая подпись" }), ctx(p.id));
    expect(res.status).toBe(200);
    expect((await post(p.id)).status).toBe("ready");
    expect(await approvalOf(p.id)).toBeTruthy();
  });

  it("a frames edit of an approved post cancels the queued delivery (no silently skipped job)", async () => {
    const p = await mkPost();
    await posts.approvePost(p.id, "now");
    await loginAs(U.owner);
    const R = await import("@/app/api/posts/[id]/route");
    const res = await R.PATCH(req("PATCH", { frames: [{ template: "x", fields: { title: "t" } }] }), ctx(p.id));
    expect(res.status).toBe(200);
    expect((await deliveries(p.id)).every((d) => d.status === "cancelled")).toBe(true);
    expect((await post(p.id)).status).toBe("generating");
  });

  it("the AI cut survives a save (schema accepts it; options not sent are kept)", async () => {
    const cut = { segments: [{ start: 0, end: 4.5 }], focusX: 0.5, fit: "cover" as const };
    const p = await mkPost({ status: "draft", format: "reel", videoOptions: { removeSilence: true, maxDurationSec: 90, captions: false, endCard: true, cut } });
    await loginAs(U.owner);
    const R = await import("@/app/api/posts/[id]/route");
    await R.PATCH(req("PATCH", { videoOptions: { removeSilence: false, maxDurationSec: 60, captions: true, endCard: true } }), ctx(p.id));
    expect((await post(p.id)).videoOptions).toMatchObject({ removeSilence: false, maxDurationSec: 60, cut });
    await R.PATCH(req("PATCH", { videoOptions: { removeSilence: false, maxDurationSec: 60, captions: true, endCard: true, cut: { ...cut, focusX: 0.2 } } }), ctx(p.id));
    expect((await post(p.id)).videoOptions?.cut?.focusX).toBe(0.2);
  });
});

describe("calendar «Перенести» for a post not in the schedule yet", () => {
  it("PATCH scheduledAt moves a draft; refused for a scheduled post and for the past", async () => {
    const p = await mkPost({ status: "draft" });
    await loginAs(U.owner);
    const R = await import("@/app/api/posts/[id]/route");
    const at = new Date(Date.now() + 3 * 24 * 3600_000).toISOString();
    expect((await R.PATCH(req("PATCH", { scheduledAt: at }), ctx(p.id))).status).toBe(200);
    expect((await post(p.id)).scheduledAt?.toISOString()).toBe(at);
    expect((await R.PATCH(req("PATCH", { scheduledAt: new Date(Date.now() - 3600_000).toISOString() }), ctx(p.id))).status).toBe(400);
    const q = await mkPost();
    await posts.approvePost(q.id, new Date(at));
    expect((await R.PATCH(req("PATCH", { scheduledAt: at }), ctx(q.id))).status).toBe(409);
  });
});

describe("16. a story never inherits the feed ids", () => {
  it("story delivery of a published carousel starts from its own remote ids", async () => {
    const p = await mkPost({ igMediaIds: ["feed-1"] }, 2);
    await D().update(S().posts).set({ storyAssetIds: p.outputAssetIds }).where(eq(S().posts.id, p.id));
    await posts.approvePost(p.id, "now", "owner", { format: "story" });
    const [d] = await deliveries(p.id);
    expect(d.remoteIds).toEqual([]);
    let seen: string[] = ["?"];
    igFx.script = async (n, hooks, spec, auth) => { seen = [...hooks.done]; return ok(n, hooks, spec, auth); };
    await posts.publishPost(p.id);
    expect(seen).toEqual([]);
    expect((await post(p.id)).igMediaIds).toEqual(["feed-1"]);
  });
});

describe("14. media preflight", () => {
  it("an unreachable URL fails the Instagram publication before any container (non-retryable)", async () => {
    ad.setAdapterOverride("instagram", null);
    ad.setMediaPreflight(true);
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("nope", { status: 404 }));
    try {
      await expect(ad.preflightMedia("https://localhost/x.jpg")).rejects.toMatchObject({ kind: "fatal", code: "media_unreachable", message: "Instagram не сможет скачать файл: адрес недоступен" });
      spy.mockResolvedValue(new Response(null, { status: 206 }));
      await expect(ad.preflightMedia("https://ok.example/x.jpg")).resolves.toBeUndefined();
      expect(spy.mock.calls[0][1]).toMatchObject({ headers: { Range: "bytes=0-0" } });
    } finally { spy.mockRestore(); ad.setMediaPreflight(null); }
    // off under NODE_ENV=test by default
    await expect(ad.preflightMedia("https://localhost/x.jpg")).resolves.toBeUndefined();
  });

  it("boot check warns about a local or http APP_URL in production", async () => {
    const b = await import("@/lib/boot-check");
    const base = { NODE_ENV: "production", AUTH_SECRET: "x".repeat(64), ENCRYPTION_KEYS: `k0:${"y".repeat(64)}`, DATABASE_URL: "postgres://u:p@db/app" } as NodeJS.ProcessEnv;
    expect(b.bootProblems({ ...base, APP_URL: "http://localhost:3000" }).map((p) => p.code)).toEqual(["app_url_local"]);
    expect(b.bootProblems({ ...base, APP_URL: "http://panel.example.com" }).map((p) => p.code)).toEqual(["app_url_local"]);
    expect(b.bootProblems({ ...base, APP_URL: "https://panel.example.com" })).toEqual([]);
  });
});

describe("13. reels checks and container errors", () => {
  it("Instagram checks: duration 3 s–15 min, vertical, size", () => {
    const m = (over: object) => ({ assetId: "a", kind: "video" as const, url: "u", mime: "video/mp4", bytes: 10_000_000, width: 1080, height: 1920, durationSec: 30, ...over });
    const spec = (v: object) => ({ network: "instagram" as const, format: "feed" as const, postFormat: "reel" as const, caption: "", hashtags: [], media: [m(v)], cover: null });
    const codes = (v: object) => lim.checkInstagram(spec(v)).map((i) => i.code);
    expect(codes({})).toEqual([]);
    expect(codes({ durationSec: 2 })).toContain("reel_short");
    expect(codes({ durationSec: 16 * 60 })).toContain("reel_long");
    expect(codes({ width: 1920, height: 1080 })).toContain("reel_ratio");
    expect(codes({ bytes: 301 * 1024 * 1024 })).toContain("reel_big");
  });

  it("waitForContainer: a container error code becomes plain Russian", async () => {
    const ig = await import("@/lib/instagram");
    ig.setFetch((async () => new Response(JSON.stringify({ status_code: "ERROR", status: "Error: Media upload has failed with error code 2207026" }), { status: 200 })) as never);
    await expect(ig.waitForContainer({ igUserId: "1", token: "t", mode: "instagram" }, "c1", { intervalMs: 1 })).rejects.toThrow(/формат видео/);
    ig.setFetch((async () => new Response(JSON.stringify({ status_code: "EXPIRED" }), { status: 200 })) as never);
    await expect(ig.waitForContainer({ igUserId: "1", token: "t", mode: "instagram" }, "c1", { intervalMs: 1 })).rejects.toThrow(/истекло/);
    ig.setFetch(((...a: Parameters<typeof fetch>) => fetch(...a)) as never);
  });
});

describe("templates: another brand never gets the Polar wordmark", () => {
  it("without a logo HomeStory frames show its own name", async () => {
    const { templateById } = await import("@/templates");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const ctx = { colors: { bg: "#111111", ice: "#eeeeee", accent: "#875336" } as never, brandName: "HomeStory", handle: "homestory.riga", address: "Rīga", fields: { title: "Итог", cta: "Пишите" } };
    const html = renderToStaticMarkup(templateById.reel_endcard.render(ctx as never) as never);
    expect(html).toContain("HOMESTORY");
    expect(html).not.toMatch(/POLAR|RECOVERY CLUB/u);
  });
});
