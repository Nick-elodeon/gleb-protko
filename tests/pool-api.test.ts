/** M1-6: /api/pool (cursor, filters, server-side scope), item actions with rights, consent routes, viewer sees only people_state=none. */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { SignJWT } from "jose";
import { useTestEnv, resetDb } from "./setup-db";
import { mkMaterial } from "./pool-helpers";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { ingestAsset: "ingest-asset" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
let cookieValue = "";
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (n: string) => (n === "psa_session" && cookieValue ? { value: cookieValue } : undefined), set() {}, delete() {} }) }));

let dbm: typeof import("@/lib/db");
let auth: typeof import("@/lib/auth");
const D = () => dbm.db();
const S = () => dbm.schema;
const SECRET = () => new TextEncoder().encode(process.env.AUTH_SECRET ?? "dev-secret-change-me-please-32chars");
type U = typeof import("@/lib/db/schema").users.$inferSelect;
let owner: U, polarMgr: U, hsMgr: U, smm: U, viewer: U;

async function mkUser(email: string, over: Partial<typeof dbm.schema.users.$inferInsert> = {}) {
  const [u] = await D().insert(S().users).values({ email, name: email.split("@")[0], passwordHash: await auth.hashPassword("pw-123456"), ...over }).returning();
  return u;
}
async function login(u: U | null) {
  cookieValue = u ? await new SignJWT({ userId: u.id, role: "x", name: "x", pv: auth.passwordVersion(u.passwordHash) }).setProtectedHeader({ alg: "HS256" }).setExpirationTime("1h").sign(SECRET()) : "";
}
const list = async (qs = "") => {
  const r = await import("@/app/api/pool/route");
  const res = await r.GET(new Request(`http://x/api/pool?${qs}`));
  return { status: res.status, body: await res.json() as { items: { id: string; business: string | null; consent: { organic: string; paid: string } }[]; nextCursor: string | null; counts?: Record<string, number> } };
};
const patch = async (id: string, body: object) => {
  const r = await import("@/app/api/pool/items/[id]/route");
  const res = await r.PATCH(new Request("http://x", { method: "PATCH", body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
  return { status: res.status, body: await res.json() };
};
let polar: string[] = [], hs: string, common: string, people: string;

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  auth = await import("@/lib/auth");
  owner = await mkUser("o@t", { role: "owner", job: "owner" });
  polarMgr = await mkUser("p@t", { role: "manager", businesses: ["polar"] });
  hsMgr = await mkUser("h@t", { role: "manager", businesses: ["homestory"] });
  smm = await mkUser("s@t", { role: "staff", job: "smm", businesses: ["polar"] });
  viewer = await mkUser("v@t", { role: "viewer", businesses: ["polar"] });
  for (let i = 0; i < 7; i++) polar.push((await mkMaterial({ business: "polar", peopleState: "none", tagsManual: i % 2 ? ["лёд"] : [], note: i === 3 ? "Купель на рассвете" : null })).id);
  hs = (await mkMaterial({ business: "homestory", peopleState: "none" })).id;
  common = (await mkMaterial({ business: null, peopleState: "none" })).id;
  people = (await mkMaterial({ business: "polar", peopleState: "present" })).id;
});
afterAll(async () => { await dbm.closeDb(); });

describe("GET /api/pool", () => {
  it("401 without a session", async () => {
    await login(null);
    expect((await list()).status).toBe(401);
  });
  it("cursor paging: no duplicates, no gaps, stable order", async () => {
    await login(owner);
    const seen: string[] = [];
    let cursor = "", pages = 0;
    do {
      const r = await list(`limit=4&biz=all${cursor ? `&cursor=${cursor}` : ""}`);
      expect(r.status).toBe(200);
      seen.push(...r.body.items.map((i) => i.id));
      cursor = r.body.nextCursor ?? ""; pages++;
    } while (cursor && pages < 10);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.length).toBe(10); // 7 polar + hs + common + people
    expect(pages).toBe(3);
  });
  it("scope is decided by the server: a Polar manager never gets HomeStory, even with ?biz=homestory", async () => {
    await login(polarMgr);
    const a = await list("biz=homestory");
    expect(a.body.items.some((i) => i.id === hs)).toBe(false);
    expect(a.body.items.every((i) => i.business !== "homestory")).toBe(true);
    await login(hsMgr);
    const b = await list("biz=polar&limit=100");
    expect(b.body.items.some((i) => polar.includes(i.id))).toBe(false);
    expect(b.body.items.some((i) => i.id === common)).toBe(true); // «Общее» for everyone with pool.read
  });
  it("filters: business, tag, text, people, kind, unused", async () => {
    await login(owner);
    expect((await list("biz=all&business=homestory")).body.items.map((i) => i.id)).toEqual([hs]);
    expect((await list("biz=all&tag=лёд&limit=100")).body.items).toHaveLength(3);
    expect((await list(`biz=all&q=${encodeURIComponent("купель")}`)).body.items.map((i) => i.id)).toEqual([polar[3]]);
    expect((await list("biz=all&people=present")).body.items.map((i) => i.id)).toEqual([people]);
    expect((await list("biz=all&kind=video")).body.items).toHaveLength(0);
    expect((await list("biz=all&unused=1&limit=100")).body.items).toHaveLength(10);
    expect((await list("biz=all&state=needs_decision")).body.items.map((i) => i.id)).toEqual([people]);
  });
  it("bad filter values are a 400, not a 500", async () => {
    await login(owner);
    expect((await list("state=whatever")).status).toBe(400);
  });
  it("a viewer sees only people_state=none", async () => {
    await login(viewer);
    const r = await list("limit=100");
    expect(r.status).toBe(200);
    expect(r.body.items.some((i) => i.id === people)).toBe(false);
    expect(r.body.items.length).toBeGreaterThan(0);
  });
  it("counts for the tabs on request", async () => {
    await login(owner);
    const r = await list("biz=all&counts=1&limit=1");
    expect(r.body.counts).toMatchObject({ inbox: 10, needs: 1 });
  });
});

