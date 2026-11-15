/**
 * Wave 1, package 1A «Задачи»: task service (create/update/status/postpone/review/from comment), checklist blocking,
 * templates, list views + scope, bulk + undo, and the HTTP routes. Uses TEST_DATABASE_URL (gp_1a_test).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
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
let owner: U, manager: U, master: U, master2: U, staffOther: U;

async function mkUser(email: string, over: Partial<typeof dbm.schema.users.$inferInsert> = {}) {
  const [u] = await D().insert(S().users).values({ email, name: email.split("@")[0], passwordHash: await auth.hashPassword("pw-123456"), ...over }).returning();
  return u;
}
async function login(u: U) {
  cookieValue = await new SignJWT({ userId: u.id, role: "x", name: "x", pv: auth.passwordVersion(u.passwordHash) })
    .setProtectedHeader({ alg: "HS256" }).setExpirationTime("1h").sign(SECRET());
}
/** Raw insert: other wave-1 packages add contact columns that the migrated test DB does not have yet. */
async function mkContact(name: string): Promise<{ id: string }> {
  const rows = (await D().execute(sql`insert into contacts (name) values (${name}) returning id`)) as unknown as { id: string }[];
  return rows[0];
}
const actor = (u: U) => mut.userActor(u.id);
const tx = <R>(fn: (tx: import("@/lib/mutate").Tx) => Promise<R>) => mut.withTx(fn);
const req = (url: string, method = "GET", body?: unknown) =>
  new Request(`http://x${url}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
async function audits(id: string) {
  return D().select().from(S().auditLog).where(and(eq(S().auditLog.entityType, "task"), eq(S().auditLog.entityId, id))).orderBy(S().auditLog.id);
}

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  // Column of this package, added by the integrator in 0005 (here: like `drizzle-kit push`).
  await D().execute(sql`alter table tasks add column if not exists archived_at timestamptz`);
  auth = await import("@/lib/auth");
  mut = await import("@/lib/mutate");
  T = await import("@/lib/crm/tasks");
  owner = await mkUser("owner@t", { role: "owner", job: "owner", name: "Глеб" });
  manager = await mkUser("anna@t", { role: "manager", job: "manager", name: "Анна" });
  master = await mkUser("igor@t", { role: "staff", job: "master", name: "Игорь" });
  master2 = await mkUser("petr@t", { role: "staff", job: "master", name: "Пётр" });
  staffOther = await mkUser("smm@t", { role: "staff", job: "smm", name: "Лиза" });
});
afterAll(async () => { await dbm.closeDb(); });

describe("1A service: create / update / reassign", () => {
  it("createTask writes audit create, event, subscriptions and notifies the assignee", async () => {
    const t = await tx((x) => T.createTask(x, { title: "  Позвонить Беловой ", assigneeId: master.id, business: "homestory" }, actor(manager)));
    expect(t.title).toBe("Позвонить Беловой");
    expect(t.createdBy).toBe(manager.id);
    expect(t.number).toBeGreaterThan(0);
    const a = await audits(t.id);
    expect(a.map((r) => r.action)).toEqual(["create"]);
    const ev = await D().select().from(S().domainEvents).where(eq(S().domainEvents.entityId, t.id));
    expect(ev.map((e) => e.name)).toContain("task.created");
    const subs = await D().select().from(S().subscriptions).where(eq(S().subscriptions.entityId, t.id));
    expect(subs.map((s) => s.userId).sort()).toEqual([manager.id, master.id].sort());
    const n = await D().select().from(S().notifications).where(and(eq(S().notifications.entityId, t.id), eq(S().notifications.kind, "assigned")));
    expect(n.map((r) => r.userId)).toEqual([master.id]);
  });

  it("reassign (drag on «По людям») audits, emits task.assigned and notifies the new assignee", async () => {
    const t = await tx((x) => T.createTask(x, { title: "Карниз", assigneeId: master.id }, actor(manager)));
    await tx((x) => T.updateTask(x, t.id, { assigneeId: master2.id }, actor(manager)));
    const a = await audits(t.id);
    expect(a.at(-1)!.changes).toEqual({ assigneeId: [master.id, master2.id] });
    const ev = await D().select().from(S().domainEvents).where(and(eq(S().domainEvents.entityId, t.id), eq(S().domainEvents.name, "task.assigned")));
    expect(ev).toHaveLength(1);
    const n = await D().select().from(S().notifications).where(and(eq(S().notifications.entityId, t.id), eq(S().notifications.userId, master2.id)));
    expect(n).toHaveLength(1);
  });

  it("update with the same values writes nothing; subtasks are one level only", async () => {
    const t = await tx((x) => T.createTask(x, { title: "A" }, actor(manager)));
    await tx((x) => T.updateTask(x, t.id, { title: "A" }, actor(manager)));
    expect(await audits(t.id)).toHaveLength(1);
    const sub = await tx((x) => T.createTask(x, { title: "B", parentId: t.id }, actor(manager)));
    await expect(tx((x) => T.createTask(x, { title: "C", parentId: sub.id }, actor(manager)))).rejects.toThrow(/одного уровня/);
  });

  it("postponeTask: tomorrow inside the window, +week from the due date", async () => {
    const due = new Date(Date.now() + 3 * 86400_000);
    const t = await tx((x) => T.createTask(x, { title: "P", dueAt: due }, actor(manager)));
    const w = await tx((x) => T.postponeTask(x, t.id, "week", actor(manager)));
    expect(Math.round((w.dueAt!.getTime() - due.getTime()) / 3600_000)).toBeGreaterThanOrEqual(167);
    const tm = await tx((x) => T.postponeTask(x, t.id, "tomorrow", actor(manager)));
    expect(tm.dueAt!.getTime()).toBeGreaterThan(Date.now());
  });
});

describe("1A.5 checklist", () => {
  it("required items block «Готово» with the item id; automation is not blocked", async () => {
    const t = await tx((x) => T.createTask(x, { title: "Монтаж", assigneeId: master.id }, actor(manager)));
    const ok = await tx((x) => T.addChecklistItem(x, t.id, { text: "Позвонить" }, actor(master)));
    const req1 = await tx((x) => T.addChecklistItem(x, t.id, { text: "Фото после", valueType: "photo", required: true }, actor(manager)));
    expect(T.firstBlocker([{ id: "1", text: "x", required: true, done: false }])?.id).toBe("1");
    const err = await tx((x) => T.setTaskStatus(x, t.id, "done", actor(master))).catch((e) => e);
    expect(err.httpStatus).toBe(409);
    expect(err.extra).toMatchObject({ reason: "checklist", checklistItemId: req1.id });
    expect(err.message).toContain("Фото после");
    // photo item cannot be ticked by hand…
    await expect(tx((x) => T.updateChecklistItem(x, req1.id, { done: true }, actor(master)))).rejects.toThrow(/вложением/);
    // …it is done by an attachment pointing to it (1B contract checklist_item_id)
    await D().insert(S().attachments).values({ assetId: randomUUID(), entityType: "task", entityId: t.id, checklistItemId: req1.id, createdBy: master.id });
    await tx((x) => T.updateChecklistItem(x, ok.id, { done: true }, actor(master)));
    const items = await T.loadChecklist(D(), t.id);
    expect(items.every((i) => i.done)).toBe(true);
    const closed = await tx((x) => T.setTaskStatus(x, t.id, "done", actor(master)));
    expect(closed?.status).toBe("done");
    // automation closes regardless
    const t2 = await tx((x) => T.createTask(x, { title: "Авто" }, mut.SYSTEM));
    await tx((x) => T.addChecklistItem(x, t2.id, { text: "обяз.", required: true }, mut.SYSTEM));
    expect((await tx((x) => T.setTaskStatus(x, t2.id, "done", mut.SYSTEM)))?.status).toBe("done");
  });

  it("number out of min..max is flagged and emits checklist.out_of_range", async () => {
    const t = await tx((x) => T.createTask(x, { title: "Смена", business: "polar" }, actor(manager)));
    const it1 = await tx((x) => T.addChecklistItem(x, t.id, { text: "t воды", valueType: "number", min: 4, max: 7, metricKey: "water.temp.tub1" }, actor(manager)));
    await tx((x) => T.updateChecklistItem(x, it1.id, { value: "9,5" }, actor(manager)));
    const [v] = await T.loadChecklist(D(), t.id);
    expect(v.value).toBe(9.5);
    expect(v.outOfRange).toBe(true);
    expect(v.done).toBe(true);
    const ev = await D().select().from(S().domainEvents).where(and(eq(S().domainEvents.entityId, t.id), eq(S().domainEvents.name, "checklist.out_of_range")));
    expect(ev[0].payload).toMatchObject({ metricKey: "water.temp.tub1", value: 9.5 });
    await expect(tx((x) => T.updateChecklistItem(x, it1.id, { value: "abc" }, actor(manager)))).rejects.toThrow(/число/);
  });

  it("an open subtask blocks closing the parent", async () => {
    const p = await tx((x) => T.createTask(x, { title: "Родитель" }, actor(manager)));
    const c = await tx((x) => T.createTask(x, { title: "Дочь", parentId: p.id }, actor(manager)));
    await expect(tx((x) => T.setTaskStatus(x, p.id, "done", actor(manager)))).rejects.toThrow(/подзадача/);
    await tx((x) => T.setTaskStatus(x, c.id, "done", actor(manager)));
    expect((await tx((x) => T.setTaskStatus(x, p.id, "done", actor(manager))))?.status).toBe("done");
  });
});

describe("1A.6 templates", () => {
  it("hs.sewing creates 4 subtasks with assignees by job", async () => {
    await T.ensureStarterTemplates();
    const rows = await D().select().from(S().taskTemplates);
    expect(rows.map((r) => r.key).sort()).toEqual(["hs.cleaning_intake", "hs.install", "hs.measure", "hs.sewing", "polar.shift_close", "polar.shift_open"]);
    const t = await tx((x) => T.createFromTemplate(x, "hs.sewing", { orderId: null }, actor(manager)));
    expect(t.title).toBe("Пошив: полный цикл");
    expect(t.assigneeId).toBe(manager.id);
    const subs = await D().select().from(S().tasks).where(eq(S().tasks.parentId, t.id)).orderBy(S().tasks.createdAt);
    expect(subs.map((s) => s.title)).toEqual(["Раскрой", "Пошив", "ОТК", "Упаковка"]);
    expect(subs[0].assigneeId).toBe(master.id);
    expect(subs[2].assigneeId).toBe(manager.id);
  });

  it("applying hs.measure adds its checklist; «Сделать шаблоном» round-trips", async () => {
    const t = await tx((x) => T.createTask(x, { title: "Замер у Ирины", templateKey: "hs.measure" }, actor(manager)));
    const items = await T.loadChecklist(D(), t.id);
    expect(items).toHaveLength(5);
    expect(items.find((i) => i.valueType === "photo")?.required).toBe(true);
    const tpl = await tx((x) => T.templateFromTask(x, t.id, "my.measure", actor(owner)));
    expect((tpl.items as unknown[]).length).toBe(5);
  });

  it("templates API: list, create, patch, delete", async () => {
    const r = await import("@/app/api/task-templates/route");
    const k = await import("@/app/api/task-templates/[key]/route");
    await login(manager);
    const list = await (await r.GET()).json();
    expect(list.templates.length).toBeGreaterThanOrEqual(6);
    const created = await r.POST(req("/api/task-templates", "POST", { key: "x.test", title: "Тест", items: [{ text: "Пункт", valueType: "number", min: 1 }] }));
    expect(created.status).toBe(200);
    const p = await k.PATCH(req("/x", "PATCH", { title: "Тест 2" }), { params: Promise.resolve({ key: "x.test" }) });
    expect((await p.json()).template.title).toBe("Тест 2");
    expect((await k.DELETE(req("/x", "DELETE"), { params: Promise.resolve({ key: "x.test" }) })).status).toBe(200);
    await login(master);
    expect((await r.POST(req("/api/task-templates", "POST", { key: "x.no", title: "no" }))).status).toBe(403);
  });
});

describe("1A.7 review", () => {
  it("request → creator (not the owner) gets «review_requested»; accept closes; return needs a comment", async () => {
    const t = await tx((x) => T.createTask(x, { title: "Пошить", assigneeId: master.id, needsReview: true }, actor(manager)));
    // «Готово» by the assignee on a review task is blocked
    await expect(tx((x) => T.setTaskStatus(x, t.id, "done", actor(master)))).rejects.toThrow(/проверк/);
    const r1 = await tx((x) => T.requestReview(x, t.id, actor(master)));
    expect(r1.status).toBe("waiting");
    expect(r1.reviewState).toBe("requested");
    const notes = await D().select().from(S().notifications).where(and(eq(S().notifications.entityId, t.id), eq(S().notifications.kind, "review_requested")));
    expect(notes.map((n) => n.userId)).toEqual([manager.id]);
    expect(notes.some((n) => n.userId === owner.id)).toBe(false);
    // the assignee cannot accept their own work
    await expect(tx((x) => T.reviewTask(x, t.id, "accept", actor(master)))).rejects.toThrow(/постановщик/);
    await expect(tx((x) => T.reviewTask(x, t.id, "return", actor(manager), " "))).rejects.toThrow(/исправить/);
    const ret = await tx((x) => T.reviewTask(x, t.id, "return", actor(manager), "Подшить край"));
    expect(ret.status).toBe("in_progress");
    expect(ret.reviewState).toBe("returned");
    const c = await D().select().from(S().comments).where(eq(S().comments.entityId, t.id));
    expect(c[0].body).toContain("Подшить край");
    const [resolved] = await D().select().from(S().notifications).where(and(eq(S().notifications.entityId, t.id), eq(S().notifications.kind, "review_requested")));
    expect(resolved.resolvedAt).not.toBeNull();
    await tx((x) => T.requestReview(x, t.id, actor(master)));
    const acc = await tx((x) => T.reviewTask(x, t.id, "accept", actor(manager)));
    expect(acc.status).toBe("done");
    expect(acc.reviewState).toBe("accepted");
    const done = await D().select().from(S().notifications).where(and(eq(S().notifications.entityId, t.id), eq(S().notifications.kind, "review_done")));
    expect(done.every((n) => n.userId === master.id)).toBe(true);
    const ev = (await D().select().from(S().domainEvents).where(eq(S().domainEvents.entityId, t.id))).map((e) => e.name);
    expect(ev.filter((n) => n === "task.review_requested")).toHaveLength(2);
    expect(ev.filter((n) => n === "task.reviewed")).toHaveLength(2);
  });

  it("a task without a creator is reviewed by owners", async () => {
    const t = await tx((x) => T.createTask(x, { title: "Авто-проверка", assigneeId: master.id, needsReview: true }, mut.SYSTEM));
    await tx((x) => T.requestReview(x, t.id, actor(master)));
    const notes = await D().select().from(S().notifications).where(and(eq(S().notifications.entityId, t.id), eq(S().notifications.kind, "review_requested")));
    expect(notes.map((n) => n.userId)).toEqual([owner.id]);
  });
});

describe("1A.9 from comment", () => {
  it("createTaskFromComment: subject=comment, links from the object, assignee = first mention; the card lists the source", async () => {
    const c = await mkContact("Марина Петрова");
    const src = await tx((x) => T.createTask(x, { title: "Источник", contactId: c.id, business: "homestory" }, actor(manager)));
    const [cm] = await D().insert(S().comments).values({ entityType: "task", entityId: src.id, authorId: manager.id, body: "@Игорь проверь ширину гостиной, у меня 320", mentions: [master.id] }).returning();
    const t = await tx((x) => T.createTaskFromComment(x, cm.id, actor(manager)));
    expect(t.subjectType).toBe("comment");
    expect(t.subjectId).toBe(cm.id);
    expect(t.title).toBe("проверь ширину гостиной, у меня 320");
    expect(t.assigneeId).toBe(master.id);
    expect(t.contactId).toBe(c.id);
    expect(t.business).toBe("homestory");
    const { taskCard } = await import("@/app/api/tasks/_lib");
    const card = await taskCard(await auth.sessionFromUser(manager), t.id);
    expect(card.links.map((l) => l.type)).toEqual(["contact", "comment"]);
    expect(card.source.kind).toBe("comment");
    // via the API (`sourceCommentId`)
    await login(manager);
    const { POST } = await import("@/app/api/tasks/route");
    const res = await (await POST(req("/api/tasks", "POST", { sourceCommentId: cm.id }))).json();
    expect(res.task.subjectId).toBe(cm.id);
    expect(res.task.assigneeId).toBe(master.id);
  });
});

describe("1A.1 lists, scope and HTTP", () => {
  it("views + staff sees only own; 2 000 tasks answered ≤300 ms", async () => {
    const t = S().tasks;
    const now = Date.now();
    const rows = Array.from({ length: 2000 }, (_, i) => ({
      title: `Нагрузка ${i}`, assigneeId: [manager.id, master.id, master2.id, null][i % 4], createdBy: i % 3 ? manager.id : owner.id,
      dueAt: i % 5 ? new Date(now + (i % 20 - 10) * 3600_000) : null, business: (i % 2 ? "polar" : "homestory") as "polar" | "homestory",
    }));
    for (let i = 0; i < rows.length; i += 500) await D().insert(t).values(rows.slice(i, i + 500));
    const { GET } = await import("@/app/api/tasks/route");
    await login(manager);
    for (const view of ["mine", "assigned", "overdue", "open"]) {
      const r = await GET(req(`/api/tasks?view=${view}`));
      expect(r.status).toBe(200);
    }
    const t0 = performance.now();
    const open = await (await GET(req("/api/tasks?view=open"))).json();
    const ms = performance.now() - t0;
    expect(open.total).toBeGreaterThan(1500);
    expect(ms).toBeLessThan(300);
    const mine = await (await GET(req("/api/tasks?view=mine"))).json();
    expect(mine.rows.every((r: { assigneeId: string }) => r.assigneeId === manager.id)).toBe(true);
    const overdue = await (await GET(req("/api/tasks?view=overdue"))).json();
    expect(overdue.rows.every((r: { dueAt: string }) => new Date(r.dueAt).getTime() < Date.now())).toBe(true);
    const filtered = await (await GET(req(`/api/tasks?view=open&assignee=${master2.id}&business=polar`))).json();
    expect(filtered.rows.every((r: { assigneeId: string; business: string }) => r.assigneeId === master2.id && r.business === "polar")).toBe(true);
    await login(master);
    const st = await (await GET(req("/api/tasks?view=open&limit=1000"))).json();
    expect(st.rows.length).toBeGreaterThan(0);
    expect(st.rows.every((r: { assigneeId: string; createdBy: string }) => r.assigneeId === master.id || r.createdBy === master.id)).toBe(true);
  });

  it("card: open by number, edit 5 fields → history has 5 changes; staff cannot edit someone else's task", async () => {
    const t = await tx((x) => T.createTask(x, { title: "Пять полей", assigneeId: manager.id }, actor(manager)));
    const one = await import("@/app/api/tasks/[id]/route");
    await login(manager);
    const card = await (await one.GET(req(`/api/tasks/${t.number}`), ctx(String(t.number)))).json();
    expect(card.task.id).toBe(t.id);
    const edits = [
      { title: "Пять полей — правка" }, { priority: "high" }, { dueAt: new Date(Date.now() + 86400_000).toISOString() },
      { labels: ["замер"] }, { description: "Подробности" },
    ];
    for (const e of edits) expect((await one.PATCH(req("/x", "PATCH", e), ctx(`T-${t.number}`))).status).toBe(200);
    const a = (await audits(t.id)).filter((r) => r.action === "update");
    expect(a).toHaveLength(5);
    expect(a.map((r) => Object.keys(r.changes as object)[0])).toEqual(["title", "priority", "dueAt", "labels", "description"]);
    await login(staffOther);
    expect((await one.PATCH(req("/x", "PATCH", { title: "чужая" }), ctx(t.id))).status).toBe(403);
    expect((await one.GET(req("/x"), ctx(t.id))).status).toBe(404);
  });

  it("status API: blocked «Готово» answers 409 with the checklist item", async () => {
    const t = await tx((x) => T.createTask(x, { title: "Фото", assigneeId: master.id }, actor(manager)));
    const it1 = await tx((x) => T.addChecklistItem(x, t.id, { text: "Фото", valueType: "photo", required: true }, actor(manager)));
    const st = await import("@/app/api/tasks/[id]/status/route");
    await login(master);
    const r = await st.POST(req("/x", "POST", { status: "done" }), ctx(t.id));
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ checklistItemId: it1.id, reason: "checklist" });
  });

  it("quick add API: chips + references", async () => {
    const c = await mkContact("Ирина Белова");
    const { POST } = await import("@/app/api/quickadd/parse/route");
    const tr = await import("@/app/api/tasks/route");
    await login(manager);
    const p = await (await POST(req("/api/quickadd/parse", "POST", { text: "Позвонить #Беловой завтра 15:00 @Игорь !высокий" }))).json();
    expect(p.assigneeId).toBe(master.id);
    expect(p.contactId).toBe(c.id);
    expect(p.priority).toBe("high");
    const r = await (await tr.POST(req("/api/tasks", "POST", { quick: "Позвонить #Беловой завтра 15:00 @Игорь !высокий" }))).json();
    expect(r.task).toMatchObject({ title: "Позвонить", assigneeId: master.id, contactId: c.id, priority: "high" });
    const r2 = await (await tr.POST(req("/api/tasks", "POST", { quick: "Сам себе завтра", skip: ["due"] }))).json();
    expect(r2.task).toMatchObject({ title: "Сам себе завтра", assigneeId: manager.id, dueAt: null });
  });
});

describe("1A.8 bulk + undo", () => {
  it("50 tasks in one action, one audit row per task; restore undoes", async () => {
    const ids: string[] = [];
    await tx(async (x) => { for (let i = 0; i < 50; i++) ids.push((await T.createTask(x, { title: `Bulk ${i}`, assigneeId: manager.id }, actor(manager))).id); });
    const { POST } = await import("@/app/api/tasks/bulk/route");
    await login(manager);
    const due = new Date(Date.now() + 2 * 86400_000).toISOString();
    const r = await (await POST(req("/api/tasks/bulk", "POST", { ids, op: { assigneeId: master2.id, dueAt: due } }))).json();
    expect(r.done).toBe(50);
    expect(r.failed).toEqual([]);
    const a = await D().select({ n: sql<number>`count(*)::int` }).from(S().auditLog)
      .where(and(eq(S().auditLog.entityType, "task"), eq(S().auditLog.action, "update"), sql`${S().auditLog.entityId} in ${ids}`));
    expect(a[0].n).toBe(50);
    const arch = await (await POST(req("/api/tasks/bulk", "POST", { ids: ids.slice(0, 5), op: { archive: true } }))).json();
    expect(arch.done).toBe(5);
    const { listTasks } = T;
    const open = await listTasks({ userId: manager.id, role: "manager", businesses: ["polar", "homestory"] }, { view: "open", ids: ids.slice(0, 5) }, undefined);
    expect(open.rows).toHaveLength(0);
    const u = await (await POST(req("/api/tasks/bulk", "POST", { restore: [...r.before] }))).json();
    expect(u.done).toBe(50);
    const back = await D().select().from(S().tasks).where(sql`${S().tasks.id} in ${ids}`);
    expect(back.every((x) => x.assigneeId === manager.id && x.dueAt === null)).toBe(true);
    const undo = await D().select().from(S().auditLog).where(and(eq(S().auditLog.action, "undo"), eq(S().auditLog.entityId, ids[7])));
    expect(undo).toHaveLength(1);
  });

  it("bulk «Готово» reports the tasks that cannot close and closes the rest", async () => {
    const a = await tx((x) => T.createTask(x, { title: "можно" }, actor(manager)));
    const b = await tx((x) => T.createTask(x, { title: "нельзя" }, actor(manager)));
    await tx((x) => T.addChecklistItem(x, b.id, { text: "обяз.", required: true }, actor(manager)));
    const { POST } = await import("@/app/api/tasks/bulk/route");
    await login(manager);
    const r = await (await POST(req("/api/tasks/bulk", "POST", { ids: [a.id, b.id], op: { status: "done" } }))).json();
    expect(r.done).toBe(1);
    expect(r.failed[0]).toMatchObject({ id: b.id });
  });
});
