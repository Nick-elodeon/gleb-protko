/**
 * Wave 0, package 0A: schema split + migration 0004, tasks.status, entity registry, mutate/emit, can(), notifications,
 * closed files, seeds.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { readFileSync, readdirSync, writeFileSync, mkdirSync, cpSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { and, eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { SignJWT } from "jose";
import { useTestEnv, resetDb, TEST_DB } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
let cookieValue = "";
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (n: string) => (n === "psa_session" && cookieValue ? { value: cookieValue } : undefined), set() {}, delete() {} }) }));

import type { Session } from "@/lib/auth";
import type { Business, Job } from "@/lib/db/schema";

let dbm: typeof import("@/lib/db");
let auth: typeof import("@/lib/auth");
let canm: typeof import("@/lib/auth/can");
let mut: typeof import("@/lib/mutate");
let tasks: typeof import("@/lib/crm/tasks");
let manual: typeof import("@/lib/crm/manual");

const D = () => dbm.db();
const S = () => dbm.schema;
const SECRET = () => new TextEncoder().encode(process.env.AUTH_SECRET ?? "dev-secret-change-me-please-32chars");

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  auth = await import("@/lib/auth");
  canm = await import("@/lib/auth/can");
  mut = await import("@/lib/mutate");
  tasks = await import("@/lib/crm/tasks");
  manual = await import("@/lib/crm/manual");
});
afterAll(async () => { await dbm.closeDb(); });

function sess(role: Session["role"], over: Partial<Session> = {}): Session {
  return {
    userId: over.userId ?? `00000000-0000-4000-8000-00000000000${role.length}`, role, name: role, job: (over.job ?? (role === "owner" ? "owner" : role === "staff" ? "master" : "manager")) as Job,
    businesses: over.businesses ?? (["polar", "homestory"] as Business[]),
    flags: over.flags ?? { finance: role === "owner", health: role === "owner", export: role === "owner", approve: role === "owner" },
    approveLimitCents: over.approveLimitCents ?? null, features: over.features ?? {}, ...over,
  };
}

async function mkUser(email: string, over: Partial<typeof dbm.schema.users.$inferInsert> = {}) {
  const [u] = await D().insert(S().users).values({ email, name: email.split("@")[0], passwordHash: await auth.hashPassword("pw-123456"), ...over }).returning();
  return u;
}
async function login(u: { id: string; passwordHash: string }) {
  cookieValue = await new SignJWT({ userId: u.id, role: "x", name: "x", pv: auth.passwordVersion(u.passwordHash) })
    .setProtectedHeader({ alg: "HS256" }).setExpirationTime("1h").sign(SECRET());
}

// ------------------------------------------------------------------ 0A.1 schema split
describe("schema split", () => {
  it("schema.ts is gone, index re-exports every module; old imports keep working", async () => {
    expect(() => statSync("src/lib/db/schema.ts")).toThrow();
    const idx = readFileSync("src/lib/db/schema/index.ts", "utf8");
    for (const m of ["core", "crm", "tasks", "activity", "engine", "ai", "lab", "content", "finance", "public", "metrics"]) {
      expect(idx).toContain(`export * from "./${m}";`);
    }
    for (const t of ["users", "tasks", "orders", "posts", "payments", "domainEvents", "auditLog", "notifications", "attachments", "comments", "subscriptions", "taskTemplates", "taskChecklistItems"]) {
      expect((S() as Record<string, unknown>)[t], t).toBeTruthy();
    }
  });
  it("migrations 0004_v3_foundation, 0005_wave1 and 0006_wave2 follow 0003", () => {
    const tags = (JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as { entries: { tag: string }[] }).entries.map((e) => e.tag);
    expect(tags.slice(tags.indexOf("0003_quote_vat"), tags.indexOf("0003_quote_vat") + 4)).toEqual(["0003_quote_vat", "0004_v3_foundation", "0005_wave1", "0006_wave2"]);
  });
});

// ------------------------------------------------------------------ 0A.2 migration on existing data
describe("migration 0004 on a database at 0003", () => {
  // unique per run: parallel test runs (other worktrees on the same server) used to race on one fixed name («duplicate database»)
  const dbName = `gp_w0a_migtest_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  const adminUrl = TEST_DB.replace(/\/[^/]+$/, "/postgres");
  const url = TEST_DB.replace(/\/[^/]+$/, `/${dbName}`);
  const tmp = `/tmp/gp-w0a-migrations-${process.pid}`;

  afterAll(async () => {
    rmSync(tmp, { recursive: true, force: true });
    const admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
    await admin.unsafe(`drop database if exists ${dbName} with (force)`).catch(() => undefined);
    await admin.end();
  });

  const counts = async (q: ReturnType<typeof postgres>) => {
    const [r] = await q`select
      (select count(*)::int from tasks where done = false) as open,
      (select count(*)::int from tasks where done = false and due_at < now()) as overdue,
      (select count(*)::int from tasks where done = false and draft is not null) as outbox,
      (select count(*)::int from tasks where done) as closed,
      (select count(*)::int from tasks) as total`;
    return r;
  };

  it("keeps nav/outbox counters, maps done → status, draft → outbox, editor → manager, owner → job owner", async () => {
    const admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
    await admin.unsafe(`drop database if exists ${dbName}`);
    for (let i = 0; ; i++) { // template1 may be busy while another run creates a database at the same moment
      try { await admin.unsafe(`create database ${dbName}`); break; } catch (e) {
        if (i >= 8) throw e;
        await new Promise((r) => setTimeout(r, 250 * (i + 1)));
      }
    }
    await admin.end();
    // Migrations folder truncated to 0003.
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(path.join(tmp, "meta"), { recursive: true });
    for (const f of readdirSync("drizzle")) if (/^000[0-3]_.*\.sql$/.test(f)) cpSync(path.join("drizzle", f), path.join(tmp, f));
    const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8"));
    journal.entries = journal.entries.filter((e: { idx: number }) => e.idx <= 3);
    writeFileSync(path.join(tmp, "meta/_journal.json"), JSON.stringify(journal));

    const q = postgres(url, { max: 1, onnotice: () => {} });
    const d = drizzle(q);
    try {
      await migrate(d, { migrationsFolder: tmp });
      await q`insert into users (email, password_hash, role) values ('o@x', 'h', 'owner'), ('e@x', 'h', 'editor'), ('v@x', 'h', 'viewer')`;
      const past = new Date(Date.now() - 3600_000).toISOString(), future = new Date(Date.now() + 3600_000).toISOString();
      await q`insert into tasks (title, due_at, done, done_at, draft) values
        ('open overdue', ${past}, false, null, null), ('open future', ${future}, false, null, null),
        ('outbox', ${past}, false, null, 'Привет'), ('closed', ${past}, true, now(), null), ('closed outbox', ${past}, true, now(), 'Пока')`;
      const before = await counts(q);

      await migrate(d, { migrationsFolder: "./drizzle" });
      expect(await counts(q)).toEqual(before);
      const rows = await q`select title, status, kind, done, number from tasks order by title`;
      expect(rows.find((r) => r.title === "closed")).toMatchObject({ status: "done", kind: "normal", done: true });
      expect(rows.find((r) => r.title === "outbox")).toMatchObject({ status: "todo", kind: "outbox", done: false });
      expect(rows.find((r) => r.title === "closed outbox")).toMatchObject({ status: "done", kind: "outbox" });
      expect(new Set(rows.map((r) => Number(r.number))).size).toBe(5);
      const users = await q`select email, role::text as role, job, businesses::text[] as businesses, can_finance from users order by email`;
      expect(users).toEqual([
        { email: "e@x", role: "manager", job: "manager", businesses: ["polar", "homestory"], can_finance: true },
        { email: "o@x", role: "owner", job: "owner", businesses: ["polar", "homestory"], can_finance: true },
        { email: "v@x", role: "viewer", job: "manager", businesses: ["polar", "homestory"], can_finance: false },
      ]);
      // done is generated: writing it is refused by Postgres.
      await expect(q`update tasks set done = true`).rejects.toThrow();
    } finally {
      await q.end();
    }
  });
});

// ------------------------------------------------------------------ 0A.3 status / done
describe("tasks.status → done", () => {
  it("no code writes `done` or `done_at` outside setTaskStatus (guard)", () => {
    const files: string[] = [];
    const walk = (dir: string) => { for (const f of readdirSync(dir, { withFileTypes: true })) f.isDirectory() ? walk(path.join(dir, f.name)) : /\.tsx?$/.test(f.name) && files.push(path.join(dir, f.name)); };
    walk("src");
    walk("scripts");
    const bad = files.filter((f) => {
      const src = readFileSync(f, "utf8");
      return /set\(\{\s*done\b/.test(src) || (/(^|[^A-Za-z])doneAt:\s/.test(src) && !f.endsWith(path.join("crm", "tasks.ts")) && !f.includes(`${path.sep}schema${path.sep}`));
    });
    expect(bad).toEqual([]);
  });

  it("setTaskStatus: done_at only when closed, audit row + domain event in the same transaction", async () => {
    const [t] = await D().insert(S().tasks).values({ title: "Позвонить" }).returning();
    expect(t.status).toBe("todo");
    expect(t.done).toBe(false);
    expect(t.number).toBeGreaterThan(0);
    const u = await mkUser("st1@test.local");
    const done = await mut.withTx((tx) => tasks.setTaskStatus(tx, t.id, "done", mut.userActor(u.id)));
    expect(done).toMatchObject({ status: "done", done: true });
    expect(done!.doneAt).toBeInstanceOf(Date);
    const back = await mut.withTx((tx) => tasks.setTaskStatus(tx, t.id, "in_progress", mut.userActor(u.id)));
    expect(back).toMatchObject({ status: "in_progress", done: false, doneAt: null });
    const audit = await D().select().from(S().auditLog).where(and(eq(S().auditLog.entityType, "task"), eq(S().auditLog.entityId, t.id)));
    expect(audit.sort((x, y) => x.id - y.id).map((a) => a.changes.status)).toEqual([["todo", "done"], ["done", "in_progress"]]);
    expect(audit.every((a) => a.actorKind === "user" && a.actorId === u.id && a.action === "status")).toBe(true);
    const ev = (await D().select().from(S().domainEvents).where(eq(S().domainEvents.entityId, t.id))).sort((x, y) => x.id - y.id);
    expect(ev.map((e) => [e.name, e.payload])).toEqual([["task.status_changed", { from: "todo", to: "done" }], ["task.status_changed", { from: "done", to: "in_progress" }]]);
    expect(ev.every((e) => e.dispatchedAt === null)).toBe(true);
  });

  it("a cancelled task is not open and not overdue (nav counters)", async () => {
    const { navCounts } = await import("@/lib/nav-counts");
    const before = await navCounts(["polar", "homestory"]);
    const [t] = await D().insert(S().tasks).values({ title: "Просрочена", dueAt: new Date(Date.now() - 86400_000), business: "polar" }).returning();
    const mid = await navCounts(["polar", "homestory"]);
    expect(mid.overdue).toBe(before.overdue + 1);
    await mut.withTx((tx) => tasks.setTaskStatus(tx, t.id, "cancelled"));
    const after = await navCounts(["polar", "homestory"]);
    expect(after.overdue).toBe(before.overdue);
    expect(after.tasks).toBe(before.tasks);
  });

  it("double claim of a «К отправке» task: one winner, one message", async () => {
    const [c] = await D().insert(S().contacts).values({ name: "Claim", phone: "+37120009999", businesses: ["polar"] }).returning();
    const [t] = await D().insert(S().tasks).values({ title: "Написать", contactId: c.id, business: "polar", draft: "Привет", channel: "whatsapp", kind: "outbox" }).returning();
    const [a, b] = await Promise.all([manual.markTaskSent(t.id), manual.markTaskSent(t.id)]);
    expect([a.duplicate, b.duplicate].sort()).toEqual([false, true]);
    const msgs = await D().select().from(S().messages).where(eq(S().messages.text, "Привет"));
    expect(msgs).toHaveLength(1);
    const [row] = await D().select().from(S().tasks).where(eq(S().tasks.id, t.id));
    expect(row.status).toBe("done");
  });

  it("completeByRefKey closes the open task once; createAutoTask with a draft is kind=outbox", async () => {
    const t = await tasks.createAutoTask({ refKey: "w0:ref:1", title: "Авто", dueAt: null, draft: "Текст" });
    expect(t?.kind).toBe("outbox");
    expect(await tasks.completeByRefKey("w0:ref:1")).toBe(true);
    expect(await tasks.completeByRefKey("w0:ref:1")).toBe(false);
    const [row] = await D().select().from(S().tasks).where(eq(S().tasks.refKey, "w0:ref:1"));
    expect(row).toMatchObject({ status: "done", done: true });
  });

  it("PATCH /api/tasks/[id]: status and legacy done; staff only on own tasks", async () => {
    const route = await import("@/app/api/tasks/[id]/route");
    const mgr = await mkUser("mgr-api@test.local", { role: "manager" });
    const staff = await mkUser("staff-api@test.local", { role: "staff", job: "master", businesses: ["homestory"] });
    const [mine] = await D().insert(S().tasks).values({ title: "Моя", business: "homestory", assigneeId: staff.id }).returning();
    const [other] = await D().insert(S().tasks).values({ title: "Чужая", business: "homestory" }).returning();
    const patch = (id: string, body: unknown) => route.PATCH(new Request("http://x/api", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
    await login(mgr);
    let r = await patch(other.id, { status: "waiting", title: "Чужая (ждёт)" });
    expect(r.status).toBe(200);
    expect((await r.json()).task).toMatchObject({ status: "waiting", title: "Чужая (ждёт)" });
    r = await patch(other.id, { done: true });
    expect((await r.json()).task).toMatchObject({ status: "done", done: true });
    expect((await patch(other.id, { status: "nope" })).status).toBe(400);
    await login(staff);
    expect((await patch(mine.id, { status: "in_progress" })).status).toBe(200);
    expect((await patch(other.id, { status: "todo" })).status).toBe(403);
    const audit = (await D().select().from(S().auditLog).where(eq(S().auditLog.entityId, other.id))).sort((x, y) => x.id - y.id);
    expect(audit.sort((x, y) => x.id - y.id).map((a) => a.action)).toEqual(["update", "status", "status"]);
    expect(audit[0].changes.title).toEqual(["Чужая", "Чужая (ждёт)"]);
    cookieValue = "";
  });
});

// ------------------------------------------------------------------ 0A.5 mutate / emit
describe("mutate() and emit(tx)", () => {
  it("rollback leaves neither audit nor event", async () => {
    const id = "00000000-0000-4000-8000-0000000000aa";
    await expect(mut.withTx(async (tx) => {
      await mut.mutate(tx, { entityType: "order", entityId: id, actor: mut.SYSTEM, changes: { stage: ["new", "measure"] }, event: { name: "order.stage_changed", data: { from: "new", to: "measure" }, business: "homestory" } });
      throw new Error("boom");
    })).rejects.toThrow("boom");
    expect(await D().select().from(S().auditLog).where(eq(S().auditLog.entityId, id))).toHaveLength(0);
    expect(await D().select().from(S().domainEvents).where(eq(S().domainEvents.entityId, id))).toHaveLength(0);
    await mut.withTx((tx) => mut.mutate(tx, { entityType: "order", entityId: id, actor: mut.SYSTEM, changes: { stage: ["new", "measure"] }, event: { name: "order.stage_changed", data: { from: "new", to: "measure" }, business: "homestory" } }));
    expect(await D().select().from(S().auditLog).where(eq(S().auditLog.entityId, id))).toHaveLength(1);
    const [ev] = await D().select().from(S().domainEvents).where(eq(S().domainEvents.entityId, id));
    expect(ev).toMatchObject({ name: "order.stage_changed", business: "homestory", entityType: "order", actorKind: "system", depth: 0, attempts: 0 });
  });

  it("emit dedupes by key; the legacy emit(event, payload) bus still works", async () => {
    const a = await mut.withTx((tx) => mut.emit(tx, "booking.no_show", { data: {}, dedupeKey: "w0:dedupe" }));
    const b = await mut.withTx((tx) => mut.emit(tx, "booking.no_show", { data: {}, dedupeKey: "w0:dedupe" }));
    expect(a).toBeGreaterThan(0);
    expect(b).toBeNull();
    const events = await import("@/lib/crm/events");
    const seen: string[] = [];
    const off = events.on("booking_no_show", (p) => { seen.push(p.bookingId); });
    await events.emit("booking_no_show", { bookingId: "b1" });
    await mut.withTx((tx) => events.emit(tx, "booking.no_show", { data: {}, dedupeKey: "w0:overload" }));
    off();
    expect(seen).toEqual(["b1"]);
    expect(await D().select().from(S().domainEvents).where(eq(S().domainEvents.dedupeKey, "w0:overload"))).toHaveLength(1);
  });

  it("mutate outside a transaction is a type error", () => {
    // @ts-expect-error db() is not a transaction (Tx requires rollback()).
    const bad = () => mut.mutate(D(), { entityType: "task", entityId: "x", actor: mut.SYSTEM, changes: {} });
    expect(typeof bad).toBe("function");
  });

  it("diff() keeps only changed fields", () => {
    const d1 = new Date("2026-01-01T10:00:00Z");
    expect(mut.diff({ a: 1, b: d1, c: "x" }, { a: 1, b: new Date(d1), c: "y" })).toEqual({ c: ["x", "y"] });
  });
});

// ------------------------------------------------------------------ 0A.6 can()
describe("can()", () => {
  const ROLES = ["owner", "manager", "staff", "viewer"] as const;
  /** Expected for a neutral resource of the user's own business, not owned by the user. ✔ / — per SPEC §9.1. */
  const TABLE: Record<string, [boolean, boolean, boolean, boolean]> = {
    "entity.read": [true, true, false, true],
    "entity.write": [true, true, false, false],
    "comment.create": [true, true, false, false],
    "attachment.read": [true, true, false, false],
    "finance.read": [true, false, false, false],
    "finance.write": [true, false, false, false],
    "health.badge.read": [true, true, false, false],
    "health.details.read": [false, false, false, false],
    "approval.decide": [true, false, false, false],
    "rule.level.change": [true, false, false, false],
    "automation.pause": [true, false, false, false],
    "ai.settings": [true, false, false, false],
    "integration.manage": [true, false, false, false],
    "user.manage": [true, false, false, false],
    "role.change": [true, false, false, false],
    "data.export": [true, false, false, false],
    "client.delete": [true, false, false, false],
    "audit.read": [true, true, false, false],
    "content.write": [true, true, false, false],
    "content.publish": [true, false, false, false],
    "content.lesson": [true, false, false, false],
    "content.connect": [true, false, false, false],
    "ads.read": [true, true, false, false],
    "ads.analyze": [true, true, false, false],
    "seo.run": [true, true, false, false],
    "data.manage": [true, false, false, false],
    // wave 6B: close / reopen a month — the owner only
    "finance.close": [true, false, false, false],
    // M0-3 marketing v2 (MARKETING-PLAN §2.4). Default staff here is not an SMM; stepUp actions need a step-up (checked separately below).
    "marketing.view_all": [true, false, false, false],
    "pool.read": [true, true, false, true],
    "pool.write": [true, true, false, false],
    "pool.ai_allow": [false, false, false, false],
    "pool.consent": [true, true, false, false],
    "ads.creative.read": [true, true, false, false],
    "ads.propose": [true, true, false, false],
    "ads.killswitch.set": [true, true, false, false],
    "ads.killswitch.release": [false, false, false, false],
    "ads.protect.configure": [false, false, false, false],
    "ads.binding": [false, false, false, false],
    "kw.write": [true, true, false, false],
    "competitors.run": [true, true, false, false],
    "competitors.read": [true, true, false, false],
    "marketing.assistant.chat": [true, true, false, false],
    "marketing.targets.read": [true, true, false, false],
    "marketing.targets.write": [true, false, false, false],
    // M6: sites (owner), destinations / lifting the outbound pause (owner + step-up), the pause (owner, manager), marking leads (business-scoped)
    "tracking.manage": [true, false, false, false],
    "conversions.manage": [false, false, false, false],
    "conversions.pause": [true, true, false, false],
    "tracking.mark": [true, true, false, false],
    "nav.today": [true, true, true, true],
    "nav.decisions": [false, false, false, false],
    "nav.inbox": [true, true, false, false],
    "nav.tasks": [true, true, true, true],
    "nav.clients": [true, true, false, true],
    "nav.orders": [true, true, true, true],
    "nav.bookings": [true, true, false, true],
    "nav.money": [true, false, false, false],
    "nav.marketing": [true, true, false, true],
    "nav.lab": [true, true, false, true],
    "nav.autopilot": [false, false, false, false],
    "nav.settings": [true, true, true, true],
    "nav.ai": [false, false, false, false],
    "nav.content": [true, false, false, false],
    "nav.ads": [true, false, false, false],
  };

  it("every action has a row in the matrix and in this table (a new action without a row fails)", () => {
    expect(Object.keys(canm.MATRIX).sort()).toEqual([...canm.ACTIONS].sort());
    expect(Object.keys(TABLE).sort()).toEqual([...canm.ACTIONS].sort());
    for (const a of canm.ACTIONS) for (const r of ROLES) expect(canm.MATRIX[a][r], `${a}/${r}`).toBeDefined();
  });

  it("roles × actions", () => {
    const res = { type: "order", business: "homestory" as const, ownerIds: { assigneeId: "someone-else" } };
    for (const [action, expected] of Object.entries(TABLE)) {
      ROLES.forEach((role, i) => expect(canm.can(sess(role), action as never, res), `${action} / ${role}`).toBe(expected[i]));
    }
  });

  it("staff: only own objects; SMM: marketing; master: no inbox/clients", () => {
    const master = sess("staff", { userId: "u-master", job: "master", businesses: ["homestory"] });
    const smm = sess("staff", { userId: "u-smm", job: "smm" });
    expect(canm.can(master, "entity.write", { type: "task", business: "homestory", ownerIds: { assigneeId: "u-master" } })).toBe(true);
    expect(canm.can(master, "entity.write", { type: "task", business: "homestory", ownerIds: { assigneeId: "x" } })).toBe(false);
    expect(canm.can(master, "attachment.read", { type: "order", business: "homestory", ownerIds: { assigneeId: "u-master" } })).toBe(true);
    expect(canm.can(master, "nav.inbox")).toBe(false);
    expect(canm.can(master, "nav.orders")).toBe(true);
    expect(canm.can(master, "nav.bookings")).toBe(false);
    expect(canm.can(smm, "entity.write", { type: "post", business: "polar" })).toBe(true);
    expect(canm.can(smm, "entity.read", { type: "contact", business: "polar" })).toBe(false);
    expect(canm.can(smm, "nav.marketing")).toBe(true);
    // 03-spec §3.2: SMM — Контент и Реклама, но не ИИ; мастер ни того ни другого
    expect(canm.can(smm, "nav.content")).toBe(true);
    expect(canm.can(smm, "nav.ads")).toBe(true);
    expect(canm.can(smm, "nav.ai")).toBe(false);
    expect(canm.can(master, "nav.content")).toBe(false);
    expect(canm.can(smm, "nav.inbox")).toBe(true);
    expect(canm.can(smm, "nav.orders")).toBe(false);
  });

  it("M0-3 marketing rows: SMM, viewer finance, step-up, feature flag, business of the resource", () => {
    const smm = sess("staff", { userId: "u-smm", job: "smm", features: {} });
    const smmCreative = sess("staff", { userId: "u-smm", job: "smm", features: { "ads.smm_creative": true } });
    expect(canm.can(smm, "pool.read")).toBe(true);
    expect(canm.can(smm, "pool.write")).toBe(true);
    expect(canm.can(smm, "kw.write")).toBe(true);
    expect(canm.can(smm, "marketing.assistant.chat")).toBe(true);
    expect(canm.can(smm, "ads.creative.read")).toBe(false);
    expect(canm.can(smmCreative, "ads.creative.read")).toBe(true);
    for (const a of ["ads.propose", "ads.killswitch.set", "competitors.run", "pool.consent", "marketing.view_all", "marketing.targets.read", "ads.read"] as const) expect(canm.can(smm, a), a).toBe(false);
    const viewer = sess("viewer");
    expect(canm.can(viewer, "pool.read")).toBe(true);
    expect(canm.can(viewer, "ads.creative.read")).toBe(false);
    expect(canm.can(sess("viewer", { flags: { finance: true, health: false, export: false, approve: false } }), "ads.creative.read")).toBe(true);
    // step-up gates the owner-only dangerous ones; a manager never gets them
    const owner = sess("owner"), ownerUp = { ...owner, stepUpUntil: Date.now() + 60_000 };
    for (const a of ["pool.ai_allow", "ads.killswitch.release", "ads.protect.configure", "ads.binding"] as const) {
      expect(canm.can(owner, a), `${a} no step-up`).toBe(false);
      expect(canm.can(ownerUp, a), `${a} step-up`).toBe(true);
      expect(canm.can({ ...sess("manager"), stepUpUntil: Date.now() + 60_000 }, a), `${a} manager`).toBe(false);
    }
    // a manager of Polar does not get «Оба» and cannot touch another business's resource
    const polarMgr = sess("manager", { businesses: ["polar"] });
    expect(canm.can(polarMgr, "marketing.view_all")).toBe(false);
    expect(canm.can(polarMgr, "ads.propose", { business: "homestory" })).toBe(false);
    expect(canm.can(polarMgr, "ads.propose", { business: "polar" })).toBe(true);
  });

  it("business restriction, flags, approval limit and author, step-up, features", () => {
    const polarAdmin = sess("manager", { job: "admin", businesses: ["polar"], flags: { finance: false, health: true, export: false, approve: false } });
    expect(canm.can(polarAdmin, "entity.read", { type: "order", business: "homestory" })).toBe(false);
    expect(canm.can(polarAdmin, "entity.read", { type: "booking", business: "polar" })).toBe(true);
    expect(canm.can(polarAdmin, "nav.orders")).toBe(false);
    expect(canm.can(polarAdmin, "nav.bookings")).toBe(true);
    expect(canm.can(polarAdmin, "health.details.read")).toBe(false);
    expect(canm.can({ ...polarAdmin, stepUpUntil: Date.now() + 60_000 }, "health.details.read")).toBe(true);
    const fin = sess("manager", { flags: { finance: true, health: false, export: true, approve: true }, approveLimitCents: 100_000 });
    expect(canm.can(fin, "finance.write")).toBe(true);
    expect(canm.can(fin, "data.export")).toBe(true);
    expect(canm.can(fin, "approval.decide", { amountCents: 90_000, authorId: "other" })).toBe(true);
    expect(canm.can(fin, "approval.decide", { amountCents: 120_000, authorId: "other" })).toBe(false);
    expect(canm.can(fin, "approval.decide", { amountCents: 10, authorId: fin.userId })).toBe(false);
    const own = sess("owner");
    expect(canm.can(own, "approval.decide", { authorId: own.userId })).toBe(false);
    expect(canm.can(sess("manager"), "finance.read", { type: "order", ownerIds: { managerId: sess("manager").userId } })).toBe(true);
    expect(canm.can(sess("owner", { features: { "nav.decisions": true } }), "nav.decisions")).toBe(true);
    expect(canm.can(null, "nav.today")).toBe(false);
    expect(() => canm.can(own, "nav.nope" as never)).toThrow();
    expect(() => canm.assertCan(sess("viewer"), "entity.write")).toThrow("Недостаточно прав");
  });

  it("session from the DB: editor → manager, jobs, businesses, features cached; requireSession('editor') rejects staff", async () => {
    const flags = await import("@/lib/auth/flags");
    const ed = await mkUser("legacy-ed@test.local", { role: "editor" });
    const s = await auth.sessionFromUser(ed);
    expect(s).toMatchObject({ role: "manager", job: "manager", businesses: ["polar", "homestory"] });
    expect(s.features["nav.decisions"]).toBe(true);
    await flags.setFeatureFlag("nav.decisions", true);
    expect((await auth.sessionFromUser(ed)).features["nav.decisions"]).toBe(true);
    await flags.setFeatureFlag("nav.decisions", false);
    const st = await mkUser("staff-req@test.local", { role: "staff", job: "master", businesses: ["homestory"] });
    await login(st);
    await expect(auth.requireSession("editor")).rejects.toMatchObject({ status: 403 });
    expect((await auth.requireSession("staff")).businesses).toEqual(["homestory"]);
    const { getScope, clampScope } = await import("@/lib/scope");
    expect(await getScope()).toBe("homestory"); // single-business user is always in it, whatever the cookie says
    expect(clampScope("polar", ["homestory"])).toBe("homestory");
    expect(clampScope("polar", ["polar", "homestory"])).toBe("polar");
    expect(clampScope("bad", ["polar", "homestory"])).toBe("all");
    cookieValue = "";
  });

  it("scopeQuery: staff list = own tasks only", async () => {
    const st = await mkUser("scope-staff@test.local", { role: "staff", job: "master", businesses: ["homestory"] });
    await D().insert(S().tasks).values([
      { title: "w0-scope mine", business: "homestory", assigneeId: st.id },
      { title: "w0-scope created", business: null, createdBy: st.id },
      { title: "w0-scope other", business: "homestory" },
      { title: "w0-scope polar", business: "polar", assigneeId: st.id },
    ]);
    const s = await auth.sessionFromUser(st);
    const rows = await D().select({ title: S().tasks.title }).from(S().tasks)
      .where(and(sql`${S().tasks.title} like 'w0-scope%'`, canm.scopeQuery(s, "task")));
    expect(rows.map((r) => r.title).sort()).toEqual(["w0-scope created", "w0-scope mine"]);
    expect(canm.scopeQuery(await auth.sessionFromUser(await mkUser("scope-own@test.local", { role: "owner" })), "task")).toBeUndefined();
  });
});

