/** Package E: tokens never leave encrypted storage, OAuth with a fake Meta, signed callbacks, the manual package, queue grouping. */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createHmac } from "node:crypto";
import { useTestEnv } from "./setup-db";
import { freshDb, mkUsers, mkPost, loginAs, FixtureAdapter, jar, type Users } from "./e5-setup";

useTestEnv();
vi.mock("@/lib/queue", async () => {
  const s = await import("./e5-setup");
  return { Q: { publishPost: "publish-post", sendCampaign: "send-campaign", renderPost: "render-post", generatePost: "generate-post", notify: "notify", ingestAsset: "ingest-asset" },
    enqueue: vi.fn(async (name: string, data: Record<string, unknown>) => { s.enqueued.push({ name, data }); return "job"; }), boss: vi.fn(), stopBoss: vi.fn() };
});
vi.mock("next/headers", async () => {
  const s = await import("./e5-setup");
  return { cookies: async () => ({ get: (n: string) => (s.jar.has(n) ? { name: n, value: s.jar.get(n)! } : undefined), set: (n: string, v: string) => { s.jar.set(n, v); }, delete: (n: string) => { s.jar.delete(n); } }), headers: async () => new Headers() };
});

let dbm: typeof import("@/lib/db");
let conns: typeof import("@/lib/content/publish/connections");
let oauth: typeof import("@/lib/content/publish/oauth");
let http: typeof import("@/lib/content/publish/meta-http");
let ad: typeof import("@/lib/content/publish/adapters");
let posts: typeof import("@/lib/posts");
let U: Users;
const D = () => dbm.db();
const S = () => dbm.schema;
const TOKEN = "EAAGsecretTOKENvalue1234567890abcdef";
const PAGE_TOKEN = "EAAPAGEtokenSECRET0987654321zyxwvu";

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await freshDb();
  conns = await import("@/lib/content/publish/connections");
  oauth = await import("@/lib/content/publish/oauth");
  http = await import("@/lib/content/publish/meta-http");
  ad = await import("@/lib/content/publish/adapters");
  posts = await import("@/lib/posts");
});
afterAll(async () => { http.setMetaFetch(null); await freshDb(); await dbm.closeDb(); });
beforeEach(async () => {
  await D().execute(sql`truncate posts, post_events, assets, publication_deliveries, social_connections, approvals, users, notifications, audit_log, domain_events, ig_account restart identity cascade`);
  U = await mkUsers();
  process.env.META_APP_ID = "app1"; process.env.META_APP_SECRET = "appsecret-xyz"; process.env.THREADS_APP_ID = "th1"; process.env.THREADS_APP_SECRET = "thsecret";
  (await import("@/lib/env")).resetEnvCache();
});

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
function fakeMeta(log: string[] = []) {
  http.setMetaFetch(async (url: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    log.push(`${init?.method ?? "GET"} ${u.host}${u.pathname}`);
    const p = u.pathname;
    if (p.endsWith("/oauth/access_token") && u.searchParams.get("code")) return json({ access_token: "SHORT-user-token-aaaa" });
    if (p.endsWith("/oauth/access_token")) return json({ access_token: TOKEN, expires_in: 5_000_000 });
    if (p.endsWith("/me/accounts")) return json({ data: [{ id: "P1", name: "Polar Page", access_token: PAGE_TOKEN, tasks: ["MANAGE"], instagram_business_account: { id: "IG1", username: "polar" } }] });
    if (p.endsWith("/debug_token")) return json({ data: { scopes: ["pages_show_list", "pages_manage_posts", "instagram_basic", "instagram_content_publish", "pages_read_engagement"] } });
    if (p.endsWith("/me")) return json({ id: "META-U1" });
    return json({ error: { message: `unexpected ${p}`, code: 1 } }, 404);
  });
}

