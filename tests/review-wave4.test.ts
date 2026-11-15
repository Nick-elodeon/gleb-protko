/**
 * Review of wave 4 (docs/council/review-wave4.md): races on public POSTs (double tap / two tabs), two versions of one order
 * accepted at once, guessing tokens on GET, link previews and browser prefetch not counted as views.
 * (The red-questionnaire confirmation rule, P1-1, is covered in tests/w4int.test.ts.)
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { useTestEnv } from "./setup-db";
import { resetFeedbackDb } from "./w4b-setup";

useTestEnv();
delete process.env.ENGINE_INLINE;
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
const reqHeaders = { current: new Headers({ "user-agent": "Mozilla/5.0 (iPhone)", "x-nonce": "n" }) };
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set() {}, delete() {} }),
  headers: async () => reqHeaders.current,
}));

let dbm: typeof import("@/lib/db");
let L: typeof import("@/lib/links");
let mut: typeof import("@/lib/mutate");
let Q: typeof import("@/lib/quote");
let M: typeof import("@/lib/orders-public/measure");
let mw: typeof import("@/middleware");
let fbRoute: typeof import("@/app/(public)/f/[token]/send/route");
let measureRoute: typeof import("@/app/(public)/measure/[token]/submit/route");
let acceptRoute: typeof import("@/app/(public)/q/[token]/accept/route");
let bookRoute: typeof import("@/app/(public)/book/send/route");
const T = () => dbm.schema;
const D = () => dbm.db();
const SYS = { kind: "system" } as const;
let n = 0;

const form = (path: string, body: Record<string, string>, ip = "10.9.0.1") =>
  new Request(`https://polar.example.com${path}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": ip, "sec-fetch-site": "same-origin" }, body: new URLSearchParams(body).toString() });
const tctx = (token: string) => ({ params: Promise.resolve({ token }) });

async function mkOrder() {
  n++;
  const [c] = await D().insert(T().contacts).values({ name: `Анна Тест ${n}`, phone: `+3712555${String(n).padStart(4, "0")}`, businesses: ["homestory", "polar"], language: "ru" }).returning();
  const [o] = await D().insert(T().orders).values({ number: 8000 + n, kind: "sewing", contactId: c.id }).returning();
  return { c, o };
}
const link = (purpose: "quote" | "measure" | "feedback", ref: { type: string; id: string }, contactId?: string, business: "homestory" | "polar" = "homestory") =>
  mut.withTx((tx) => L.createLink(tx, { purpose, ref, contactId, business }, SYS));

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetFeedbackDb();
  L = await import("@/lib/links");
  mut = await import("@/lib/mutate");
  Q = await import("@/lib/quote");
  M = await import("@/lib/orders-public/measure");
  mw = await import("@/middleware");
  fbRoute = await import("@/app/(public)/f/[token]/send/route");
  measureRoute = await import("@/app/(public)/measure/[token]/submit/route");
  acceptRoute = await import("@/app/(public)/q/[token]/accept/route");
  bookRoute = await import("@/app/(public)/book/send/route");
});
beforeEach(async () => {
  await D().execute(sql`truncate client_links, rate_limits, feedback, tasks, comments, domain_events restart identity cascade`);
});
afterAll(async () => {
  await dbm.closeDb();
});

describe("double submit through one link (P2-1: per-link lock in publicPost)", () => {
  it("/f: three submits at once → all answered as success, one feedback row", async () => {
    const { c, o } = await mkOrder();
    const l = await link("feedback", { type: "order", id: o.id }, c.id);
    const res = await Promise.all([1, 2, 3].map((i) => fbRoute.POST(form(`/f/${l.token}/send`, { rating: "2", text: "холодно" }, `10.9.1.${i}`), tctx(l.token))));
    expect(res.map((r) => r.status)).toEqual([303, 303, 303]);
    expect(await D().select().from(T().feedback)).toHaveLength(1);
  });

  it("/measure: two submits at once → both succeed, one task «Согласовать замер»", async () => {
    const { c, o } = await mkOrder();
    const l = await link("measure", { type: "order", id: o.id }, c.id);
    const slot = M.slotValue(M.slotDays()[0].date, "day");
    const res = await Promise.all([1, 2].map((i) => measureRoute.POST(form(`/measure/${l.token}/submit`, { slot, address: "Рига, Бривибас 1-2" }, `10.9.2.${i}`), tctx(l.token))));
    expect(res.map((r) => r.status)).toEqual([303, 303]);
    const tasks = await D().select().from(T().tasks).where(sql`${T().tasks.refKey} like 'measure_req:%'`);
    expect(tasks).toHaveLength(1);
  });

  it("a link revoked after the token check but before the transaction is a 410 and writes nothing", async () => {
    const { c, o } = await mkOrder();
    const l = await link("feedback", { type: "order", id: o.id }, c.id);
    // Hold the link row: the POST resolves the token, then waits for the lock; meanwhile the link is revoked.
    const holder = mut.withTx(async (tx) => {
      await tx.select().from(T().clientLinks).where(eq(T().clientLinks.id, l.id)).for("update");
      const p = fbRoute.POST(form(`/f/${l.token}/send`, { rating: "5" }, "10.9.3.1"), tctx(l.token));
      await new Promise((r) => setTimeout(r, 300));
      await tx.update(T().clientLinks).set({ revokedAt: new Date() }).where(eq(T().clientLinks.id, l.id));
      return { p }; // not the promise itself: the transaction would wait for the POST that waits for its lock
    });
    const res = await (await holder).p;
    expect(res.status).toBe(410);
    expect(await D().select().from(T().feedback)).toHaveLength(0);
  });

  it("/book: a double tap of a new guest → one contact, one task", async () => {
    const REQ = { service: "Сауна", date: "2026-12-05", part: "evening", guests: "1", name: "Ieva Dubult", phone: "+371 29 444 555", email: "", note: "", consent: "on" };
    const res = await Promise.all([1, 2].map((i) => bookRoute.POST(form("/book/send", REQ, `10.9.4.${i}`))));
    expect(res.map((r) => r.status)).toEqual([303, 303]);
    expect(await D().select().from(T().contacts).where(eq(T().contacts.phone, "+37129444555"))).toHaveLength(1);
    expect(await D().select().from(T().tasks).where(sql`${T().tasks.refKey} like 'book:%'`)).toHaveLength(1);
  });
});

describe("two versions of one order accepted at once (P2-2)", () => {
  it("exactly one accepted, the other gets the clear 409 (no deadlock 500)", async () => {
    for (let round = 0; round < 3; round++) {
      const { o } = await mkOrder();
      const mkQ = async (v: number) => (await D().insert(T().quotes).values({
        orderId: o.id, number: `${o.number}-${v}`, version: v, status: "sent", token: Q.newToken(), sentAt: new Date(), validUntil: "2099-01-01",
        lines: [{ title: "Шторы", qty: 1, unit: "шт", price: 100 * v }], discountPercent: "0", prepayPercent: "50", vat: { mode: "included", rate: 21, showLine: true },
      }).returning())[0];
      const [q1, q2] = [await mkQ(1), await mkQ(2)];
      const [l1, l2] = [await link("quote", { type: "quote", id: q1.id }), await link("quote", { type: "quote", id: q2.id })];
      const res = await Promise.all([[l1, "10.9.5.1"], [l2, "10.9.5.2"]].map(([l, ip]) => {
        const tk = (l as { token: string }).token;
        return acceptRoute.POST(form(`/q/${tk}/accept`, { name: "Анна Берзиня", agree: "on" }, ip as string), tctx(tk));
      }));
      expect(res.map((r) => r.status).sort()).toEqual([303, 409]);
      const qs = await D().select().from(T().quotes).where(eq(T().quotes.orderId, o.id));
      expect(qs.filter((q) => q.status === "accepted")).toHaveLength(1);
    }
  });
});

describe("guessing tokens on GET (P2-3)", () => {
  const get = (path: string, ip: string) => new NextRequest(`https://polar.example.com${path}`, { headers: { "x-forwarded-for": ip } });
  it("after 60 dead tokens from one address the next GET is a 429; another address is not affected", async () => {
    const { c, o } = await mkOrder();
    const ok = await mut.withTx((tx) => L.createLink(tx, { purpose: "order", ref: { type: "order", id: o.id }, contactId: c.id, business: "homestory" }, SYS));
    for (let i = 0; i < 60; i++) expect((await mw.middleware(get(`/o/${L.newLinkToken()}`, "10.9.6.1"))).status).toBe(410);
    const blocked = await mw.middleware(get(`/o/${L.newLinkToken()}`, "10.9.6.1"));
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBeTruthy();
    // same address, even a valid token: the same 429 (nothing to tell apart)
    expect((await mw.middleware(get(`/o/${ok.token}`, "10.9.6.1"))).status).toBe(429);
    expect((await mw.middleware(get(`/o/${ok.token}`, "10.9.6.2"))).status).toBe(200);
    // valid opens are not counted as failures
    for (let i = 0; i < 70; i++) expect((await mw.middleware(get(`/o/${ok.token}`, "10.9.6.3"))).status).toBe(200);
  });
});

describe("views: link previews and browser prefetch are not visits (P2-4)", () => {
  it("Viber preview and Sec-Purpose: prefetch do not count; a normal open does", async () => {
    const { c, o } = await mkOrder();
    const l = await mut.withTx((tx) => L.createLink(tx, { purpose: "order", ref: { type: "order", id: o.id }, contactId: c.id, business: "homestory" }, SYS));
    const views = async () => (await D().select().from(T().clientLinks).where(eq(T().clientLinks.id, l.id)))[0].views;
    reqHeaders.current = new Headers({ "user-agent": "Viber/20.3 (iPhone)" });
    await L.openLinkPage(l.token, "order");
    reqHeaders.current = new Headers({ "user-agent": "Mozilla/5.0 (iPhone)", "sec-purpose": "prefetch;prerender" });
    await L.openLinkPage(l.token, "order");
    expect(await views()).toBe(0);
    reqHeaders.current = new Headers({ "user-agent": "Mozilla/5.0 (iPhone)" });
    await L.openLinkPage(l.token, "order");
    expect(await views()).toBe(1);
  });
});