// ------------------------------------------------------------------ 0A.4 entities
describe("entity registry", () => {
  it("href and load for every MVP type; unknown type is an error", async () => {
    const ent = await import("@/lib/entities");
    const [c] = await D().insert(S().contacts).values({ name: "Реестр", businesses: ["homestory"] }).returning();
    const [deal] = await D().insert(S().deals).values({ business: "homestory", contactId: c.id, title: "Шторы", stage: "new" }).returning();
    const [order] = await D().insert(S().orders).values({ number: 77001, kind: "sewing", contactId: c.id }).returning();
    const [quote] = await D().insert(S().quotes).values({ orderId: order.id, number: "Q-W0-1", token: "w0-token-1" }).returning();
    const [booking] = await D().insert(S().bookings).values({ id: "m_w0", startsAt: new Date(), contactId: c.id, origin: "manual" }).returning();
    const [pass] = await D().insert(S().passes).values({ contactId: c.id, title: "10 визитов" }).returning();
    const [payment] = await D().insert(S().payments).values({ business: "homestory", contactId: c.id, orderId: order.id, amount: "12.50" }).returning();
    const [conv] = await D().insert(S().conversations).values({ business: "homestory", channel: "phone", externalId: "w0", contactId: c.id, lastPreview: "Клиент: здравствуйте" }).returning();
    const [post] = await D().insert(S().posts).values({ format: "post", caption: "Пост" }).returning();
    const [camp] = await D().insert(S().campaigns).values({ business: "polar", name: "Весна", channel: "email" }).returning();
    const [asset] = await D().insert(S().assets).values({ kind: "document", storageKey: "att/2026/x.pdf", mime: "application/pdf", originalName: "договор.pdf" }).returning();
    const [task] = await D().insert(S().tasks).values({ title: "Задача реестра" }).returning();
    const cases: [string, string, string, string][] = [
      ["task", task.id, `/tasks/${task.number}`, "Задача реестра"],
      ["contact", c.id, `/crm/contacts/${c.id}`, "Реестр"],
      ["deal", deal.id, `/crm/deals/${deal.id}`, "Шторы"],
      ["order", order.id, `/orders/${order.id}`, "Заказ №77001"],
      ["quote", quote.id, `/orders/${order.id}/quote`, "КП Q-W0-1"],
      ["booking", booking.id, "/bookings?booking=m_w0", ""],
      ["pass", pass.id, `/bookings/passes?pass=${pass.id}`, "10 визитов"],
      ["payment", payment.id, `/finance?pay=${payment.id}`, ""],
      ["conversation", conv.id, `/inbox/${conv.id}`, "Клиент: здравствуйте"],
      ["post", post.id, `/content/posts/${post.id}`, "Пост"],
      ["campaign", camp.id, `/campaigns/${camp.id}`, "Весна"],
      ["asset", asset.id, `/content/studio?asset=${asset.id}`, "договор.pdf"],
    ];
    for (const [type, id, href, title] of cases) {
      const ref = await ent.entityRef(type, id);
      expect(ref, type).not.toBeNull();
      expect(ref!.href, type).toBe(href);
      if (title) expect(ref!.title, type).toBe(title);
      expect(ent.entityDef(type).label.length, type).toBeGreaterThan(0);
      expect(Object.keys(ent.entityDef(type).fields).length, type).toBeGreaterThan(0);
    }
    expect(ent.entityHref("order", order.id)).toBe(`/orders/${order.id}`);
    expect((await ent.entityRef("order", order.id))!.business).toBe("homestory");
    expect(await ent.loadEntity("task", "not-a-uuid")).toBeNull();
    expect(await ent.loadEntity("task", "00000000-0000-4000-8000-000000000000")).toBeNull();
    expect(() => ent.entityHref("spaceship", "1")).toThrow(ent.UnknownEntityType);
    await expect(ent.loadEntity("spaceship", "1")).rejects.toThrow("Неизвестный тип");
    expect(ent.entityTypes().sort()).toEqual([
      "ads_analysis_run", "approval", "asset", "bank_line", "bank_statement", "booking", "campaign", "contact", "content_idea", "conversation", "data_request", "deal", "design_lesson", "expense", "feedback", "invoice",
      "knowledge_entry", "lab_item", "month_close", "order", "pass", "payment", "plan_run", "post", "post_version", "publication_delivery", "quote", "retention_report",
      "seo_audit_run", "social_connection", "task", "trend_card", "video_project",
    ]);
  });
});