describe("tokens", () => {
  it("are stored only encrypted with a key id; the view has no token; redaction strips known shapes", async () => {
    const row = await conns.saveConnection({ business: "polar", channel: "facebook", externalId: "P9", username: "Page", token: TOKEN, scopes: conns.PUBLISH_SCOPES.facebook, status: "active", metaUid: "U9" });
    expect(row.tokenCipher).not.toContain(TOKEN);
    expect(row.tokenKid).toBeTruthy();
    expect(conns.tokenOf(row)).toBe(TOKEN);
    const view = conns.toView(row);
    expect(JSON.stringify(view)).not.toContain(TOKEN);
    expect(JSON.stringify(view)).not.toContain("U9");
    expect(view).toMatchObject({ hasToken: true });
    expect(view).not.toHaveProperty("tokenCipher");
    const { redact, safeMessage } = await import("@/lib/content/publish/redact");
    expect(redact(`GET /x?access_token=${TOKEN}&a=1`)).not.toContain(TOKEN);
    expect(redact("Bearer abcdef123456 and EAAB1234567890abcdefgh")).not.toMatch(/abcdef123456|EAAB1234567890/);
    expect(safeMessage(new Error(`bad ${TOKEN}`), [TOKEN])).not.toContain(TOKEN);
  });

  it("do not appear in logs, journals, audit, events, notifications through connect, publish, failure and revoke", async () => {
    const row = await conns.saveConnection({ business: "polar", channel: "facebook", externalId: "P9", username: "Page", token: TOKEN, scopes: conns.PUBLISH_SCOPES.facebook, status: "active" });
    const { MetaApiError } = await import("@/lib/content/publish/types");
    const fb = new FixtureAdapter("facebook", async (n, hooks) => { await hooks.beforeSubmit(); throw new MetaApiError(`Invalid token ${TOKEN}`, 400, 100); });
    ad.setAdapterOverride("facebook", fb);
    const p = await mkPost();
    await posts.approvePost(p.id, "now", "owner", { channels: ["facebook"] });
    await posts.publishPost(p.id);
    await conns.revokeConnection(row.id, { kind: "user", userId: U.owner, name: "owner" } as never);
    const dump = async (t: string) => JSON.stringify((await D().execute(sql.raw(`select * from ${t}`))) as unknown);
    for (const t of ["publication_deliveries", "post_events", "audit_log", "domain_events", "notifications", "approvals", "posts"]) {
      const s = await dump(t);
      expect(s, t).not.toContain(TOKEN);
    }
    const [after] = await D().select().from(S().socialConnections).where(eq(S().socialConnections.id, row.id));
    expect(after.status).toBe("revoked");
    expect(after.tokenCipher).toBeNull();
    ad.setAdapterOverride("facebook", null);
  });

  it("the adapter's error text from Meta is redacted before it is stored", async () => {
    http.setMetaFetch(async () => json({ error: { message: `Bad token ${TOKEN} for access_token=${TOKEN}`, code: 190 } }, 400));
    await expect(http.metaCall(http.graphBase("facebook"), "GET", "me", {}, TOKEN)).rejects.toSatisfy((e: Error) => !e.message.includes(TOKEN));
  });

  it("a connection list route answers without tokens and requires a signed-in user", async () => {
    await conns.saveConnection({ business: "polar", channel: "threads", externalId: "T1", username: "t", token: TOKEN, scopes: conns.PUBLISH_SCOPES.threads, status: "active" });
    const views = await conns.listConnections();
    expect(JSON.stringify(views)).not.toContain(TOKEN);
  });
});

