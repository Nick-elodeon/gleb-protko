/**
 * Wave 1, package 1B.3: attachments route — upload (multipart), rights, headers, magic bytes, previews, soft delete.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { SignJWT } from "jose";
import sharp from "sharp";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
let cookieValue = "";
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (n: string) => (n === "psa_session" && cookieValue ? { value: cookieValue } : undefined), set() {}, delete() {} }) }));

let dbm: typeof import("@/lib/db");
let auth: typeof import("@/lib/auth");
const D = () => dbm.db();
const S = () => dbm.schema;
const SECRET = () => new TextEncoder().encode(process.env.AUTH_SECRET ?? "dev-secret-change-me-please-32chars");
type U = typeof import("@/lib/db/schema").users.$inferSelect;
let owner: U, polarMgr: U, master: U, viewer: U;
let orderId: string, taskId: string;
let png: Buffer;

async function mkUser(email: string, over: Partial<typeof dbm.schema.users.$inferInsert> = {}) {
  const [u] = await D().insert(S().users).values({ email, name: email.split("@")[0], passwordHash: await auth.hashPassword("pw-123456"), ...over }).returning();
  return u;
}
async function login(u: U | null) {
  cookieValue = u ? await new SignJWT({ userId: u.id, role: "x", name: "x", pv: auth.passwordVersion(u.passwordHash) }).setProtectedHeader({ alg: "HS256" }).setExpirationTime("1h").sign(SECRET()) : "";
}
const P = <T extends Record<string, string>>(o: T) => ({ params: Promise.resolve(o) });
function form(buf: Buffer, name: string, mime: string, extra: Record<string, string> = {}) {
  const fd = new FormData();
  fd.append("file", new File([new Uint8Array(buf)], name, { type: mime }));
  for (const [k, v] of Object.entries(extra)) fd.append(k, v);
  return new Request("http://x/api/entities/order/1/attachments", { method: "POST", body: fd });
}

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  auth = await import("@/lib/auth");
  owner = await mkUser("o@t", { role: "owner", job: "owner" });
  polarMgr = await mkUser("p@t", { role: "manager", businesses: ["polar"] });
  master = await mkUser("m@t", { role: "staff", job: "master", businesses: ["homestory"] });
  viewer = await mkUser("v@t", { role: "viewer" });
  const [c] = await D().insert(S().contacts).values({ name: "Ilze", businesses: ["homestory"] }).returning();
  const [o] = await D().insert(S().orders).values({ number: 2001, kind: "sewing", contactId: c.id }).returning();
  orderId = o.id;
  const [t] = await D().insert(S().tasks).values({ title: "Фото замера", assigneeId: master.id, business: "homestory" }).returning();
  taskId = t.id;
  png = await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 200, g: 120, b: 40 } } }).png().toBuffer();
});
afterAll(async () => { await dbm.closeDb(); });

describe("1B.3 upload", () => {
  it("multipart upload → private att/ object, 320 px preview, tag, audit + event; list with tag counts", async () => {
    const r = await import("@/app/api/entities/[type]/[id]/attachments/route");
    await login(owner);
    const res = await r.POST(form(png, "IMG_2231.png", "image/png", { tag: "Замер", clientKey: "k1" }), P({ type: "order", id: orderId }));
    expect(res.status).toBe(201);
    const { attachment } = await res.json();
    expect(attachment).toMatchObject({ tag: "Замер", mime: "image/png", kind: "image", origin: "files", url: `/api/attachments/${attachment.id}` });
    expect(attachment.thumbUrl).toBe(`/api/attachments/${attachment.id}?thumb=1`);
    // retry with the same clientKey → no duplicate
    const again = await r.POST(form(png, "IMG_2231.png", "image/png", { tag: "Замер", clientKey: "k1" }), P({ type: "order", id: orderId }));
    expect((await again.json()).attachment.id).toBe(attachment.id);
    const [asset] = await D().select().from(S().assets).innerJoin(S().attachments, eq(S().attachments.assetId, S().assets.id)).where(eq(S().attachments.id, attachment.id));
    expect(asset.assets.storageKey).toMatch(/^att\/\d{4}\//);
    expect(asset.assets.thumbKey).toMatch(/^att\/\d{4}\/.+\.jpg$/);
    expect(asset.assets.visibility).toBe("private");
    expect(asset.assets.width).toBe(800);
    const ev = await D().select().from(S().domainEvents).where(eq(S().domainEvents.name, "attachment.added"));
    expect(ev).toHaveLength(1);

    const list = await (await r.GET(new Request("http://x/?preset=order"), P({ type: "order", id: orderId }))).json();
    expect(list.total).toBe(1);
    expect(list.tags.find((t: { tag: string }) => t.tag === "Замер").count).toBe(1);
    expect(list.preset).toEqual(["Замер", "Ткань", "До", "После", "Акт", "Документ"]);
    expect(list.target).toEqual({ label: "Заказ", title: "Заказ №2001" });
  });

  it("magic bytes decide: PNG named .pdf is an image; SVG/HTML refused; HEIC kept as a document (download)", async () => {
    const r = await import("@/app/api/entities/[type]/[id]/attachments/route");
    const g = await import("@/app/api/attachments/[id]/route");
    await login(owner);
    const fake = await (await r.POST(form(png, "scan.pdf", "application/pdf"), P({ type: "order", id: orderId }))).json();
    expect(fake.attachment.mime).toBe("image/png");
    const svg = await r.POST(form(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), "x.svg", "image/svg+xml"), P({ type: "order", id: orderId }));
    expect(svg.status).toBe(422);
    const html = await r.POST(form(Buffer.from("<html><body>hi</body></html>"), "note.txt", "text/plain"), P({ type: "order", id: orderId }));
    expect(html.status).toBe(422);
    const heicBuf = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic"), Buffer.alloc(64, 1)]);
    const heic = await (await r.POST(form(heicBuf, "IMG_1.HEIC", "image/heic"), P({ type: "order", id: orderId }))).json();
    expect(heic.attachment).toMatchObject({ kind: "document", mime: "image/heic", thumbUrl: null });
    const got = await g.GET(new Request(`http://x/api/attachments/${heic.attachment.id}`), P({ id: heic.attachment.id }));
    expect(got.status).toBe(200);
    expect(got.headers.get("content-disposition")).toMatch(/^attachment;/);
    const empty = await r.POST(form(Buffer.alloc(0), "e.txt", "text/plain"), P({ type: "order", id: orderId }));
    expect([400, 422]).toContain(empty.status);
  });

  it("checklist item and comment links are validated; files from a comment show their origin", async () => {
    const r = await import("@/app/api/entities/[type]/[id]/attachments/route");
    await login(owner);
    const bad = await r.POST(form(png, "a.png", "image/png", { checklistItemId: "00000000-0000-4000-8000-000000000001" }), P({ type: "task", id: taskId }));
    expect(bad.status).toBe(422);
    const [it] = await D().insert(S().taskChecklistItems).values({ taskId, text: "Фото окна", valueType: "photo", required: true }).returning();
    const ok = await (await r.POST(form(png, "a.png", "image/png", { checklistItemId: it.id }), P({ type: "task", id: taskId }))).json();
    expect(ok.attachment).toMatchObject({ origin: "checklist", checklistItemId: it.id });
  });
});

describe("1B.3 serving and rights", () => {
  it("no session → 401; another business → 404; viewer cannot read files; headers SPEC §9.3; preview has the same rules", async () => {
    const r = await import("@/app/api/entities/[type]/[id]/attachments/route");
    const g = await import("@/app/api/attachments/[id]/route");
    await login(owner);
    const { attachment } = await (await r.POST(form(png, "p.png", "image/png"), P({ type: "order", id: orderId }))).json();
    const get = (q = "") => g.GET(new Request(`http://x/api/attachments/${attachment.id}${q}`), P({ id: attachment.id }));

    await login(null);
    expect((await get()).status).toBe(401);
    expect((await get("?thumb=1")).status).toBe(401);
    await login(polarMgr);
    expect((await get()).status).toBe(404);
    expect((await get("?thumb=1")).status).toBe(404);
    expect((await r.GET(new Request("http://x"), P({ type: "order", id: orderId }))).status).toBe(404);
    expect((await r.POST(form(png, "p.png", "image/png"), P({ type: "order", id: orderId }))).status).toBe(404);
    await login(viewer);
    expect((await get()).status).toBe(404);
    expect((await r.POST(form(png, "p.png", "image/png"), P({ type: "order", id: orderId }))).status).toBe(403);

    await login(owner);
    const ok = await get();
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("private, no-store");
    expect(ok.headers.get("x-content-type-options")).toBe("nosniff");
    expect(ok.headers.get("content-disposition")).toMatch(/^inline;/);
    expect((await get("?download=1")).headers.get("content-disposition")).toMatch(/^attachment;/);
    const th = await get("?thumb=1");
    expect(th.status).toBe(200);
    expect(th.headers.get("content-type")).toBe("image/jpeg");
    expect(th.headers.get("cache-control")).toBe("private, no-store");
    const meta = await sharp(Buffer.from(await th.arrayBuffer())).metadata();
    expect(meta.width).toBe(320);

    // att/ keys are never served by the public /api/files route
    const [a] = await D().select().from(S().assets).innerJoin(S().attachments, eq(S().attachments.assetId, S().assets.id)).where(eq(S().attachments.id, attachment.id));
    const files = await import("@/app/api/files/[...key]/route");
    const pub = await files.GET(new Request(`http://x/api/files/${a.assets.storageKey}`), { params: Promise.resolve({ key: a.assets.storageKey.split("/") }) });
    expect(pub.status).toBe(404);
  });

  it("staff: only own objects; tag/caption PATCH; soft delete + restore; others' file cannot be deleted by staff", async () => {
    const r = await import("@/app/api/entities/[type]/[id]/attachments/route");
    const g = await import("@/app/api/attachments/[id]/route");
    const rs = await import("@/app/api/attachments/[id]/restore/route");
    await login(master);
    expect((await r.POST(form(png, "x.png", "image/png"), P({ type: "order", id: orderId }))).status).toBe(404);
    const mine = await (await r.POST(form(png, "mine.png", "image/png", { tag: "Фото" }), P({ type: "task", id: taskId }))).json();
    expect(mine.attachment.canDelete).toBe(true);
    const patch = await g.PATCH(new Request("http://x", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ tag: "Документ", label: "Окно в спальне" }) }), P({ id: mine.attachment.id }));
    expect((await patch.json()).attachment).toMatchObject({ tag: "Документ", label: "Окно в спальне" });
    const cv = await g.PATCH(new Request("http://x", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ clientVisible: true }) }), P({ id: mine.attachment.id }));
    expect(cv.status).toBe(422);

    await login(owner);
    const ownerFile = await (await r.POST(form(png, "o.png", "image/png"), P({ type: "task", id: taskId }))).json();
    await login(master);
    expect((await g.DELETE(new Request("http://x", { method: "DELETE" }), P({ id: ownerFile.attachment.id }))).status).toBe(403);

    expect((await g.DELETE(new Request("http://x", { method: "DELETE" }), P({ id: mine.attachment.id }))).status).toBe(200);
    expect((await g.GET(new Request("http://x"), P({ id: mine.attachment.id }))).status).toBe(404);
    const list = await (await r.GET(new Request("http://x"), P({ type: "task", id: taskId }))).json();
    expect(list.items.some((x: { id: string }) => x.id === mine.attachment.id)).toBe(false);
    expect((await rs.POST(new Request("http://x", { method: "POST" }), P({ id: mine.attachment.id }))).status).toBe(200);
    expect((await g.GET(new Request("http://x"), P({ id: mine.attachment.id }))).status).toBe(200);
    const audit = await D().select().from(S().auditLog).where(eq(S().auditLog.entityId, mine.attachment.id));
    expect(audit.map((x) => x.action).sort()).toEqual(["create", "delete", "undo", "update"]);
  });

  it("presign: local storage → direct mode; only video", async () => {
    const pr = await import("@/app/api/attachments/presign/route");
    await login(owner);
    const body = (o: unknown) => new Request("http://x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(o) });
    const v = await pr.POST(body({ type: "order", id: orderId, name: "a.mp4", mime: "video/mp4", size: 80 * 1024 * 1024 }));
    expect(await v.json()).toMatchObject({ mode: "direct" });
    expect((await pr.POST(body({ type: "order", id: orderId, name: "a.pdf", mime: "application/pdf", size: 1000 }))).status).toBe(422);
    expect((await pr.POST(body({ type: "order", id: orderId, name: "a.mp4", mime: "video/mp4", size: 600 * 1024 * 1024 }))).status).toBe(413);
    const { verifyToken } = await import("@/lib/activity/presign");
    expect(verifyToken("x", "att/2026/a.mp4", owner.id, { type: "order", id: orderId })).toBe(false);
  });

  it("comment attachments: uploaded while composing, linked on send, shown inside the comment in the feed", async () => {
    const r = await import("@/app/api/entities/[type]/[id]/attachments/route");
    const c = await import("@/app/api/entities/[type]/[id]/comments/route");
    const f = await import("@/app/api/entities/[type]/[id]/activity/route");
    await login(owner);
    const up = await (await r.POST(form(png, "screen.png", "image/png"), P({ type: "order", id: orderId }))).json();
    const res = await c.POST(new Request("http://x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ body: "", attachmentIds: [up.attachment.id] }) }), P({ type: "order", id: orderId }));
    expect(res.status).toBe(201);
    const page = await (await f.GET(new Request("http://x"), P({ type: "order", id: orderId }))).json();
    const cm = page.items.find((i: { kind: string }) => i.kind === "comment");
    expect(cm.attachments.map((a: { id: string }) => a.id)).toEqual([up.attachment.id]);
    expect(cm.attachments[0].origin).toBe("comment");
    // not duplicated as a separate «file added» row
    expect(page.items.some((i: { kind: string; attachment?: { id: string } }) => i.kind === "attachment" && i.attachment?.id === up.attachment.id)).toBe(false);
  });
});