// ------------------------------------------------------------------ 0A.7 notify / subscribe
describe("notify() and subscribe()", () => {
  it("dedupe by key per user, the actor is never notified, subscriptions are idempotent", async () => {
    const { notify } = await import("@/lib/notify");
    const { subscribe, subscribersOf } = await import("@/lib/activity/subscriptions");
    const a = await mkUser("n-a@test.local"), b = await mkUser("n-b@test.local");
    const entity = { type: "task", id: "00000000-0000-4000-8000-0000000000bb" };
    const first = await mut.withTx((tx) => notify(tx, { to: [a.id, b.id], kind: "assigned", entity, title: "Вам задача", actorId: b.id, dedupeKey: "assign:1" }));
    const again = await mut.withTx((tx) => notify(tx, { to: [a.id, b.id], kind: "assigned", entity, title: "Вам задача", actorId: b.id, dedupeKey: "assign:1" }));
    expect(first).toHaveLength(1);
    expect(again).toHaveLength(0);
    expect(await D().select().from(S().notifications).where(eq(S().notifications.userId, b.id))).toHaveLength(0);
    await mut.withTx(async (tx) => { await subscribe(tx, a.id, entity, "creator"); await subscribe(tx, a.id, entity, "commented"); await subscribe(tx, b.id, entity, "mentioned"); });
    await D().update(S().subscriptions).set({ muted: true }).where(eq(S().subscriptions.userId, b.id));
    expect(await subscribersOf(entity)).toEqual([a.id]);
  });
});