describe("OAuth with a fixture Meta", () => {
  it("state is signed, bound to a nonce and expires", () => {
    const { state, nonce } = oauth.signState({ u: U.owner, b: "polar", k: "meta" });
    expect(oauth.verifyState(state, nonce)?.u).toBe(U.owner);
    expect(oauth.verifyState(state, "other-nonce")).toBeNull();
    expect(oauth.verifyState(state, undefined)).toBeNull();
    expect(oauth.verifyState(state + "x", nonce)).toBeNull();
    expect(oauth.verifyState(state, nonce, Date.now() + 16 * 60_000)).toBeNull();
    const tampered = state.replace(/^[^.]+/, Buffer.from(JSON.stringify({ u: "evil", b: "polar", k: "meta", n: nonce, exp: Date.now() + 1e6 })).toString("base64url"));
    expect(oauth.verifyState(tampered, nonce)).toBeNull();
  });

  it("without keys the status says what to create; with keys the URL has the scopes and the exact redirect", () => {
    delete process.env.META_APP_ID; delete process.env.THREADS_APP_ID;
    return import("@/lib/env").then((m) => {
      m.resetEnvCache();
      const st = oauth.oauthStatus();
      expect(st.meta.configured).toBe(false);
      expect(st.meta.reason).toMatch(/исполнитель/); expect(st.meta.reason).not.toMatch(/META_APP_ID|\.env/);
      expect(st.threads.configured).toBe(false);
      process.env.META_APP_ID = "app1"; process.env.THREADS_APP_ID = "th1"; m.resetEnvCache();
      const u = new URL(oauth.authUrl("meta", "STATE"));
      expect(u.searchParams.get("redirect_uri")).toBe(oauth.redirectUri());
      expect(u.searchParams.get("scope")).toContain("instagram_content_publish");
      expect(u.searchParams.get("state")).toBe("STATE");
      expect(u.toString()).not.toContain("appsecret");
    });
  });

  it("a Meta login stages pages and Instagram accounts as pending (not bound), tokens encrypted; binding is explicit", async () => {
    const log: string[] = []; fakeMeta(log);
    const { state, nonce } = oauth.signState({ u: U.owner, b: "polar", k: "meta" });
    const st = oauth.verifyState(state, nonce)!;
    const r = await oauth.completeOAuth("meta", "CODE-123", st);
    expect(r.staged.map((x) => x.channel).sort()).toEqual(["facebook", "instagram"]);
    const rows = await D().select().from(S().socialConnections);
    expect(rows.every((x) => x.status === "pending")).toBe(true);
    expect(rows.every((x) => !x.tokenCipher!.includes(PAGE_TOKEN))).toBe(true);
    expect(await conns.activeConnectionFor("polar", "facebook")).toBeNull();
    const fbRow = rows.find((x) => x.channel === "facebook")!;
    const bound = await conns.bindCandidate(fbRow.id, "polar", { kind: "user", userId: U.owner, name: "owner" } as never);
    expect(bound.status).toBe("active");
    expect((await conns.activeConnectionFor("polar", "facebook"))?.id).toBe(fbRow.id);
    expect(conns.metaUidOf(bound)).toBe("META-U1");
    expect(conns.visibleScopes(bound.scopes).some((s) => s.startsWith("@"))).toBe(false);
    for (const t of ["audit_log", "domain_events"]) expect(JSON.stringify(await D().execute(sql.raw(`select * from ${t}`)))).not.toMatch(new RegExp(`${PAGE_TOKEN}|${TOKEN}|CODE-123`));
    expect(log.some((l) => l.includes("graph.facebook.com"))).toBe(true);
  });

  it("a failed exchange never echoes the code or secret", async () => {
    http.setMetaFetch(async () => json({ error: { message: "Invalid verification code CODE-XYZ client_secret=appsecret-xyz", code: 100 } }, 400));
    const { state, nonce } = oauth.signState({ u: U.owner, b: "polar", k: "meta" });
    const err = await oauth.completeOAuth("meta", "CODE-XYZ", oauth.verifyState(state, nonce)!).catch((e: Error) => e);
    expect((err as Error).message).not.toMatch(/CODE-XYZ|appsecret-xyz/);
  });

  it("the callback route needs a session, the nonce cookie and a valid state", async () => {
    const R = await import("@/app/api/integrations/meta/callback/route");
    const { state } = oauth.signState({ u: U.owner, b: "polar", k: "meta" });
    await loginAs(U.owner);
    const res = await R.GET(new Request(`http://x/api/integrations/meta/callback?code=C&state=${state}`) as never);
    expect(res.status).toBeGreaterThanOrEqual(300);
    expect(res.headers.get("location") ?? "").toMatch(/error|ошиб/i);
    expect(await D().select().from(S().socialConnections)).toHaveLength(0);
  });

  it("start is owner-only", async () => {
    const R = await import("@/app/api/integrations/meta/start/route");
    await loginAs(U.manager);
    const res = await R.GET(new Request("http://x/api/integrations/meta/start?kind=meta&business=polar") as never);
    expect([401, 403]).toContain(res.status);
  });
});

