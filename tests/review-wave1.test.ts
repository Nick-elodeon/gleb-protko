/**
 * Independent review of wave 1 (docs/council/review-wave1.md): regressions for the fixes made during the review.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { SignJWT } from "jose";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
let cookieValue = "";
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (n: string) => (n === "psa_session" && cookieValue ? { value: cookieValue } : undefined), set() {}, delete() {} }) }));

let dbm: typeof import("@/lib/db");
let auth: typeof import("@/lib/auth");
let mut: typeof import("@/lib/mutate");
let T: typeof import("@/lib/crm/tasks");
const D = () => dbm.db();
const S = () => dbm.schema;
const SECRET = () => new TextEncoder().encode(process.env.AUTH_SECRET ?? "dev-secret-change-me-please-32chars");

type U = typeof import("@/lib/db/schema").users.$inferSelect;
let owner: U, manager: U, master: U;
let contactId: string, orderId: string;

async function mkUser(email: string, over: Partial<typeof dbm.schema.users.$inferInsert> = {}) {
  const [u] = await D().insert(S().users).values({ email, name: over.name ?? email.split("@")[0], passwordHash: await auth.hashPassword("pw-123456"), ...over }).returning();
  return u;
}
async function login(u: U) {
  cookieValue = await new SignJWT({ userId: u.id, role: "x", name: "x", pv: auth.passwordVersion(u.passwordHash) })
    .setProtectedHeader({ alg: "HS256" }).setExpirationTime("1h").sign(SECRET());
}
const P = <T extends Record<string, string>>(o: T) => ({ params: Promise.resolve(o) });
const req = (url: string, method: string, body?: unknown) =>
  new Request(`http://x${url}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const actor = (u: U) => mut.userActor(u.id);

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  auth = await import("@/lib/auth");
  mut = await import("@/lib/mutate");
  T = await import("@/lib/crm/tasks");
  owner = await mkUser("gleb@r", { role: "owner", name: "Глеб", job: "owner" });
  manager = await mkUser("anna@r", { role: "manager", name: "Анна", job: "manager", businesses: ["homestory"] });
  master = await mkUser("igor@r", { role: "staff", name: "Игорь", job: "master", businesses: ["homestory"] });
  const [c] = await D().insert(S().contacts).values({ name: "Ilze", phone: "+37120000098", businesses: ["homestory"] }).returning();
  contactId = c.id;
  const [o] = await D().insert(S().orders).values({ number: 2047, kind: "sewing", contactId, total: "920.00", assigneeId: master.id }).returning();
  orderId = o.id;
  await mut.withTx((tx) => mut.mutate(tx, { entityType: "order", entityId: orderId, actor: actor(owner), changes: { total: ["920.00", "880.00"], stage: ["new", "measure"] } }));
  await mut.withTx((tx) => mut.mutate(tx, { entityType: "order", entityId: orderId, actor: actor(owner), changes: { paid: ["0.00", "300.00"] } }));
});
afterAll(async () => { await dbm.closeDb(); });

describe("money stays out of the history for people without finance access", () => {
  it("master on his own order sees the stage change but not the amounts; the owner sees both", async () => {
    const feed = await import("@/lib/activity/feed");
    const text = (p: Awaited<ReturnType<typeof feed.activityFeed>>) => JSON.stringify(p.items);
    const mine = await feed.activityFeed(await auth.sessionFromUser(master), { type: "order", id: orderId }, { filter: "changes" });
    expect(text(mine)).toContain("Этап");
    expect(text(mine)).not.toMatch(/Сумма|Оплачено|880|300/);
    const all = await feed.activityFeed(await auth.sessionFromUser(owner), { type: "order", id: orderId }, { filter: "changes" });
    expect(text(all)).toMatch(/Сумма/);
    expect(text(all)).toMatch(/Оплачено/);
  });

  it("a payment card is not readable by staff, even the one who recorded it", async () => {
    const [pay] = await D().insert(S().payments).values({ business: "homestory", amount: "100.00", method: "cash", kind: "payment", contactId, orderId, createdBy: master.id }).returning();
    await login(master);
    const r = await import("@/app/api/entities/[type]/[id]/activity/route");
    expect((await r.GET(req(`/api/entities/payment/${pay.id}/activity`, "GET"), P({ type: "payment", id: pay.id }))).status).toBe(404);
    await login(owner);
    expect((await r.GET(req(`/api/entities/payment/${pay.id}/activity`, "GET"), P({ type: "payment", id: pay.id }))).status).toBe(200);
  });
});

describe("tasks: undo snapshot and task-from-comment respect the rules", () => {
  it("bulk {restore} cannot close a task whose required photo item is empty", async () => {
    const t = await mut.withTx((x) => T.createTask(x, { title: "Фото обязательно", assigneeId: master.id, business: "homestory" }, actor(owner)));
    await mut.withTx((x) => T.addChecklistItem(x, t.id, { text: "Фото после", valueType: "photo", required: true }, actor(owner)));
    await login(master);
    const { POST } = await import("@/app/api/tasks/bulk/route");
    const res = await POST(req("/api/tasks/bulk", "POST", { restore: [{ id: t.id, assigneeId: master.id, dueAt: null, status: "done", labels: [], archivedAt: null }] }));
    const body = await res.json();
    expect(body.done).toBe(0);
    expect(body.failed[0].error).toMatch(/обязательный пункт/);
    const [row] = await D().select().from(S().tasks).where(eq(S().tasks.id, t.id));
    expect(row.status).toBe("todo");
  });

  it("a master cannot turn a comment on a client card into his task (text would leak)", async () => {
    const [cm] = await D().insert(S().comments).values({ entityType: "contact", entityId: contactId, authorId: owner.id, body: "Клиентка просила скидку 15%" }).returning();
    await login(master);
    const { POST } = await import("@/app/api/tasks/route");
    expect((await POST(req("/api/tasks", "POST", { sourceCommentId: cm.id }))).status).toBe(404);
    await login(manager);
    expect((await POST(req("/api/tasks", "POST", { sourceCommentId: cm.id }))).status).toBe(200);
  });

  it("quick add does not resolve client names for staff", async () => {
    await login(master);
    const { POST } = await import("@/app/api/quickadd/parse/route");
    const r = await (await POST(req("/api/quickadd/parse", "POST", { text: "Позвонить #Ilze завтра" }))).json();
    expect(r.contactId).toBeUndefined();
  });
});

describe("profile", () => {
  it("PATCH /api/me with only unknown keys (role) is a no-op, not a 500", async () => {
    await login(master);
    const { PATCH } = await import("@/app/api/me/route");
    const res = await PATCH(req("/api/me", "PATCH", { role: "owner" }));
    expect(res.status).toBe(200);
    const [u] = await D().select().from(S().users).where(eq(S().users.id, master.id));
    expect(u.role).toBe("staff");
  });
});