// ------------------------------------------------------------------ 0A.8 files
describe("closed files", () => {
  const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");
  const PDF = Buffer.from("%PDF-1.7\n%âãÏÓ\n1 0 obj<<>>endobj\n");

  it("validateUpload: magic bytes decide; svg/html refused in any disguise; size limits", async () => {
    const { validateUpload, sniff, LIMIT_FILE } = await import("@/lib/files/validate");
    expect(validateUpload({ buf: PNG, name: "фото.jpg", mime: "image/jpeg" })).toMatchObject({ mime: "image/png", ext: "png", kind: "image", inline: true });
    expect(validateUpload({ buf: PDF, name: "договор.pdf" })).toMatchObject({ mime: "application/pdf", kind: "document", inline: false });
    expect(() => validateUpload({ buf: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"), name: "logo.svg" })).toThrow(/SVG/);
    expect(() => validateUpload({ buf: Buffer.from("<svg onload=alert(1)>"), name: "cat.png", mime: "image/png" })).toThrow(/не поддерживается/);
    expect(() => validateUpload({ buf: Buffer.from("<!doctype html><html><script>x</script>"), name: "readme.txt", mime: "text/plain" })).toThrow(/не поддерживается/);
    expect(() => validateUpload({ buf: Buffer.from("MZ\x90\x00\x03\x00\x00\x00\x04\x00\x00\x00\xff\xff"), name: "invoice.pdf" })).toThrow(/не поддерживается/);
    expect(() => validateUpload({ buf: PDF, name: "x.pdf", mime: "text/html" })).toThrow(/нельзя/);
    expect(() => validateUpload({ buf: PDF, name: "big.pdf", size: LIMIT_FILE + 1 })).toThrow(/больше 25 МБ/);
    expect(() => validateUpload({ buf: Buffer.alloc(0), name: "empty.txt" })).toThrow(/пустой/);
    expect(validateUpload({ buf: Buffer.from("a;b\n1;2\n"), name: "data.csv" }).mime).toBe("text/csv");
    const heic = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypheic"), Buffer.alloc(16)]);
    expect(sniff(heic)).toMatchObject({ kind: "document", mime: "image/heic" });
    const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), Buffer.alloc(16)]);
    expect(validateUpload({ buf: mp4, name: "v.mp4", size: 100 * 1024 * 1024 }).kind).toBe("video");
    expect(sniff(Buffer.concat([Buffer.from("PK\x03\x04"), Buffer.from("....word/document.xml")]))?.ext).toBe("docx");
  });

  it("production refuses STORAGE_DRIVER=local unless explicitly allowed", async () => {
    const { storageStartProblem } = await import("@/lib/storage");
    expect(storageStartProblem({ NODE_ENV: "production", STORAGE_DRIVER: "local" }, false)).toMatch(/S3/);
    expect(storageStartProblem({ NODE_ENV: "production", STORAGE_DRIVER: "local" }, true)).toBeNull();
    expect(storageStartProblem({ NODE_ENV: "production", STORAGE_DRIVER: "s3" }, false)).toBeNull();
    expect(storageStartProblem({ NODE_ENV: "development", STORAGE_DRIVER: "local" }, false)).toBeNull();
  });

  it("/api/files serves only img|vid|aud|out; att/… is 404 even if the file exists", async () => {
    const { putObject } = await import("@/lib/storage");
    const keys = await import("@/lib/files/keys");
    const files = await import("@/app/api/files/[...key]/route");
    const pub = "img/2026/11/0b6f2b8e-1111-4111-8111-111111111111.png";
    const att = keys.attachmentKey("pdf");
    expect(att).toMatch(keys.ATTACHMENT_KEY);
    await putObject(pub, PNG, "image/png");
    await putObject(att, PDF, "application/pdf");
    const get = (k: string) => files.GET(new Request(`http://x/api/files/${k}`), { params: Promise.resolve({ key: k.split("/") }) });
    expect((await get(pub)).status).toBe(200);
    expect((await get(att)).status).toBe(404);
    expect((await get("att/2026/11/0b6f2b8e-1111-4111-8111-111111111111.pdf")).status).toBe(404);
    expect((await get("doc/2026/11/0b6f2b8e-1111-4111-8111-111111111111.pdf")).status).toBe(404);
  });

  it("attachments: stored under att/, private; no session → 401; other business → 404; own → private no-store, attachment", async () => {
    const { storeAttachment, serveAttachment } = await import("@/lib/files/attachments");
    const [c] = await D().insert(S().contacts).values({ name: "Файлы", businesses: ["homestory"] }).returning();
    const [order] = await D().insert(S().orders).values({ number: 77002, kind: "sewing", contactId: c.id }).returning();
    const owner = await mkUser("files-owner@test.local", { role: "owner" });
    const { attachment, asset } = await storeAttachment({ buf: PDF, name: "замер.pdf", mime: "application/pdf", entity: { type: "order", id: order.id }, userId: owner.id, tag: "Замер" });
    expect(asset).toMatchObject({ visibility: "private", kind: "document", dataClass: "C2" });
    expect(asset.storageKey).toMatch(/^att\/\d{4}\//);
    expect(asset.sha256).toHaveLength(64);
    const [ev] = await D().select().from(S().domainEvents).where(eq(S().domainEvents.name, "attachment.added"));
    expect(ev).toMatchObject({ entityType: "order", entityId: order.id, business: "homestory" });

    expect((await serveAttachment(null, attachment.id)).status).toBe(401);
    const polarOnly = await auth.sessionFromUser(await mkUser("files-polar@test.local", { role: "manager", businesses: ["polar"] }));
    expect((await serveAttachment(polarOnly, attachment.id)).status).toBe(404);
    const master = await auth.sessionFromUser(await mkUser("files-master@test.local", { role: "staff", job: "master", businesses: ["homestory"] }));
    expect((await serveAttachment(master, attachment.id)).status).toBe(404);
    const r = await serveAttachment(await auth.sessionFromUser(owner), attachment.id);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("private, no-store");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("content-disposition")).toMatch(/^attachment;/);
    expect(Buffer.from(await r.arrayBuffer()).equals(PDF)).toBe(true);
    await expect(storeAttachment({ buf: Buffer.from("<svg/>"), name: "x.svg", entity: { type: "order", id: order.id }, userId: owner.id })).rejects.toThrow(/SVG/);

    // The route: middleware already demands a JWT for /api/attachments; the handler re-checks.
    const route = await import("@/app/api/attachments/[id]/route");
    cookieValue = "";
    expect((await route.GET(new Request("http://x/api/attachments/1"), { params: Promise.resolve({ id: attachment.id }) })).status).toBe(401);
    const { middleware } = await import("@/middleware");
    const { NextRequest } = await import("next/server");
    expect((await middleware(new NextRequest(`https://polar.example.com/api/attachments/${attachment.id}`))).status).toBe(401);
  });
});