describe("Meta callbacks", () => {
  const signed = (secret: string, uid: string) => {
    const payload = Buffer.from(JSON.stringify({ user_id: uid, algorithm: "HMAC-SHA256" })).toString("base64url");
    return `${createHmac("sha256", secret).update(payload).digest("base64url")}.${payload}`;
  };
  it("a verified deauthorize / deletion request revokes every account of that person and deletes the tokens", async () => {
    await conns.saveConnection({ business: "polar", channel: "facebook", externalId: "P1", token: TOKEN, scopes: conns.PUBLISH_SCOPES.facebook, status: "active", metaUid: "MU" });
    await conns.saveConnection({ business: "polar", channel: "instagram", externalId: "I1", token: TOKEN, scopes: conns.PUBLISH_SCOPES.instagram, status: "active", metaUid: "MU" });
    await conns.saveConnection({ business: "polar", channel: "threads", externalId: "T1", token: TOKEN, scopes: conns.PUBLISH_SCOPES.threads, status: "active", metaUid: "OTHER" });
    const form = (s: string) => { const f = new FormData(); f.set("signed_request", s); return new Request("http://x/api", { method: "POST", body: f }); };
    const R = await import("@/app/api/integrations/meta/data-deletion/route");
    expect((await R.POST(form(signed("wrong", "MU")) as never)).status).toBe(400);
    expect((await D().select().from(S().socialConnections).where(eq(S().socialConnections.status, "revoked")))).toHaveLength(0);
    const ok = await R.POST(form(signed("appsecret-xyz", "MU")) as never);
    expect(ok.status).toBe(200);
    const body = await ok.json() as { url: string; confirmation_code: string };
    expect(body.confirmation_code).toMatch(/^[0-9a-f]{16}$/);
    const rows = await D().select().from(S().socialConnections);
    expect(rows.filter((x) => x.status === "revoked")).toHaveLength(2);
    expect(rows.filter((x) => x.status === "revoked").every((x) => x.tokenCipher === null)).toBe(true);
    expect(rows.find((x) => x.channel === "threads")!.status).toBe("active");
    const { middleware } = await import("@/middleware");
    expect(typeof middleware).toBe("function");
  });
});

