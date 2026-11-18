/**
 * M0-1 (MARKETING-PLAN A.0-2/A.0-3): raw materials are private. Uploads go to `pool/…` (private, C2, sha256, preview,
 * EXIF shooting date read before stripping), `/api/files` never serves them, `/api/pool/[id]/(thumb|preview|original)`
 * needs a session and pool.read on the material's business; originals with people are audited, viewers do not get them.
 * Old public library files keep working through /api/files.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { SignJWT } from "jose";
import sharp from "sharp";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { ingestAsset: "ingest-asset" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
let cookieValue = "";
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (n: string) => (n === "psa_session" && cookieValue ? { value: cookieValue } : undefined), set() {}, delete() {} }) }));

let dbm: typeof import("@/lib/db");
let auth: typeof import("@/lib/auth");
let assets: typeof import("@/lib/assets");
const D = () => dbm.db();
const S = () => dbm.schema;
const SECRET = () => new TextEncoder().encode(process.env.AUTH_SECRET ?? "dev-secret-change-me-please-32chars");
type U = typeof import("@/lib/db/schema").users.$inferSelect;
let owner: U, polarMgr: U, hsMgr: U, smm: U, master: U, viewer: U;
let photoWithExif: Buffer;

async function mkUser(email: string, over: Partial<typeof dbm.schema.users.$inferInsert> = {}) {
  const [u] = await D().insert(S().users).values({ email, name: email.split("@")[0], passwordHash: await auth.hashPassword("pw-123456"), ...over }).returning();
  return u;
}
async function login(u: U | null) {
  cookieValue = u ? await new SignJWT({ userId: u.id, role: "x", name: "x", pv: auth.passwordVersion(u.passwordHash) }).setProtectedHeader({ alg: "HS256" }).setExpirationTime("1h").sign(SECRET()) : "";
}
const P = <T extends Record<string, string>>(o: T) => ({ params: Promise.resolve(o) });
async function poolGet(id: string, variant: string) {
  const r = await import("@/app/api/pool/[id]/[variant]/route");
  return r.GET(new Request(`http://x/api/pool/${id}/${variant}`), P({ id, variant }));
}
async function filesGet(key: string) {
  const r = await import("@/app/api/files/[...key]/route");
  return r.GET(new Request(`http://x/api/files/${key}`), { params: Promise.resolve({ key: key.split("/") }) });
}

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  auth = await import("@/lib/auth");
  assets = await import("@/lib/assets");
  owner = await mkUser("o@t", { role: "owner", job: "owner" });
  polarMgr = await mkUser("p@t", { role: "manager", businesses: ["polar"] });
  hsMgr = await mkUser("h@t", { role: "manager", businesses: ["homestory"] });
  smm = await mkUser("s@t", { role: "staff", job: "smm", businesses: ["polar"] });
  master = await mkUser("m@t", { role: "staff", job: "master", businesses: ["polar", "homestory"] });
  viewer = await mkUser("v@t", { role: "viewer" });
  photoWithExif = await sharp({ create: { width: 1200, height: 900, channels: 3, background: { r: 30, g: 90, b: 160 } } }).jpeg()
    .withExif({ IFD0: { Make: "TestCam" }, IFD2: { DateTimeOriginal: "2026:11:03 09:15:30", OffsetTimeOriginal: "+02:00" } } as never).toBuffer();
});
afterAll(async () => { await dbm.closeDb(); });

describe("ingestBuffer → private pool material", () => {
  it("pool/ key, private, C2, sha256, preview, material row; EXIF date read before stripping", async () => {
    const a = await assets.ingestBuffer({ buf: photoWithExif, mime: "image/jpeg", name: "IMG_1.jpg", source: "telegram", userId: owner.id, business: "polar" });
    expect(a.storageKey).toMatch(/^pool\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.jpg$/);
    expect(a.visibility).toBe("private");
    expect(a.dataClass).toBe("C2");
    expect(a.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(a.thumbKey).toBe(a.storageKey.replace(/\.jpg$/, ".t.jpg"));
    const [m] = await D().select().from(S().materialItems).where(eq(S().materialItems.id, a.materialId));
    expect(m).toMatchObject({ assetId: a.id, business: "polar", kind: "photo", peopleState: "unknown", aiAllowed: false, state: "inbox", sourceKind: "telegram" });
    expect(m.capturedAt?.toISOString()).toBe("2026-11-03T07:15:30.000Z");
    // The stored file has no EXIF (privacy: GPS etc. stripped), the date survived in the row.
    const { getObject } = await import("@/lib/storage");
    expect((await sharp(await getObject(a.storageKey)).metadata()).exif).toBeUndefined();
    const thumb = await sharp(await getObject(a.thumbKey!)).metadata();
    expect(Math.max(thumb.width!, thumb.height!)).toBeLessThanOrEqual(400);
  });

  it("no EXIF → the Telegram message date; same bytes → same sha256", async () => {
    const plain = await sharp({ create: { width: 50, height: 50, channels: 3, background: "#fff" } }).png().toBuffer();
    const when = new Date("2026-10-01T10:00:00Z");
    const a = await assets.ingestBuffer({ buf: plain, mime: "image/png", name: "x.png", source: "telegram", capturedAt: when });
    const b = await assets.ingestBuffer({ buf: plain, mime: "image/png", name: "x.png" });
    expect(a.sha256).toBe(b.sha256);
    const [m] = await D().select().from(S().materialItems).where(eq(S().materialItems.id, a.materialId));
    expect(m.capturedAt?.toISOString()).toBe(when.toISOString());
    expect(m.business).toBeNull();
  });
});

describe("/api/files never serves the pool; legacy public files keep working", () => {
  it("pool key → 404 even with the exact key; img/ key → 200", async () => {
    const a = await assets.ingestBuffer({ buf: photoWithExif, mime: "image/jpeg", name: "a.jpg", business: "polar" });
    expect((await filesGet(a.storageKey)).status).toBe(404);
    expect((await filesGet(a.thumbKey!)).status).toBe(404);
    const { putObject, newKey } = await import("@/lib/storage");
    const key = newKey("img", "jpg");
    await putObject(key, photoWithExif, "image/jpeg");
    await D().insert(S().assets).values({ kind: "image", storageKey: key, mime: "image/jpeg", visibility: "public" });
    expect((await filesGet(key)).status).toBe(200);
  });
});

describe("/api/pool/[id]/(thumb|preview|original)", () => {
  let polarPeople: Awaited<ReturnType<typeof assets.ingestBuffer>>;
  let hsNone: Awaited<ReturnType<typeof assets.ingestBuffer>>;
  let common: Awaited<ReturnType<typeof assets.ingestBuffer>>;
  beforeAll(async () => {
    polarPeople = await assets.ingestBuffer({ buf: photoWithExif, mime: "image/jpeg", name: "p.jpg", business: "polar" });
    await D().update(S().materialItems).set({ peopleState: "present", peopleSource: "human" }).where(eq(S().materialItems.id, polarPeople.materialId));
    hsNone = await assets.ingestBuffer({ buf: photoWithExif, mime: "image/jpeg", name: "h.jpg", business: "homestory" });
    await D().update(S().materialItems).set({ peopleState: "none", peopleSource: "human" }).where(eq(S().materialItems.id, hsNone.materialId));
    common = await assets.ingestBuffer({ buf: photoWithExif, mime: "image/jpeg", name: "c.jpg", business: null });
  });

  it("without a session: 401 for original, preview and thumb", async () => {
    await login(null);
    for (const v of ["original", "preview", "thumb"]) expect((await poolGet(polarPeople.materialId, v)).status).toBe(401);
  });

  it("owner: thumb (small JPEG, private no-store), preview, original; original with people is audited", async () => {
    await login(owner);
    const t = await poolGet(polarPeople.materialId, "thumb");
    expect(t.status).toBe(200);
    expect(t.headers.get("content-type")).toBe("image/jpeg");
    expect(t.headers.get("cache-control")).toBe("private, no-store");
    const tm = await sharp(Buffer.from(await t.arrayBuffer())).metadata();
    expect(Math.max(tm.width!, tm.height!)).toBeLessThanOrEqual(400);
    expect((await poolGet(polarPeople.materialId, "preview")).status).toBe(200);
    expect((await D().select().from(S().auditLog).where(and(eq(S().auditLog.entityId, polarPeople.materialId), eq(S().auditLog.action, "read_original"))))).toHaveLength(0);
    const o = await poolGet(polarPeople.materialId, "original");
    expect(o.status).toBe(200);
    expect(Buffer.from(await o.arrayBuffer()).length).toBe(polarPeople.bytes);
    const audit = await D().select().from(S().auditLog).where(and(eq(S().auditLog.entityId, polarPeople.materialId), eq(S().auditLog.action, "read_original")));
    expect(audit).toHaveLength(1);
    expect(audit[0].actorId).toBe(owner.id);
    // Without people: no audit row.
    expect((await poolGet(hsNone.materialId, "original")).status).toBe(200);
    expect(await D().select().from(S().auditLog).where(eq(S().auditLog.entityId, hsNone.materialId))).toHaveLength(0);
  });

  it("addressed by the asset id of a post source as well", async () => {
    await login(owner);
    expect((await poolGet(polarPeople.id, "thumb")).status).toBe(200);
  });

  it("business scope: manager of HomeStory does not see Polar (404), sees «Общее»", async () => {
    await login(hsMgr);
    expect((await poolGet(polarPeople.materialId, "thumb")).status).toBe(404);
    expect((await poolGet(polarPeople.materialId, "original")).status).toBe(404);
    expect((await poolGet(hsNone.materialId, "thumb")).status).toBe(200);
    expect((await poolGet(common.materialId, "thumb")).status).toBe(200);
    await login(polarMgr);
    expect((await poolGet(hsNone.materialId, "thumb")).status).toBe(404);
    expect((await poolGet(polarPeople.materialId, "original")).status).toBe(200);
  });

  it("SMM of Polar: yes; master: no; viewer: thumbs, no originals with people", async () => {
    await login(smm);
    expect((await poolGet(polarPeople.materialId, "thumb")).status).toBe(200);
    expect((await poolGet(hsNone.materialId, "thumb")).status).toBe(404);
    await login(master);
    expect((await poolGet(polarPeople.materialId, "thumb")).status).toBe(404);
    await login(viewer);
    // M1-11 (13): a viewer sees only thumbnails of materials with people_state = none
    expect((await poolGet(polarPeople.materialId, "thumb")).status).toBe(403);
    expect((await poolGet(polarPeople.materialId, "preview")).status).toBe(403);
    expect((await poolGet(polarPeople.materialId, "original")).status).toBe(403);
    expect((await poolGet(hsNone.materialId, "thumb")).status).toBe(200);
    expect((await poolGet(common.materialId, "original")).status).toBe(403); // people unknown = C2
    expect((await poolGet(hsNone.materialId, "original")).status).toBe(403); // 13 P2-11 (M1 review): a viewer gets thumbnails only
    expect((await poolGet(hsNone.materialId, "preview")).status).toBe(403);
  });

  it("unknown id, bad variant, deleted material → 404", async () => {
    await login(owner);
    expect((await poolGet("00000000-0000-4000-8000-000000000000", "thumb")).status).toBe(404);
    expect((await poolGet(polarPeople.materialId, "raw")).status).toBe(404);
    expect((await poolGet("../../etc", "thumb")).status).toBe(404);
    await D().update(S().materialItems).set({ deletedAt: new Date() }).where(eq(S().materialItems.id, common.materialId));
    expect((await poolGet(common.materialId, "thumb")).status).toBe(404);
  });

  it("a public library asset is not reachable through /api/pool (only pool/ keys)", async () => {
    await login(owner);
    const [a] = await D().insert(S().assets).values({ kind: "image", storageKey: "img/2026/11/00000000-0000-4000-8000-0000000000aa.jpg", mime: "image/jpeg", visibility: "public" }).returning();
    await D().insert(S().materialItems).values({ kind: "photo", assetId: a.id });
    expect((await poolGet(a.id, "original")).status).toBe(404);
  });
});

describe("upload route: business of the material", () => {
  function form(buf: Buffer, business?: string) {
    const fd = new FormData();
    fd.append("files", new File([new Uint8Array(buf)], "u.jpg", { type: "image/jpeg" }));
    if (business) fd.append("business", business);
    return new Request("http://x/api/assets", { method: "POST", body: fd });
  }
  it("chosen business, single-business default, foreign business refused", async () => {
    const r = await import("@/app/api/assets/route");
    await login(owner);
    const res = await r.POST(form(photoWithExif, "homestory"));
    expect(res.status).toBe(200);
    const j = await res.json() as { assets: { id: string; materialId: string }[] };
    const [m] = await D().select().from(S().materialItems).where(eq(S().materialItems.id, j.assets[0].materialId));
    expect(m.business).toBe("homestory");
    await login(polarMgr);
    const j2 = await (await r.POST(form(photoWithExif))).json() as { assets: { materialId: string }[] };
    const [m2] = await D().select().from(S().materialItems).where(eq(S().materialItems.id, j2.assets[0].materialId));
    expect(m2.business).toBe("polar");
    expect((await r.POST(form(photoWithExif, "homestory"))).status).toBe(403);
  });
});

describe("studio loads previews, not originals", () => {
  it("pool materials of the user's businesses with /api/pool thumbs; legacy public files with /api/files", async () => {
    await login(polarMgr);
    vi.doMock("@/lib/auth/flags", () => ({ loadFeatureFlags: async () => ({}) }));
    const page = (await import("@/app/(app)/content/studio/page")).default;
    const el = await page({ searchParams: Promise.resolve({}) }) as unknown as { props: { children: unknown[] } };
    const studio = (el.props.children as { props: Record<string, unknown> }[]).find((c) => c && typeof c === "object" && "assets" in (c.props ?? {}));
    const list = studio!.props.assets as { id: string; key: string; thumb?: string | null; src?: string }[];
    const pool = list.filter((a) => a.key.startsWith("pool/"));
    expect(pool.length).toBeGreaterThan(0);
    for (const a of pool) {
      expect(a.thumb).toMatch(/^\/api\/pool\/[0-9a-f-]{36}\/thumb$/);
      expect(a.src).not.toContain("/api/files/");
    }
    // Polar manager: no HomeStory materials in the grid.
    const hsIds = (await D().select({ a: S().materialItems.assetId }).from(S().materialItems).where(eq(S().materialItems.business, "homestory"))).map((r) => r.a);
    expect(list.some((a) => hsIds.includes(a.id))).toBe(false);
    const legacy = list.filter((a) => a.key.startsWith("img/"));
    expect(legacy.length).toBeGreaterThan(0);
    for (const a of legacy) expect(a.src).toBe(`/api/files/${a.key}`);
  });
});
