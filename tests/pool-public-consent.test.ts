/** M1-11: the personal consent link /pc/<token> (public zone): page, sign, revoke, versioned text, stale version, one 410 for a bad token. */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { useTestEnv, resetDb } from "./setup-db";
import { mkMaterial } from "./pool-helpers";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set() {}, delete() {} }),
  headers: async () => new Headers({ "user-agent": "Mozilla/5.0", "x-nonce": "test-nonce" }),
}));

let dbm: typeof import("@/lib/db");
let C: typeof import("@/lib/pool/consent");
const D = () => dbm.db();
const S = () => dbm.schema;
const form = (path: string, body: Record<string, string>, ip = "10.0.0.7") =>
  new Request(`https://polar.example.com${path}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": ip, "sec-fetch-site": "same-origin" }, body: new URLSearchParams(body).toString() });
const tctx = (token: string) => ({ params: Promise.resolve({ token }) });
let contactId: string, collectionId: string, materialId: string, token: string;

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  C = await import("@/lib/pool/consent");
  const [c] = await D().insert(S().contacts).values({ name: "Ингрида", business: "polar" } as never).returning();
  contactId = c.id;
  const [col] = await D().insert(S().materialCollections).values({ kind: "shoot", sourceRef: "t:pc", business: "polar" }).returning();
  collectionId = col.id;
  const m = await mkMaterial({ business: "polar", peopleState: "present" });
  materialId = m.id;
  await D().insert(S().materialCollectionItems).values({ collectionId, materialId });
  token = (await C.createConsentLink(collectionId, contactId, { kind: "system" }, "lv")).token;
});
afterAll(async () => { await dbm.closeDb(); });

describe("/pc/<token>", () => {
  it("the page renders in the link's language with the versioned text and an unticked checkbox", async () => {
    const mod = await import("@/app/(public)/pc/[token]/page");
    const el = await mod.default({ params: Promise.resolve({ token }), searchParams: Promise.resolve({}) } as never);
    const text = JSON.stringify(el);
    expect(text).toContain("paid-ads:v1");
    expect(text).not.toMatch(/"checked":true|"defaultChecked":true/);
  });
  it("sign without the tick is refused; with the tick it writes the journal row, the material consent and the audit", async () => {
    const { POST } = await import("@/app/(public)/pc/[token]/sign/route");
    const bad = await POST(form(`/pc/${token}/sign`, { v: "paid-ads:v1", name: "Ингрида Берзиня" }), tctx(token));
    expect(bad.status).toBeGreaterThanOrEqual(400);
    expect((await C.checkMaterials([materialId], "paid_ads"))[0].outcome.ok).toBe(false);
    const ok = await POST(form(`/pc/${token}/sign`, { v: "paid-ads:v1", name: "Ингрида Берзиня", agree: "on" }), tctx(token));
    expect([200, 302, 303]).toContain(ok.status);
    const mc = await D().select().from(S().materialConsents).where(eq(S().materialConsents.materialId, materialId));
    expect(mc).toHaveLength(1);
    expect(mc[0]).toMatchObject({ scope: "photo_paid_ads", basis: "online_checkbox", policyVersion: "paid-ads:v1", contactId });
    const [rec] = await D().select().from(S().consentRecords).where(eq(S().consentRecords.contactId, contactId));
    expect(rec).toMatchObject({ purpose: "photo_paid_ads", status: "granted" });
    expect((await C.checkMaterials([materialId], "paid_ads"))[0].outcome.ok).toBe(true);
    // a second tap changes nothing
    await POST(form(`/pc/${token}/sign`, { v: "paid-ads:v1", name: "Ингрида Берзиня", agree: "on" }, "10.0.0.8"), tctx(token));
    expect(await D().select().from(S().materialConsents).where(eq(S().materialConsents.materialId, materialId))).toHaveLength(1);
  });
  it("a stale text version is refused", async () => {
    const [c2] = await D().insert(S().contacts).values({ name: "Яна", business: "polar" } as never).returning();
    const t2 = (await C.createConsentLink(collectionId, c2.id, { kind: "system" }, "en")).token;
    const { POST } = await import("@/app/(public)/pc/[token]/sign/route");
    const r = await POST(form(`/pc/${t2}/sign`, { v: "paid-ads:v0", name: "Яна Озола", agree: "on" }, "10.0.0.9"), tctx(t2));
    expect(r.status).toBe(409);
  });
  it("revoke: the person withdraws → material on hold, journal «withdrawn»", async () => {
    const { POST } = await import("@/app/(public)/pc/[token]/revoke/route");
    const r = await POST(form(`/pc/${token}/revoke`, { v: "paid-ads:v1" }, "10.0.0.10"), tctx(token));
    expect([200, 302, 303]).toContain(r.status);
    const [m] = await D().select().from(S().materialItems).where(eq(S().materialItems.id, materialId));
    expect(m.state).toBe("hold");
    expect((await C.checkMaterials([materialId], "paid_ads"))[0].outcome.ok).toBe(false);
    const [last] = await D().select().from(S().consentRecords).where(eq(S().consentRecords.contactId, contactId)).orderBy(sql`${S().consentRecords.createdAt} desc, ${S().consentRecords.id} desc`).limit(1);
    expect(last.status).toBe("withdrawn");
  });
  it("an unknown token is 410 like every other bad link", async () => {
    const { POST } = await import("@/app/(public)/pc/[token]/sign/route");
    const r = await POST(form("/pc/nope/sign", { v: "paid-ads:v1", name: "Аа Бб", agree: "on" }, "10.0.0.11"), tctx("x".repeat(43)));
    expect(r.status).toBe(410);
  });
  it("the middleware lets /pc through the public zone (no login redirect)", async () => {
    const mw = await import("@/middleware");
    const res = await mw.middleware(new NextRequest(`https://polar.example.com/pc/${token}`));
    expect(res.headers.get("location")).toBeNull();
  });
});