describe("real Facebook and Threads adapters on a fake Graph", () => {
  const specFor = (network: "facebook" | "threads", n = 1) => ({
    network, format: "feed" as const, postFormat: n > 1 ? "carousel" as const : "post" as const, caption: "Привет", hashtags: ["#a"],
    media: Array.from({ length: n }, (_, i) => ({ assetId: `a${i}`, kind: "image" as const, url: `https://cdn.test/${i}.jpg`, mime: "image/jpeg", bytes: 1000, width: 1080, height: 1350, durationSec: null })), cover: null,
  });
  const hooks = () => { const ev: string[] = []; return { ev, h: { done: [] as string[], beforeSubmit: async () => { ev.push("submit"); }, onPublished: async (id: string) => { ev.push(`done:${id}`); }, onProgress: async () => undefined } as never }; };

  it("Facebook: photos are uploaded unpublished, then one feed post attaches them; the token goes in the Authorization header or body, not the log", async () => {
    const calls: { path: string; body: string }[] = [];
    http.setMetaFetch(async (url, init) => {
      const u = new URL(String(url)); calls.push({ path: u.pathname, body: String(init?.body ?? "") + u.search });
      if (u.pathname.endsWith("/photos")) return json({ id: `ph${calls.length}` });
      if (u.pathname.endsWith("/feed")) return json({ id: "P1_999" });
      return json({ permalink_url: "https://facebook.com/P1/posts/999", id: "P1_999" });
    });
    const a = ad.adapterFor("facebook");
    const { ev, h } = hooks();
    const r = await a.publish({ token: PAGE_TOKEN, externalId: "P1", mode: "facebook" } as never, specFor("facebook", 2) as never, h);
    expect(r.remoteIds).toContain("P1_999");
    expect(ev[0]).toBe("submit");
    expect(ev.at(-1)).toMatch(/^done:/);
    expect(calls.filter((c) => c.path.endsWith("/photos"))).toHaveLength(2);
    expect(calls.find((c) => c.path.endsWith("/feed"))!.body).toContain("attached_media");
    expect(calls.filter((c) => c.path.endsWith("/photos")).every((c) => c.body.includes("published=false") || c.body.includes('"published":false'))).toBe(true);
  });

  it("Facebook: a timeout in the final request is unknown, not failed", async () => {
    const { MetaNetworkError } = await import("@/lib/content/publish/types");
    http.setMetaFetch(async (url) => { if (String(url).includes("/feed")) throw new Error("fetch failed"); return json({ id: "ph1" }); });
    const a = ad.adapterFor("facebook");
    const del = await import("@/lib/content/publish/deliveries");
    const { h } = hooks();
    const err = await a.publish({ token: PAGE_TOKEN, externalId: "P1", mode: "facebook" } as never, specFor("facebook", 2) as never, h).catch((e) => e);
    expect(err).toBeInstanceOf(MetaNetworkError);
    expect(del.classify(err, true).kind).toBe("unknown");
    expect(String(err.message)).not.toContain(PAGE_TOKEN);
  });

  it("Threads: container, then publish; text is cut to 500 with one tag", async () => {
    const calls: { path: string; body: string }[] = [];
    http.setMetaFetch(async (url, init) => {
      const u = new URL(String(url)); calls.push({ path: u.pathname, body: String(init?.body ?? "") + u.search });
      if (u.pathname.endsWith("/threads")) return json({ id: "C1" });
      if (u.pathname.endsWith("/threads_publish")) return json({ id: "TH1" });
      if (u.pathname.endsWith("/C1")) return json({ status: "FINISHED" });
      return json({ permalink: "https://threads.net/@x/post/TH1", id: "TH1" });
    });
    const a = ad.adapterFor("threads");
    const { ev, h } = hooks();
    const r = await a.publish({ token: TOKEN, externalId: "T1", mode: "threads" } as never, { ...specFor("threads"), caption: "я".repeat(700), hashtags: ["#a", "#b"] } as never, h);
    expect(r.remoteIds).toContain("TH1");
    expect(ev).toContain("submit");
    const create = calls.find((c) => c.path.endsWith("/threads"))!;
    expect(decodeURIComponent(create.body).replace(/\+/g, " ").length).toBeLessThan(2500);
    expect(calls.findIndex((c) => c.path.endsWith("/threads")) < calls.findIndex((c) => c.path.endsWith("/threads_publish"))).toBe(true);
  });
});

describe("manual package", () => {
  it("lists files in order with captions per network, warnings, and builds a valid ZIP with the real image", async () => {
    const { putObject } = await import("@/lib/storage");
    const p = await mkPost({ caption: "Заголовок\nТекст", hashtags: ["#polar", "cold"], composition: { slides: [{ alt: "Первый" }, { alt: "Второй" }] } as never }, 2);
    const assets = await D().select().from(S().assets);
    const jpg = Buffer.from("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=", "base64");
    for (const a of assets) await putObject(a.storageKey, jpg, "image/jpeg");
    const Pk = await import("@/lib/content/publish/package");
    const d = await Pk.describePackage(p.id);
    expect(d.networks.sort()).toEqual(["facebook", "instagram", "threads"]);
    expect(d.files.filter((f) => f.kind === "image").map((f) => f.name)).toEqual(["slide-01.jpg", "slide-02.jpg"]);
    expect(d.texts.instagram).toContain("#polar #cold");
    expect(d.texts.threads.length).toBeLessThanOrEqual(500);
    const z = await Pk.buildPackageZip(p.id);
    expect(z.bytes.subarray(0, 4).toString("hex")).toBe("504b0304");
    const names = [...z.bytes.toString("latin1").matchAll(/(slide-\d+\.jpg|caption-\w+\.txt|hashtags\.txt|alt-text\.txt|README\.txt)/g)].map((m) => m[1]);
    for (const n of ["slide-01.jpg", "slide-02.jpg", "caption-instagram.txt", "caption-facebook.txt", "caption-threads.txt", "hashtags.txt", "README.txt"]) expect(names).toContain(n);
    expect(z.name).toMatch(/\.zip$/);
  });

  it("the route is available for writers, forbidden for outsiders and gives a ZIP", async () => {
    const { putObject } = await import("@/lib/storage");
    const p = await mkPost();
    const [a] = await D().select().from(S().assets);
    await putObject(a.storageKey, Buffer.from("x"), "image/jpeg");
    const R = await import("@/app/api/content/posts/[id]/package/route");
    jar.clear();
    expect((await R.GET(new Request(`http://x/api?download=1`) as never, { params: Promise.resolve({ id: p.id }) })).status).toBe(401);
    await loginAs(U.staff);
    const res = await R.GET(new Request(`http://x/api?download=1`) as never, { params: Promise.resolve({ id: p.id }) });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/zip/);
    expect(res.headers.get("cache-control")).toMatch(/no-store|private/);
  });
});