// ------------------------------------------------------------------ 0A.10 seeds
describe("seeds", () => {
  it("6 task templates and 4 demo users, idempotent", async () => {
    const seeds = await import("@/lib/db/seeds");
    expect(await seeds.seedTaskTemplates()).toBe(6);
    expect(await seeds.seedTaskTemplates()).toBe(0);
    const tpl = await D().select().from(S().taskTemplates);
    expect(tpl.map((t) => t.key).sort()).toEqual(["hs.cleaning_intake", "hs.install", "hs.measure", "hs.sewing", "polar.shift_close", "polar.shift_open"]);
    expect(tpl.find((t) => t.key === "hs.sewing")!.subtasks).toHaveLength(4);
    expect(tpl.find((t) => t.key === "polar.shift_open")!.items[0]).toMatchObject({ valueType: "number", metricKey: "water.temp.tub1", min: 4, max: 7 });
    expect(await seeds.seedDemoUsers()).toHaveLength(4);
    expect(await seeds.seedDemoUsers()).toHaveLength(0);
    const users = await D().select().from(S().users).where(sql`${S().users.email} like '%@demo.local'`);
    expect(users.map((u) => [u.job, u.role]).sort()).toEqual([["admin", "manager"], ["manager", "manager"], ["master", "staff"], ["smm", "staff"]]);
  });
});
