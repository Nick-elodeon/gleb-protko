/**
 * 4C public pages: /w/<token> (one 410, POST sign, honeypot, 429, link spent, token never in the database or logs, no client JS)
 * and /book (a request: contact + mandatory consent + admin task + event; not a booking).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import { useTestEnv } from "./setup-db";
import { resetW4c } from "./w4c-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set() {}, delete() {} }),
  headers: async () => new Headers({ "user-agent": "Mozilla/5.0", "x-nonce": "test-nonce" }),
}));

let dbm: typeof import("@/lib/db");
let L: typeof import("@/lib/links");
let H: typeof import("@/lib/health/service");
let mut: typeof import("@/lib/mutate");
let mw: typeof import("@/middleware");
let sign: typeof import("@/app/(public)/w/[token]/sign/route");
let book: typeof import("@/app/(public)/book/send/route");
const T = () => dbm.schema;
const SYS = { kind: "system" } as const;
let contactId = "";
let n = 0;

const get = (path: string) => new NextRequest(`https://polar.example.com${path}`);
const form = (path: string, body: Record<string, string | string[]>, ip = "10.4.0.1") => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(body)) for (const x of ([] as string[]).concat(v)) p.append(k, x);
  return new Request(`https://polar.example.com${path}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": ip, "sec-fetch-site": "same-origin" }, body: p.toString() });
};
const tctx = (token: string) => ({ params: Promise.resolve({ token }) });
const mkLink = (over: Partial<import("@/lib/links").CreateLinkInput> = {}) =>
  mut.withTx((tx) => L.createLink(tx, { purpose: "waiver", ref: { type: "contact", id: contactId }, contactId, business: "polar", ...over }, SYS));
const GOOD = { v: "v1-draft", answer: "none", name: "Marina Petrova", agree: "on" };
const waivers = () => dbm.db().select().from(T().waivers);

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetW4c();
  L = await import("@/lib/links");
  H = await import("@/lib/health/service");
  mut = await import("@/lib/mutate");
  mw = await import("@/middleware");
  sign = await import("@/app/(public)/w/[token]/sign/route");
  book = await import("@/app/(public)/book/send/route");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await dbm.db().execute(sql`truncate waivers, consent_records, tasks, domain_events, audit_log, client_links, rate_limits, activities, contacts, users restart identity cascade`);
  const [c] = await dbm.db().insert(T().contacts).values({ name: "Марина Петрова", phone: "+37129000001", businesses: ["polar"], language: "ru" }).returning();
  contactId = c.id;
  n = 0;
});

describe("/w: one 410 for every dead token", () => {
  it("unknown, other purpose, expired, revoked: the same status and the same bytes on GET and POST", async () => {
    const other = await mkLink({ purpose: "order", ref: { type: "contact", id: contactId } });
    const expired = await mkLink({ expiresAt: new Date(Date.now() - 1000) });
    const revoked = await mkLink();
    await mut.withTx((tx) => L.revokeLink(tx, revoked.id, SYS));
    const tokens = ["x".repeat(43), "short", other.token, expired.token, revoked.token];
    const gets = await Promise.all(tokens.map(async (t) => { const r = await mw.publicZone(get(`/w/${t}`)); return [r.status, await r.text()] as const; }));
    for (const g of gets) { expect(g[0]).toBe(410); expect(g[1]).toBe(gets[0][1]); }
    for (const t of tokens.slice(1)) {
      const r = await sign.POST(form(`/w/${t}/sign`, GOOD, `10.4.1.${++n}`), tctx(t));
      expect(r.status).toBe(410);
      expect(await r.text()).toBe(await (await sign.POST(form(`/w/${"y".repeat(43)}/sign`, GOOD, `10.4.2.${++n}`), tctx("y".repeat(43)))).text());
    }
    expect(await waivers()).toHaveLength(0);
  });

  it("a valid token passes the middleware (nonce CSP, no-store, noindex)", async () => {
    const l = await mkLink();
    const r = await mw.publicZone(get(`/w/${l.token}`));
    expect(r.status).toBe(200);
    expect(r.headers.get("content-security-policy")).toMatch(/nonce-/);
    expect(r.headers.get("x-robots-tag")).toMatch(/noindex/);
  });
});

describe("/w: signing", () => {
  it("all «no»: 303 to ?sent=sign, a waiver without details, consent, event, link spent; a second POST changes nothing", async () => {
    const l = await mkLink();
    const r = await sign.POST(form(`/w/${l.token}/sign`, GOOD), tctx(l.token));
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe(`/w/${l.token}?sent=sign`);
    const [w] = await waivers();
    expect(w).toMatchObject({ contactId, result: "ok", flaggedItems: null, signedName: "Marina Petrova", version: "v1-draft" });
    expect(w.ipHash).toMatch(/^[0-9a-f]+$/);
    expect(await dbm.db().select().from(T().consentRecords).where(and(eq(T().consentRecords.contactId, contactId), eq(T().consentRecords.purpose, "health_data")))).toHaveLength(1);
    expect((await dbm.db().select().from(T().domainEvents).where(eq(T().domainEvents.name, "waiver.signed")))[0].payload).toMatchObject({ result: "ok" });
    const [link] = await dbm.db().select().from(T().clientLinks).where(eq(T().clientLinks.id, l.id));
    expect(link.submits).toBe(1);
    expect(link.expiresAt!.getTime()).toBeLessThan(Date.now() + 3 * 3600_000);
    const again = await sign.POST(form(`/w/${l.token}/sign`, GOOD, "10.4.9.9"), tctx(l.token));
    expect(again.status).toBe(303);
    expect(await waivers()).toHaveLength(1);
  });

  it("«yes» items are stored; the checkbox list is ignored when the answer is «none»", async () => {
    const a = await mkLink();
    await sign.POST(form(`/w/${a.token}/sign`, { ...GOOD, answer: "some", items: ["pressure", "pregnancy"], note: "второй триместр" }), tctx(a.token));
    const [w] = await waivers();
    expect(w.result).toBe("needs_review");
    expect(w.flaggedItems).toBeTruthy();
    expect(w.flaggedItems).not.toMatch(/pressure|триместр/);
    await dbm.db().execute(sql`truncate waivers restart identity`);
    const b = await mkLink();
    await sign.POST(form(`/w/${b.token}/sign`, { ...GOOD, answer: "none", items: ["pacemaker"] }, "10.4.3.3"), tctx(b.token));
    expect((await waivers())[0]).toMatchObject({ result: "ok", flaggedItems: null });
  });

  it("validation: «yes» with nothing ticked, a missing signature or checkbox, a stale text version, the honeypot", async () => {
    const l = await mkLink();
    const p = `/w/${l.token}/sign`;
    expect((await sign.POST(form(p, { ...GOOD, answer: "some" }, "10.4.4.1"), tctx(l.token))).status).toBe(422);
    expect((await sign.POST(form(p, { ...GOOD, name: "" }, "10.4.4.2"), tctx(l.token))).status).toBe(400);
    const { agree: _a, ...noAgree } = GOOD;
    expect((await sign.POST(form(p, noAgree, "10.4.4.3"), tctx(l.token))).status).toBe(400);
    expect((await sign.POST(form(p, { ...GOOD, v: "v0" }, "10.4.4.4"), tctx(l.token))).status).toBe(409);
    const bot = await sign.POST(form(p, { ...GOOD, website: "http://spam" }, "10.4.4.5"), tctx(l.token));
    expect(bot.status).toBe(303);
    expect(await waivers()).toHaveLength(0);
    expect((await dbm.db().select().from(T().clientLinks).where(eq(T().clientLinks.id, l.id)))[0].submits).toBe(0);
  });

  it("rate limit: the 11th attempt from one address in 10 minutes is a 429", async () => {
    const l = await mkLink();
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await sign.POST(form(`/w/${l.token}/sign`, { ...GOOD, v: "bad" }, "10.4.5.5"), tctx(l.token))).status;
    expect(last).toBe(429);
  });

  it("the token is in no log line and in no table except the link hash", async () => {
    const logs: string[] = [];
    const spies = (["log", "error", "warn", "info"] as const).map((k) => vi.spyOn(console, k).mockImplementation((...a: unknown[]) => { logs.push(a.map(String).join(" ")); }));
    const l = await mkLink();
    await mw.publicZone(get(`/w/${l.token}`));
    await sign.POST(form(`/w/${l.token}/sign`, GOOD), tctx(l.token));
    await sign.POST(form(`/w/${l.token}/sign`, { ...GOOD, v: "bad", name: "" }, "10.4.6.6"), tctx(l.token));
    spies.forEach((s) => s.mockRestore());
    expect(logs.join("\n")).not.toContain(l.token);
    for (const table of ["waivers", "consent_records", "audit_log", "domain_events", "client_links", "activities", "tasks", "rate_limits"]) {
      const rows = (await dbm.db().execute(sql.raw(`select t::text as s from ${table} t`))) as unknown as { s: string }[];
      expect(rows.map((r) => r.s).join("\n"), table).not.toContain(l.token);
    }
  });
});

describe("/w: the page", () => {
  it("renders a plain form (method post, no scripts), all questions, name + one checkbox, honeypot; thank-you after signing", async () => {
    const l = await mkLink();
    const Page = (await import("@/app/(public)/w/[token]/page")).default;
    const html = renderToStaticMarkup(await Page({ params: Promise.resolve({ token: l.token }), searchParams: Promise.resolve({}) }));
    expect(html).toContain(`method="post"`);
    expect(html).toContain(`action="/w/${l.token}/sign"`);
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain(`name="answer"`);
    expect(html).toContain(`name="name"`);
    expect(html).toContain(`name="agree"`);
    expect(html).toContain(`name="website"`);
    expect(html).toContain("Кардиостимулятор");
    expect(html).toMatch(/Марина/);
    expect(html).not.toMatch(/Петрова/); // first name only
    await sign.POST(form(`/w/${l.token}/sign`, GOOD), tctx(l.token));
    const done = renderToStaticMarkup(await Page({ params: Promise.resolve({ token: l.token }), searchParams: Promise.resolve({ sent: "sign" }) }));
    expect(done).toContain("Спасибо, анкета принята");
    expect(done).not.toContain("<form");
  });
});

describe("/book: a request, not a booking", () => {
  const REQ = { service: "Ледяная купель", date: "2026-12-05", part: "evening", guests: "2", name: "Ieva Ozola", phone: "+371 29 111 222", email: "", note: "", consent: "on" };

  it("creates the contact, the data-processing consent, an admin task «Записать в Altegio» and the event", async () => {
    const [admin] = await dbm.db().insert(T().users).values({ email: "a@t.l", name: "Админ", passwordHash: "x", role: "manager", job: "admin" }).returning();
    const r = await book.POST(form("/book/send", REQ, "10.5.0.1"));
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe("/book?sent=request");
    const [c] = await dbm.db().select().from(T().contacts).where(eq(T().contacts.name, "Ieva Ozola"));
    expect(c).toMatchObject({ phone: "+37129111222", source: "web", businesses: ["polar"] });
    const cons = await dbm.db().select().from(T().consentRecords).where(eq(T().consentRecords.contactId, c.id));
    expect(cons).toMatchObject([{ purpose: "data_processing", status: "granted", source: "form" }]);
    const [t] = await dbm.db().select().from(T().tasks).where(eq(T().tasks.contactId, c.id));
    expect(t.title).toMatch(/^Записать в Altegio: Ieva Ozola, Ледяная купель/);
    expect(t).toMatchObject({ assigneeId: admin.id, business: "polar", priority: "high" });
    expect((await dbm.db().select().from(T().domainEvents).where(eq(T().domainEvents.name, "booking.requested")))[0].payload).toEqual({ contactId: c.id, taskId: t.id });
    expect((await dbm.db().select().from(T().domainEvents).where(eq(T().domainEvents.name, "link.submitted"))).length).toBe(1);
    expect(await dbm.db().select().from(T().bookings)).toHaveLength(0); // no slot is taken
  });

  it("no consent → 400 and nothing is written; no phone or e-mail → 400; honeypot → nothing; a double tap → one task", async () => {
    expect((await book.POST(form("/book/send", { ...REQ, consent: "" }, "10.5.1.1"))).status).toBe(400);
    expect((await book.POST(form("/book/send", { ...REQ, phone: "", email: "" }, "10.5.1.2"))).status).toBe(400);
    expect((await book.POST(form("/book/send", { ...REQ, website: "x" }, "10.5.1.3"))).status).toBe(303);
    expect(await dbm.db().select().from(T().tasks)).toHaveLength(0);
    expect(await dbm.db().select().from(T().consentRecords)).toHaveLength(0);
    await book.POST(form("/book/send", REQ, "10.5.1.4"));
    await book.POST(form("/book/send", REQ, "10.5.1.5"));
    expect(await dbm.db().select().from(T().tasks)).toHaveLength(1);
  });

  it("an existing client is matched by phone, not duplicated; the form page has the mandatory consent and no scripts", async () => {
    await book.POST(form("/book/send", { ...REQ, name: "Марина", phone: "+37129000001" }, "10.5.2.1"));
    expect(await dbm.db().select().from(T().contacts)).toHaveLength(1);
    const Page = (await import("@/app/(public)/book/page")).default;
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
    expect(html).toMatch(/name="consent"[^>]*required|required[^>]*name="consent"/);
    expect(html).toContain(`action="/book/send"`);
    expect(html).not.toMatch(/<script/i);
    const sent = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ sent: "request" }) }));
    expect(sent).toContain("Заявка принята");
  });
});