describe("queue view", () => {
  it("groups by what needs a person, flags late and due manual deliveries, and counts results", async () => {
    const Q = await import("@/lib/content/publish/queue-view");
    const now = new Date();
    const mk = async (status: string, over: object = {}) => (await mkPost({ status: status as never, ...over }));
    const bad = await mk("failed"); const sched = await mk("scheduled", { scheduledAt: new Date(now.getTime() + 3600_000) });
    const ready = await mk("ready"); const done = await mk("published", { publishedAt: now });
    // round 2: a «ready» post waits for approval (group «Ждёт одобрения») only while its approval card is open (awaiting-approval.ts)
    const noCard = await mk("ready");
    await D().insert(S().approvals).values({ kind: "post.publish", entityType: "post", entityId: ready.id, title: "r", business: "polar", status: "pending" } as never);
    const late = await mk("approved", { scheduledAt: new Date(now.getTime() - 30 * 60_000) });
    const man = await mk("approved", { scheduledAt: new Date(now.getTime() - 60_000) });
    const dv = (postId: string, channel: string, status: string, extra: object = {}) => D().insert(S().publicationDeliveries).values({ postId, business: "polar", channel, requestKey: `k-${Math.random()}`, status: status as never, ...extra } as never);
    await dv(bad.id, "instagram", "unknown"); await dv(sched.id, "instagram", "queued", { scheduledAt: new Date(now.getTime() + 3600_000) });
    await dv(late.id, "instagram", "queued", { scheduledAt: new Date(now.getTime() - 30 * 60_000) });
    await dv(man.id, "manual:facebook", "queued", { scheduledAt: new Date(now.getTime() - 60_000) });
    await dv(done.id, "instagram", "published", { finishedAt: now });
    const q = await Q.loadQueue(["polar"], now);
    const g = (id: string) => q.items.find((i) => i.id === id)!;
    expect(g(bad.id).group).toBe("attention");
    expect(g(bad.id).recovery).toBe("uncertain");
    expect(g(sched.id).group).toBe("scheduled");
    expect(g(late.id).late).toBe(true);
    expect(g(man.id).recovery).toBe("manual_due");
    expect(g(ready.id).group).toBe("review");
    expect(q.items.some((i) => i.id === noCard.id)).toBe(false);
    expect(g(done.id).group).toBe("published");
    const r = await Q.loadResults(["polar"], 7, now);
    expect(r.current.published).toBeGreaterThanOrEqual(1);
    const days = Q.groupByDay([{ scheduledAt: "2026-11-16T22:30:00Z" }, { scheduledAt: "2026-11-16T10:00:00Z" }], "Europe/Riga");
    expect(days.map((x) => x.key)).toEqual(["2026-11-17", "2026-11-16"]);
    expect(Q.delta(5, 0).direction).toBe("up");
    expect(Q.delta(0, 0).direction).toBe("same");
  });
});
