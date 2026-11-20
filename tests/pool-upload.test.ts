/** M1 fix: upload from the device into the private pool (studio step 1, /content/pool): photo, video in pieces with resume, rights, duplicates, wrong type, limits. */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { SignJWT } from "jose";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { useTestEnv, resetDb } from "./setup-db";
import { jpeg, jpegSeed } from "./pool-helpers";

useTestEnv();
process.env.POOL_UPLOAD_MAX_VIDEO_MB = "3";
process.env.POOL_UPLOAD_MAX_PHOTO_MB = "1";
process.env.POOL_UPLOAD_TMP_DIR = mkdtempSync(path.join(tmpdir(), "gp-upl-test-"));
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
let video: Buffer;

async function mkUser(email: string, over: Partial<typeof dbm.schema.users.$inferInsert> = {}) {
  const [u] = await D().insert(S().users).values({ email, name: email.split("@")[0], passwordHash: await auth.hashPassword("pw-123456"), ...over }).returning();
  return u;
}
async function login(u: U | null) {
  cookieValue = u ? await new SignJWT({ userId: u.id, role: "x", name: "x", pv: auth.passwordVersion(u.passwordHash) }).setProtectedHeader({ alg: "HS256" }).setExpirationTime("1h").sign(SECRET()) : "";
}
const R = () => import("@/app/api/pool/upload/route");
const post = async (body: object) => { const res = await (await R()).POST(new Request("http://x/api/pool/upload", { method: "POST", body: JSON.stringify(body) })); return { status: res.status, body: await res.json() }; };
const put = async (id: string, offset: number, bytes: Buffer) => {
  const res = await (await R()).PUT(new Request(`http://x/api/pool/upload?id=${id}&offset=${offset}`, { method: "PUT", body: new Uint8Array(bytes) }));
  return { status: res.status, body: await res.json() };
};
/** The whole client flow: start → pieces → finish. */
async function upload(buf: Buffer, name: string, mime: string, business: string, piece = 1 << 20) {
  const s = await post({ action: "start", name, size: buf.length, mime, business });
  if (s.status !== 200) return { stage: "start", ...s };
  for (let o = 0; o < buf.length; o += piece) {
    const p = await put(s.body.uploadId, o, buf.subarray(o, Math.min(buf.length, o + piece)));
    if (p.status !== 200) return { stage: "chunk", ...p };
  }
  return { stage: "finish", ...(await post({ action: "finish", id: s.body.uploadId })) };
}
const tmpLeft = () => readdirSync(process.env.POOL_UPLOAD_TMP_DIR!).filter((n) => n.startsWith("up-")).length;

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  auth = await import("@/lib/auth");
  owner = await mkUser("o@t", { role: "owner", job: "owner" });
  polarMgr = await mkUser("p@t", { role: "manager", businesses: ["polar"] });
  hsMgr = await mkUser("h@t", { role: "manager", businesses: ["homestory"] });
  smm = await mkUser("s@t", { role: "staff", job: "smm", businesses: ["polar"] });
  viewer = await mkUser("v@t", { role: "viewer", businesses: ["polar"] });
  const dir = mkdtempSync(path.join(tmpdir(), "gp-vid-"));
  const f = path.join(dir, "v.mp4");
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=15", "-t", "2", "-pix_fmt", "yuv420p", f]);
  video = readFileSync(f);
  rmSync(dir, { recursive: true, force: true });
});
afterAll(() => { rmSync(process.env.POOL_UPLOAD_TMP_DIR!, { recursive: true, force: true }); });

