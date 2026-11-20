/** Wave 2 review regressions: close-day takes only the plan's objects; approvals: only deciders touch them; a batch never runs a changed object. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let cd: typeof import("@/lib/today/close-day");
let ap: typeof import("@/lib/approvals");
let mu: typeof import("@/lib/mutate");
let tk: typeof import("@/lib/crm/tasks");
const D = () => dbm.db();
const S = () => dbm.schema;
const NOW = new Date("2030-01-16T18:00:00+02:00");
const at = (hm: string, day = "2030-01-16") => new Date(`${day}T${hm}:00+02:00`);
let n = 0;
const runs: string[] = [];

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  cd = await import("@/lib/today/close-day"); ap = await import("@/lib/approvals"); mu = await import("@/lib/mutate"); tk = await import("@/lib/crm/tasks");
  // `task.stuck` is a kind of the batch white list (03-spec §4.4); unknown kinds are never batched
  ap.registerKind("task.stuck", {
    label: "Тест", primary: "Сделать", group: "Тест",
    version: async (id) => (await D().select({ t: S().tasks.title }).from(S().tasks).where(eq(S().tasks.id, id)))[0]?.t ?? null,
    run: async (a) => { runs.push(a.id); },
  });
});
afterAll(async () => { await D().execute(sql`truncate approvals, users, tasks, notifications, audit_log, domain_events, settings, bookings, payments, contacts restart identity cascade`); await dbm.closeDb(); });
beforeEach(async () => {
  runs.length = 0;
  await D().execute(sql`truncate approvals, users, tasks, task_checklist_items, notifications, audit_log, domain_events, settings, bookings, payments, contacts, activities restart identity cascade`);
  await tk.ensureStarterTemplates();
});

async function user(role: "owner" | "manager" | "staff", job: "owner" | "manager" | "admin" | "master", businesses: ("polar" | "homestory")[] = ["polar", "homestory"], over: Record<string, unknown> = {}) {
  n++;
  const [u] = await D().insert(S().users).values({ email: `u${n}@rv2.local`, name: `${job}${n}`, passwordHash: "x", role, job, businesses, ...over }).returning();
  return { userId: u.id, name: u.name, role: u.role as "owner" | "manager" | "staff", job: u.job };
}

describe("«Закрыть день» берёт только объекты своего плана", () => {
  it("чужая задача, сообщение «К отправке» и запись Polar из дня HomeStory отклоняются, ничего не меняя", async () => {
    const master = await user("staff", "master", ["homestory"]);
    const other = await user("staff", "master", ["homestory"]);
    const [foreign] = await D().insert(S().tasks).values({ title: "Чужая", assigneeId: other.userId, dueAt: at("12:00"), business: "homestory" }).returning();
    await expect(cd.closeDay(master, { business: "homestory", day: "2030-01-16", tasks: [{ id: foreign.id, action: "close", reason: "x" }] }, NOW)).rejects.toThrow(/не из вашего списка/);
    await expect(cd.closeDay(master, { business: "homestory", day: "2030-01-16", outbox: [{ id: foreign.id, action: "sent" }] }, NOW)).rejects.toThrow(/не из вашего списка/);
    expect((await D().select().from(S().tasks).where(eq(S().tasks.id, foreign.id)))[0].status).not.toBe("cancelled");
    const [c] = await D().insert(S().contacts).values({ name: "Гость", phone: "+37122000001", businesses: ["polar"] }).returning();
    const [b] = await D().insert(S().bookings).values({ id: `m_${crypto.randomUUID()}`, startsAt: at("10:00"), endsAt: at("11:00"), serviceTitle: "Купель", serviceKey: "cold", resourceKey: "cold", status: "booked", origin: "manual", contactId: c.id, amount: "0", raw: { payMode: "onsite" } }).returning();
    await expect(cd.closeDay(master, { business: "homestory", day: "2030-01-16", visits: [{ id: b.id, action: "no_show" }] }, NOW)).rejects.toThrow(/только при закрытии дня Polar/);
    expect((await D().select().from(S().bookings).where(eq(S().bookings.id, b.id)))[0].status).toBe("booked");
  });

  it("запись другого дня в закрытии Polar отклоняется", async () => {
    const admin = await user("staff", "admin", ["polar"]);
    const [c] = await D().insert(S().contacts).values({ name: "Гость", phone: "+37122000002", businesses: ["polar"] }).returning();
    const [b] = await D().insert(S().bookings).values({ id: `m_${crypto.randomUUID()}`, startsAt: at("10:00", "2030-01-20"), endsAt: at("11:00", "2030-01-20"), serviceTitle: "Купель", serviceKey: "cold", resourceKey: "cold", status: "booked", origin: "manual", contactId: c.id, amount: "0", raw: { payMode: "onsite" } }).returning();
    await expect(cd.closeDay(admin, { business: "polar", day: "2030-01-16", cashCents: 0, visits: [{ id: b.id, action: "no_show" }] }, NOW)).rejects.toThrow(/не из этого дня/);
  });
});

describe("Апрувы: отложить, передать, переделать — только тот, кто вправе решать", () => {
  it("сотрудник без права утверждения не откладывает и не передаёт чужой запрос; владелец — да", async () => {
    const owner = await user("owner", "owner");
    const mgr = await user("manager", "manager");
    const staff = await user("staff", "master");
    const boss = await user("manager", "manager", ["polar", "homestory"], { canApprove: true, approveLimitCents: 1_000_000 });
    const a = await mu.withTx((tx) => ap.requestApproval(tx, { kind: "task.stuck", entity: null, title: "Т", payload: {}, risk: "low", requestedBy: mgr.userId }));
    await expect(mu.withTx((tx) => ap.snoozeApproval(tx, a.id, "tomorrow", mu.userActor(staff.userId)))).rejects.toThrow(/Нет прав/);
    await expect(mu.withTx((tx) => ap.handOverApproval(tx, a.id, boss.userId, mu.userActor(staff.userId)))).rejects.toThrow(/Нет прав/);
    await expect(mu.withTx((tx) => ap.redoApproval(tx, a.id, mu.userActor(staff.userId)))).rejects.toThrow(/Нет прав/);
    await mu.withTx((tx) => ap.snoozeApproval(tx, a.id, "tomorrow", mu.userActor(owner.userId)));
    // the author may redo their own request
    const r = await mu.withTx((tx) => ap.redoApproval(tx, a.id, mu.userActor(mgr.userId)));
    expect(r.id).not.toBe(a.id);
  });

  it("пакет: объект изменился в окне «Отменить пакет» → не выполняется, ошибка видна в «Сбоях»", async () => {
    await user("owner", "owner");
    const owner2 = await user("owner", "owner");
    const mgr = await user("manager", "manager");
    const [t] = await D().insert(S().tasks).values({ title: "Версия 1" }).returning();
    const created = new Date(NOW.getTime() - 20 * 60_000);
    const a = await mu.withTx((tx) => ap.requestApproval(tx, { kind: "task.stuck", entity: { type: "task", id: t.id }, title: "Т", payload: {}, risk: "low", requestedBy: mgr.userId, now: created }));
    await D().update(S().approvals).set({ createdAt: created }).where(eq(S().approvals.id, a.id));
    const b = await mu.withTx((tx) => ap.batchApprove(tx, [a.id], mu.userActor(owner2.userId), { now: NOW }));
    expect(b.approved).toHaveLength(1);
    await D().update(S().tasks).set({ title: "Версия 2" }).where(eq(S().tasks.id, t.id));
    const r = await ap.sweepApprovals(new Date(NOW.getTime() + 11 * 60_000));
    expect(r.failed).toBe(1);
    expect(runs).toHaveLength(0);
    const [row] = await D().select().from(S().approvals).where(eq(S().approvals.id, a.id));
    expect(row.execError).toMatch(/изменился/);
  });
});