describe("PATCH /api/pool/items/[id]", () => {
  it("SMM sets people_state (audited); a viewer cannot; another business is 404", async () => {
    await login(smm);
    const r = await patch(people, { peopleState: "none" });
    expect(r.status).toBe(200);
    const [m] = await D().select().from(S().materialItems).where((await import("drizzle-orm")).eq(S().materialItems.id, people));
    expect(m.peopleState).toBe("none");
    expect(m.peopleSource).toBe("human");
    expect((await D().select().from(S().auditLog)).some((a) => a.entityType === "material" && a.entityId === people)).toBe(true);
    await login(viewer);
    expect((await patch(people, { peopleState: "present" })).status).toBe(403);
    await login(polarMgr);
    expect((await patch(hs, { peopleState: "present" })).status).toBe(404);
  });
  it("rights of a forward: SMM cannot confirm; the manager can, and then the gate opens", async () => {
    const fwd = (await mkMaterial({ business: "polar", peopleState: "none", rights: "third_party", authorKind: "external" })).id;
    await login(smm);
    expect((await patch(fwd, { confirmRights: true })).status).toBe(403);
    await login(polarMgr);
    expect((await patch(fwd, { confirmRights: true })).status).toBe(200);
    const { checkMaterials } = await import("@/lib/pool/consent");
    expect((await checkMaterials([fwd], "organic"))[0].outcome.ok).toBe(true);
    expect((await checkMaterials([fwd], "paid_ads"))[0].outcome.ok).toBe(false);
  });
  it("AI allow: owner only (step-up), never with people, minors or special data", async () => {
    await login(polarMgr);
    expect((await patch(polar[0], { aiAllowed: true })).status).toBe(403);
    await login(owner);
    expect((await patch(polar[0], { aiAllowed: true })).status).toBe(403); // no step-up in the session
    const m = await mkMaterial({ business: "polar", peopleState: "present" });
    const { patchMaterial } = await import("@/lib/pool/actions");
    const stepped = { ...(await auth.getSession())!, stepUpUntil: Date.now() + 60_000 } as never;
    await expect(patchMaterial(stepped, m.id, { aiAllowed: true })).rejects.toThrow(/ИИ/);
    await expect(patchMaterial(stepped, polar[0], { aiAllowed: true })).resolves.toMatchObject({ aiAllowed: true });
  });
});

describe("consent routes", () => {
  it("people-ok and the list «кто не дал согласия» (owner/manager only)", async () => {
    const [col] = await D().insert(S().materialCollections).values({ kind: "shoot", sourceRef: "t:api", business: "polar" }).returning();
    const m = await mkMaterial({ business: "polar", peopleState: "present" });
    await D().insert(S().materialCollectionItems).values({ collectionId: col.id, materialId: m.id });
    const ok = await import("@/app/api/pool/collections/[id]/people-ok/route");
    const cs = await import("@/app/api/pool/collections/[id]/consents/route");
    const P = { params: Promise.resolve({ id: col.id }) };
    await login(smm);
    expect((await ok.POST(new Request("http://x", { method: "POST", body: JSON.stringify({ ok: true }) }), P)).status).toBe(200);
    expect((await cs.GET(new Request("http://x"), P)).status).toBe(403);
    await login(polarMgr);
    expect((await cs.GET(new Request("http://x"), P)).status).toBe(200);
    const [c] = await D().insert(S().contacts).values({ name: "Лаура", business: "polar" } as never).returning();
    const res = await cs.POST(new Request("http://x", { method: "POST", body: JSON.stringify({ contactId: c.id, lang: "lv" }) }), P);
    expect(res.status).toBe(200);
    expect((await res.json()).link.path).toMatch(/^\/pc\//);
    const j = await (await cs.GET(new Request("http://x"), P)).json();
    expect(j.notConsented).toHaveLength(1);
  });
});