describe("upload from the device into the pool", () => {
  it("photo: private pool key, own rights, people none (owner 19.11), business set, HEIC-free JPEG re-encoded, preview", async () => {
    await login(polarMgr);
    const r = await upload(await jpeg("#336699", 900, 700), "IMG_1.jpg", "image/jpeg", "polar", 20_000);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: "created", kind: "photo", rights: "own", peopleState: "none" });
    const [m] = await D().select().from(S().materialItems).where(eq(S().materialItems.id, r.body.materialId));
    const [a] = await D().select().from(S().assets).where(eq(S().assets.id, m.assetId!));
    expect(m).toMatchObject({ business: "polar", rights: "own", peopleState: "none", sourceKind: "web", aiAllowed: false, createdBy: polarMgr.id });
    expect(a).toMatchObject({ source: "web", visibility: "private", dataClass: "C2", kind: "image", originalName: "IMG_1.jpg" });
    expect(a.storageKey).toMatch(/^pool\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.jpg$/);
    expect(a.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(a.thumbKey).toMatch(/\.t\.jpg$/);
    expect(existsSync(path.join(process.env.STORAGE_LOCAL_DIR!, a.storageKey))).toBe(true);
    const { aiGateForAsset } = await import("@/lib/pool/gate");
    expect(await aiGateForAsset(a.id)).toMatchObject({ ok: true }); // «без людей» by default + «описывать безлюдные» on by default (owner 19.11)
    expect(tmpLeft()).toBe(0);
  });

  it("video: sent in pieces, stored by key pool/, poster, duration; a lost answer resumes from where the server is (409)", async () => {
    await login(smm);
    const s = await post({ action: "start", name: "clip.mp4", size: video.length, mime: "video/mp4", business: "polar" });
    expect(s.status).toBe(200);
    const half = Math.floor(video.length / 2);
    expect((await put(s.body.uploadId, 0, video.subarray(0, half))).body).toMatchObject({ received: half, done: false });
    // the answer was lost: the client sends the same piece again → 409 with the server's position
    const again = await put(s.body.uploadId, 0, video.subarray(0, half));
    expect(again.status).toBe(409);
    expect(again.body.received).toBe(half);
    // a file finished too early is not stored
    expect((await post({ action: "finish", id: s.body.uploadId })).status).toBe(409);
    expect((await put(s.body.uploadId, half, video.subarray(half))).body).toMatchObject({ received: video.length, done: true });
    const f = await post({ action: "finish", id: s.body.uploadId });
    expect(f.status).toBe(200);
    expect(f.body).toMatchObject({ status: "created", kind: "video" });
    const [m] = await D().select().from(S().materialItems).where(eq(S().materialItems.id, f.body.materialId));
    const [a] = await D().select().from(S().assets).where(eq(S().assets.id, m.assetId!));
    expect(a.storageKey).toMatch(/^pool\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.mp4$/);
    expect(a.bytes).toBe(video.length);
    expect(Number(a.durationSec)).toBeGreaterThan(1);
    expect(a.thumbKey).toBeTruthy();
    expect(readFileSync(path.join(process.env.STORAGE_LOCAL_DIR!, a.storageKey)).equals(video)).toBe(true);
    expect(tmpLeft()).toBe(0);
  });

  it("duplicate: the same bytes again create nothing and point at the existing material", async () => {
    await login(owner);
    const buf = await jpegSeed(3);
    const one = await upload(buf, "a.jpg", "image/jpeg", "homestory");
    const two = await upload(buf, "same-but-renamed.jpeg", "image/jpeg", "polar");
    expect(one.body.status).toBe("created");
    expect(two.body).toMatchObject({ status: "duplicate", materialId: one.body.materialId, assetId: one.body.assetId });
    const rows = await D().select().from(S().assets).where(eq(S().assets.id, one.body.assetId));
    expect(rows).toHaveLength(1);
    expect((await D().select().from(S().materialItems)).filter((m) => m.assetId === one.body.assetId)).toHaveLength(1);
  });

  it("rights and scope: business is required and must be the user's; viewer and anonymous are refused", async () => {
    const buf = await jpegSeed(5);
    await login(polarMgr);
    expect((await post({ action: "start", name: "x.jpg", size: buf.length, mime: "image/jpeg" })).status).toBe(400);
    expect((await post({ action: "start", name: "x.jpg", size: buf.length, mime: "image/jpeg", business: "all" })).status).toBe(400);
    expect((await post({ action: "start", name: "x.jpg", size: buf.length, mime: "image/jpeg", business: "homestory" })).status).toBe(403);
    await login(hsMgr);
    expect((await post({ action: "start", name: "x.jpg", size: buf.length, mime: "image/jpeg", business: "polar" })).status).toBe(403);
    expect((await post({ action: "start", name: "x.jpg", size: buf.length, mime: "image/jpeg", business: "homestory" })).status).toBe(200);
    await login(viewer);
    expect((await post({ action: "start", name: "x.jpg", size: buf.length, mime: "image/jpeg", business: "polar" })).status).toBe(403);
    await login(null);
    expect((await post({ action: "start", name: "x.jpg", size: buf.length, mime: "image/jpeg", business: "polar" })).status).toBe(401);
    // an upload id of another user is not found
    await login(owner);
    const s = await post({ action: "start", name: "x.jpg", size: buf.length, mime: "image/jpeg", business: "polar" });
    await login(smm);
    expect((await put(s.body.uploadId, 0, buf)).status).toBe(404);
    expect((await post({ action: "finish", id: s.body.uploadId })).status).toBe(404);
  });

  it("wrong type: a PDF / ZIP / HTML named .jpg or .mp4, or a photo declared as video, is refused at the first piece and nothing is stored", async () => {
    await login(owner);
    const before = (await D().select().from(S().materialItems)).length;
    const tmpBefore = tmpLeft();
    const pdf = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(2000, 1)]);
    const zip = Buffer.concat([Buffer.from("PK\u0003\u0004"), Buffer.alloc(2000, 2)]);
    const html = Buffer.from("<html><script>alert(1)</script></html>");
    for (const [buf, name, mime] of [[pdf, "a.jpg", "image/jpeg"], [zip, "b.mp4", "video/mp4"], [html, "c.jpg", "image/jpeg"]] as const) {
      const r = await upload(buf, name, mime, "polar");
      expect(r).toMatchObject({ stage: "chunk", status: 415 });
    }
    const mismatch = await upload(await jpegSeed(9), "d.mp4", "video/mp4", "polar");
    expect(mismatch).toMatchObject({ status: 415 });
    expect(JSON.stringify(mismatch.body)).toContain("не совпадает");
    expect((await D().select().from(S().materialItems)).length).toBe(before);
    expect(tmpLeft()).toBe(tmpBefore);
    expect((await post({ action: "start", name: "e.pdf", size: 100, mime: "application/pdf", business: "polar" })).status).toBe(415);
  });

  it("size limits come from the config and are checked before the first byte; more bytes than declared is refused", async () => {
    await login(owner);
    expect((await post({ action: "start", name: "big.jpg", size: 2 * 1024 * 1024, mime: "image/jpeg", business: "polar" })).status).toBe(413);
    expect((await post({ action: "start", name: "big.mp4", size: 4 * 1024 * 1024, mime: "video/mp4", business: "polar" })).status).toBe(413);
    expect((await post({ action: "start", name: "ok.mp4", size: 2 * 1024 * 1024, mime: "video/mp4", business: "polar" })).status).toBe(200);
    const buf = await jpegSeed(11);
    const s = await post({ action: "start", name: "l.jpg", size: buf.length - 10, mime: "image/jpeg", business: "polar" });
    const over = await put(s.body.uploadId, 0, buf);
    expect(over.status).toBe(413);
    expect(await put(s.body.uploadId, 0, buf.subarray(0, buf.length - 10))).toMatchObject({ status: 200 });
  });

  it("abort removes the temp file", async () => {
    await login(owner);
    const s = await post({ action: "start", name: "z.jpg", size: 10, mime: "image/jpeg", business: "polar" });
    const n = tmpLeft();
    expect((await post({ action: "abort", id: s.body.uploadId })).status).toBe(200);
    expect(tmpLeft()).toBe(n - 1);
  });
});
