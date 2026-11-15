/**
 * Wave 4, package 4-0 «Публичная зона»: client links (hash only, one 410 for foreign/expired/revoked/unknown/deleted),
 * views, rate limits, the public POST helper (origin, rate limit, honeypot, zod, domain_events), strict nonce CSP in the
 * middleware, tokens never in logs, the legacy /q link untouched.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { NextRequest } from "next/server";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set() {}, delete() {} }),
  headers: async () => new Headers({ "user-agent": "Mozilla/5.0", "x-nonce": "test-nonce" }),
}));

let dbm: typeof import("@/lib/db");
let L: typeof import("@/lib/links");
let mut: typeof import("@/lib/mutate");
let mw: typeof import("@/middleware");
const D = () => dbm.db();
const S = () => dbm.schema;
const SYS = { kind: "system" } as const;
let contactId = "";

async function mkContact(name: string): Promise<string> {
  const rows = (await D().execute(sql`insert into contacts (name) values (${name}) returning id`)) as unknown as { id: string }[];
  return rows[0].id;
}
const create = (input: Partial<import("@/lib/links").CreateLinkInput> = {}) =>
  mut.withTx((tx) => L.createLink(tx, { purpose: "order", ref: { type: "contact", id: contactId }, business: "homestory", ...input }, SYS));
const get = (path: string, h: Record<string, string> = {}) => new NextRequest(`https://polar.example.com${path}`, { headers: h });
const post = (path: string, body: unknown, h: Record<string, string> = {}) =>
  new Request(`https://polar.example.com${path}`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "10.0.0.1", ...h }, body: JSON.stringify(body) });
const formPost = (path: string, body: Record<string, string>, h: Record<string, string> = {}) =>
  new Request(`https://polar.example.com${path}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": "10.0.0.2", "sec-fetch-site": "same-origin", ...h }, body: new URLSearchParams(body).toString() });
const tctx = (token: string) => ({ params: Promise.resolve({ token }) });
const events = (name: string) => D().select().from(S().domainEvents).where(eq(S().domainEvents.name, name));

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  L = await import("@/lib/links");
  mut = await import("@/lib/mutate");
  mw = await import("@/middleware");
  contactId = await mkContact("Марина Петрова");
});
beforeEach(async () => {
  await D().execute(sql`truncate client_links, rate_limits, domain_events, audit_log restart identity cascade`);
});
afterAll(async () => { await dbm.closeDb(); });

describe("client_links: token and hash", () => {
  it("token is 32 random bytes; only sha256(token) is stored, nowhere else in the database", async () => {
    const l = await create();
    expect(l.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(l.token, "base64url").length).toBe(32);
    expect(l.url).toBe(`https://polar.example.com/o/${l.token}`);
    const [row] = await D().select().from(S().clientLinks).where(eq(S().clientLinks.id, l.id));
    expect(row.tokenHash).toBe(createHash("sha256").update(l.token).digest("hex"));
    const dump = JSON.stringify(row) + JSON.stringify(await D().select().from(S().auditLog)) + JSON.stringify(await D().select().from(S().domainEvents));
    expect(dump).not.toContain(l.token);
    const [a] = await D().select().from(S().auditLog).where(eq(S().auditLog.entityId, l.id));
    expect(a.action).toBe("link_created");
    expect(row.expiresAt!.getTime() - row.createdAt.getTime()).toBeGreaterThan(119 * 86_400_000);
  });

  it("two links never share a token", async () => {
    const a = await create(), b = await create();
    expect(a.token).not.toBe(b.token);
  });

  it("unknown entity type or missing object is refused", async () => {
    await expect(mut.withTx((tx) => L.createLink(tx, { purpose: "order", ref: { type: "nope", id: contactId } }, SYS))).rejects.toThrow(/Неизвестный тип/);
    await expect(mut.withTx((tx) => L.createLink(tx, { purpose: "order", ref: { type: "contact", id: "00000000-0000-0000-0000-000000000000" } }, SYS))).rejects.toThrow(/не найден/);
  });
});

describe("resolveLink: one answer for every unavailable link", () => {
  it("valid link resolves with its object", async () => {
    const l = await create();
    const r = await L.resolveLink(l.token, { purpose: "order" });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.entity.name).toBe("Марина Петрова");
  });

  it("foreign, expired, revoked, unknown, malformed, deleted object → { ok: false } (same object)", async () => {
    const foreign = await create({ purpose: "feedback" });
    const expired = await create({ expiresAt: new Date(Date.now() - 1000) });
    const revoked = await create();
    await mut.withTx((tx) => L.revokeLink(tx, revoked.id, SYS));
    const gone = await mkContact("Удалённый");
    const deleted = await create({ ref: { type: "contact", id: gone } });
    await D().execute(sql`delete from contacts where id = ${gone}`);
    const results = await Promise.all([
      L.resolveLink(foreign.token, { purpose: "order" }),
      L.resolveLink(expired.token, { purpose: "order" }),
      L.resolveLink(revoked.token, { purpose: "order" }),
      L.resolveLink(L.newLinkToken(), { purpose: "order" }),
      L.resolveLink("short", { purpose: "order" }),
      L.resolveLink(deleted.token, { purpose: "order" }),
      L.resolveLink(foreign.token, { purpose: "feedback", ref: { type: "contact", id: gone } }),
    ]);
    for (const r of results) expect(r).toEqual({ ok: false });
  });

  it("revokeLinksFor revokes every live link of the object", async () => {
    await create(); await create({ purpose: "feedback" });
    const n = await mut.withTx((tx) => L.revokeLinksFor(tx, { type: "contact", id: contactId }, SYS, "order"));
    expect(n).toBe(1);
    expect((await L.linksFor({ type: "contact", id: contactId })).filter((l) => !l.revokedAt).map((l) => l.purpose)).toEqual(["feedback"]);
  });
});

describe("410 is identical on the page (middleware) and in the POST helper", () => {
  it("GET: foreign / expired / revoked / invented / malformed token → same status and bytes", async () => {
    const foreign = await create({ purpose: "feedback" });
    const expired = await create({ expiresAt: new Date(Date.now() - 1000) });
    const revoked = await create();
    await mut.withTx((tx) => L.revokeLink(tx, revoked.id, SYS));
    const paths = [`/o/${foreign.token}`, `/o/${expired.token}`, `/o/${revoked.token}`, `/o/${L.newLinkToken()}`, "/o/abc", `/o/${L.newLinkToken()}/photo/1`];
    const bodies = new Set<string>();
    for (const p of paths) {
      const res = await mw.middleware(get(p));
      expect(res.status, p).toBe(410);
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
      expect(res.headers.get("x-robots-tag")).toContain("noindex");
      bodies.add(await res.text());
    }
    expect(bodies.size).toBe(1);
    expect([...bodies][0]).toContain(L.GONE_TITLE);
    expect([...bodies][0]).not.toMatch(/HomeStory|Polar|Марина/);
  });

  it("GET with a valid token passes with a nonce CSP", async () => {
    const l = await create();
    const res = await mw.middleware(get(`/o/${l.token}`));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it("POST: same 410 JSON for every unavailable token", async () => {
    const handler = L.publicPost({ purpose: "order", action: "question", schema: z.object({ text: z.string().min(1) }), handle: async () => undefined });
    const foreign = await create({ purpose: "feedback" });
    const revoked = await create();
    await mut.withTx((tx) => L.revokeLink(tx, revoked.id, SYS));
    const bodies = new Set<string>();
    for (const t of [foreign.token, revoked.token, L.newLinkToken(), "x"]) {
      const res = await handler(post(`/o/${t}/question`, { text: "Когда доставка?" }), tctx(t));
      expect(res.status).toBe(410);
      bodies.add(await res.text());
    }
    expect(bodies.size).toBe(1);
    expect(await events("link.submitted")).toHaveLength(0);
  });
});

describe("recordView", () => {
  it("counts opens, not reloads within 10 minutes; emits link.viewed with the object as entity", async () => {
    const l = await create();
    const t0 = new Date("2026-11-15T10:00:00Z");
    expect(await L.recordView({ id: l.id }, t0)).toEqual({ views: 1, counted: true, first: true });
    expect(await L.recordView({ id: l.id }, new Date(t0.getTime() + 60_000))).toEqual({ views: 1, counted: false, first: false });
    expect(await L.recordView({ id: l.id }, new Date(t0.getTime() + 61 * 60_000))).toEqual({ views: 2, counted: true, first: false });
    const ev = await events("link.viewed");
    expect(ev).toHaveLength(2);
    expect(ev[0]).toMatchObject({ entityType: "contact", entityId: contactId, actorKind: "client_link", actorId: l.id, business: "homestory" });
    expect(ev[1].payload).toMatchObject({ linkId: l.id, purpose: "order", views: 2, first: false });
    const [row] = await D().select().from(S().clientLinks).where(eq(S().clientLinks.id, l.id));
    expect(row.firstSeenAt?.toISOString()).toBe(t0.toISOString());
  });

  it("openLinkPage resolves and counts (bots / previews are not counted)", async () => {
    const l = await create();
    const r = await L.openLinkPage(l.token, "order");
    expect(r.ok && r.view?.views).toBe(1);
    expect(r.ok && r.nonce).toBe("test-nonce");
    expect((await L.openLinkPage(L.newLinkToken(), "order")).ok).toBe(false);
  });
});

describe("rate_limits: sliding window", () => {
  const rule = { max: 3, windowMs: 60_000 };
  it("allows max hits, refuses the next, recovers after the window", async () => {
    const t = new Date("2026-11-15T10:00:00Z");
    for (let i = 0; i < 3; i++) expect((await L.hitRate("k1", rule, new Date(t.getTime() + i * 1000))).ok).toBe(true);
    const over = await L.hitRate("k1", rule, new Date(t.getTime() + 5000));
    expect(over.ok).toBe(false);
    expect(over.retryAfterSec).toBeGreaterThan(0);
    expect(L.tooManyText(over.retryAfterSec)).toMatch(/^Слишком много попыток\. Подождите \d+ мин\./);
    expect((await L.peekRate("k1", rule, new Date(t.getTime() + 6000))).ok).toBe(false);
    // Sliding: 70 s later the first buckets fell out of the window.
    expect((await L.hitRate("k1", rule, new Date(t.getTime() + 70_000))).ok).toBe(true);
    expect((await L.hitRate("other", rule, t)).ok).toBe(true);
  });

  it("enforceRate throws 429 RateLimited; clearRate resets", async () => {
    const r = { max: 1, windowMs: 60_000 };
    await L.enforceRate("k2", r);
    await expect(L.enforceRate("k2", r)).rejects.toMatchObject({ httpStatus: 429 });
    await L.clearRate("k2");
    await expect(L.enforceRate("k2", r)).resolves.toBeUndefined();
  });

  it("sweep drops buckets older than a day", async () => {
    await L.hitRate("old", rule, new Date(Date.now() - 3 * 86_400_000));
    expect(await L.sweepRates()).toBeGreaterThanOrEqual(1);
  });
});

describe("publicPost", () => {
  const Body = z.object({ text: z.string().trim().min(2, "Напишите пару слов") });
  const mk = (over: Partial<import("@/lib/links").PublicPostOptions<{ text: string }>> = {}) => L.publicPost({
    purpose: "order", action: "question", schema: Body,
    handle: async (tx, c) => {
      await mut.emit(tx, "comment.created", { data: { commentId: "c1" }, entity: { type: c.link!.refType, id: c.link!.refId }, actor: c.actor });
    },
    ...over,
  });

  it("accepted POST writes through the transaction: package event + link.submitted + submit counter", async () => {
    const l = await create();
    const res = await mk()(post(`/o/${l.token}/question`, { text: "Когда доставка?" }), tctx(l.token));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const [sub] = await events("link.submitted");
    expect(sub).toMatchObject({ entityType: "contact", entityId: contactId, actorKind: "client_link", actorId: l.id });
    expect(sub.payload).toEqual({ linkId: l.id, purpose: "order", action: "question" });
    expect(await events("comment.created")).toHaveLength(1);
    const [row] = await D().select().from(S().clientLinks).where(eq(S().clientLinks.id, l.id));
    expect(row.submits).toBe(1);
  });

  it("plain HTML form: 303 back to the page with ?sent=", async () => {
    const l = await create();
    const res = await mk()(formPost(`/o/${l.token}/question`, { text: "Привет!", website: "" }), tctx(l.token));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`/o/${l.token}?sent=question`);
  });

  it("honeypot filled → looks like success, nothing written", async () => {
    const l = await create();
    const res = await mk()(post(`/o/${l.token}/question`, { text: "Купите", website: "http://spam" }), tctx(l.token));
    expect(res.status).toBe(200);
    expect(await events("link.submitted")).toHaveLength(0);
  });

  it("zod error → 400 in Russian; handler error rolls the transaction back", async () => {
    const l = await create();
    const bad = await mk()(post(`/o/${l.token}/question`, { text: "" }), tctx(l.token));
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toMatch(/^Проверьте данные/);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const boom = await mk({ handle: async (tx, c) => {
      await mut.emit(tx, "comment.created", { data: { commentId: "x" }, actor: c.actor });
      throw new Error("db exploded");
    } })(post(`/o/${l.token}/question`, { text: "Вопрос" }), tctx(l.token));
    expect(boom.status).toBe(500);
    expect(await events("comment.created")).toHaveLength(0);
    expect(await events("link.submitted")).toHaveLength(0);
    // The token never reaches the log: the path is masked.
    const logged = spy.mock.calls.flat().map(String).join(" ");
    expect(logged).toContain("/o/***");
    expect(logged).not.toContain(l.token);
    spy.mockRestore();
  });

  it("cross-site POST → 403", async () => {
    const l = await create();
    const res = await mk()(post(`/o/${l.token}/question`, { text: "Вопрос" }, { "sec-fetch-site": "cross-site" }), tctx(l.token));
    expect(res.status).toBe(403);
    const res2 = await mk()(post(`/o/${l.token}/question`, { text: "Вопрос" }, { origin: "https://evil.example" }), tctx(l.token));
    expect(res2.status).toBe(403);
    // no-referrer form posts send `Origin: null` — allowed (the token is the credential).
    const res3 = await mk()(post(`/o/${l.token}/question`, { text: "Вопрос" }, { origin: "null" }), tctx(l.token));
    expect(res3.status).toBe(200);
  });

  it("rate limit by ip + route → 429 in Russian, before the token is looked up", async () => {
    const l = await create();
    const h = mk({ rate: { max: 2, windowMs: 60_000 } });
    for (let i = 0; i < 2; i++) expect((await h(post(`/o/${l.token}/question`, { text: "Вопрос" }), tctx(l.token))).status).toBe(200);
    const r = await h(post(`/o/${L.newLinkToken()}/question`, { text: "Вопрос" }), tctx(L.newLinkToken()));
    expect(r.status).toBe(429);
    expect(r.headers.get("retry-after")).toBeTruthy();
    expect((await r.json()).error).toMatch(/Слишком много попыток/);
    // Another IP is not affected.
    expect((await h(post(`/o/${l.token}/question`, { text: "Вопрос" }, { "x-forwarded-for": "10.9.9.9" }), tctx(l.token))).status).toBe(200);
  });

  it("form without a link (purpose null, /book): entity from the handler", async () => {
    const h = L.publicPost({ purpose: null, action: "request", schema: Body, handle: async () => ({ entity: { type: "contact", id: contactId }, json: { ok: true, id: 1 } }) });
    const res = await h(post("/book/send", { text: "Хочу в субботу" }));
    expect(await res.json()).toEqual({ ok: true, id: 1 });
    const [sub] = await events("link.submitted");
    expect(sub).toMatchObject({ entityType: "contact", actorKind: "integration" });
    expect(sub.payload).toEqual({ linkId: null, purpose: null, action: "request" });
  });

  it("413 for an oversized body", async () => {
    const l = await create();
    const res = await mk()(post(`/o/${l.token}/question`, { text: "x".repeat(70_000) }), tctx(l.token));
    expect(res.status).toBe(413);
  });
});

describe("middleware: CSP and zones", () => {
  it("public page: strict nonce CSP on the response and on the request (for Next's own scripts)", async () => {
    const res = await mw.middleware(get("/p"));
    const csp = res.headers.get("content-security-policy")!;
    const nonce = /'nonce-([A-Za-z0-9+/=]+)'/.exec(csp)?.[1];
    expect(nonce).toBeTruthy();
    expect(csp).toContain("'strict-dynamic'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
    expect(res.headers.get("x-middleware-request-x-nonce")).toBe(nonce);
    expect(res.headers.get("x-middleware-request-content-security-policy")).toBe(csp);
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
    expect(res.headers.get("cache-control")).toContain("no-store");
    const again = await mw.middleware(get("/p"));
    expect(again.headers.get("content-security-policy")).not.toBe(csp);
  });

  it("POST paths of the public zone get the headers and no session check", async () => {
    const res = await mw.middleware(new NextRequest("https://polar.example.com/book/send", { method: "POST" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toContain("nonce-");
  });

  it("legacy /q/<quotes.token> is rewritten to /q-legacy (the route keeps its own headers)", async () => {
    const res = await mw.middleware(get("/q/AbCdEfGhIjKlMnOpQrStUv"));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-middleware-rewrite")).toContain("/q-legacy/AbCdEfGhIjKlMnOpQrStUv");
    expect(res.headers.get("content-security-policy")).toBeNull();
  });

  it("the panel is unchanged: no session → /login, no CSP", async () => {
    const res = await mw.middleware(get("/tasks"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/login?next=%2Ftasks");
    expect(res.headers.get("content-security-policy")).toBeNull();
    const api = await mw.middleware(get("/api/tasks"));
    expect(api.status).toBe(401);
    expect((await mw.middleware(get("/login"))).headers.get("content-security-policy")).toBeNull();
  });

  it("maskPath hides tokens", () => {
    const t = L.newLinkToken();
    expect(L.maskPath(`/o/${t}/photo/2`)).toBe("/o/***");
    expect(L.maskPath("/book")).toBe("/book");
    expect(L.maskPath(`/api/x/${t}`)).toBe("/api/x/***");
    expect(L.isPublicPath("/orders/1")).toBe(false);
    expect(L.isPublicPath("/feedback")).toBe(false);
    expect(L.isPublicPath("/f/x")).toBe(true);
  });
});
