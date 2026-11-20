import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let dg: typeof import("@/lib/digest");
let own: typeof import("@/lib/today/owner");
let ov: typeof import("@/lib/overview");
let fin: typeof import("@/lib/finance");
let cd: typeof import("@/lib/today/close-day");
let auth: typeof import("@/lib/auth");
let tk: typeof import("@/lib/crm/tasks");
let port: typeof import("@/lib/digest/port");

const D = () => dbm.db();
const S = () => dbm.schema;
const NOW = new Date("2030-01-16T18:00:00+02:00");
const at = (hm: string, day = "2030-01-16") => new Date(`${day}T${hm}:00+02:00`);
let n = 0;

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  dg = await import("@/lib/digest"); own = await import("@/lib/today/owner"); ov = await import("@/lib/overview"); fin = await import("@/lib/finance");
  cd = await import("@/lib/today/close-day"); auth = await import("@/lib/auth"); tk = await import("@/lib/crm/tasks"); port = await import("@/lib/digest/port");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await D().execute(sql`truncate bookings, payments, passes, activities, tasks, task_checklist_items, notifications, domain_events, audit_log, orders, quotes, conversations, deals, contacts, posts, approvals, users restart identity cascade`);
  await tk.ensureStarterTemplates();
});

async function seed() {
  const [owner] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб Протко", passwordHash: "x", role: "owner", job: "owner" }).returning();
  const [anna] = await D().insert(S().users).values({ email: "a@t.l", name: "Анна Иванова", passwordHash: "x", role: "staff", job: "manager" }).returning();
  const [igor] = await D().insert(S().users).values({ email: "i@t.l", name: "Игорь Петров", passwordHash: "x", role: "staff", job: "master" }).returning();
  const mk = async (name: string, lang: "ru" | "lv" = "ru") => (await D().insert(S().contacts).values({ name, phone: `+37122${String(++n).padStart(6, "0")}`, businesses: ["polar", "homestory"], language: lang }).returning())[0];
  const c1 = await mk("Белова"), c2 = await mk("Kalniņš", "lv");
  // деньги
  const pay = (contactId: string, business: "polar" | "homestory", amount: string, paidAt: Date, extra: object = {}) =>
    D().insert(S().payments).values({ business, contactId, amount, method: "card", kind: "payment", paidAt, ...extra });
  await pay(c1.id, "polar", "120.50", at("10:00")); await pay(c1.id, "homestory", "340.00", at("11:00")); await pay(c2.id, "homestory", "-40.00", at("12:00"), { kind: "refund" });
  await pay(c2.id, "polar", "70.00", at("10:00", "2030-01-15")); await pay(c2.id, "homestory", "500.00", at("10:00", "2030-01-13")); await pay(c2.id, "polar", "55.00", at("09:00"), { voidedAt: at("09:30") });
  // долги и застрявший заказ
  await D().insert(S().orders).values({ number: 8001, kind: "sewing", contactId: c1.id, total: "1000.00", paid: "300.00", stage: "ready" });
  await D().insert(S().orders).values({ number: 8002, kind: "sewing", contactId: c2.id, total: "400.00", paid: "100.00", stage: "in_work", stageChangedAt: new Date(Date.now() - 20 * 86_400_000) });
  // просрочки у команды
  const old = new Date(Date.now() - 3 * 86_400_000);
  await D().insert(S().tasks).values([
    { title: "A1", assigneeId: anna.id, dueAt: old, business: "homestory" }, { title: "A2", assigneeId: anna.id, dueAt: old, business: "homestory" },
    { title: "I1", assigneeId: igor.id, dueAt: old, business: "homestory" }, { title: "N1", dueAt: old },
  ]);
  // ждут ответа
  await D().insert(S().conversations).values([
    { business: "polar", channel: "whatsapp", externalId: "w1", contactId: c1.id, unread: 2, slaDueAt: new Date(Date.now() - 3600_000) },
    { business: "homestory", channel: "whatsapp", externalId: "w2", contactId: c2.id, unread: 1 },
  ]);
  // Polar вчера
  const bk = (id: string, status: string, first = false) => D().insert(S().bookings).values({ id, startsAt: at("12:00", "2030-01-15"), endsAt: at("13:00", "2030-01-15"), status, isFirstVisit: first, contactId: c1.id, origin: "manual", serviceKey: "cold", resourceKey: "cold", serviceTitle: "Ледяная купель" });
  await bk("m_y1", "attended", true); await bk("m_y2", "attended"); await bk("m_y3", "no_show");
  // абонемент на грани
  await D().insert(S().passes).values({ contactId: c1.id, title: "5 сеансов", sessionsTotal: 5, validUntil: new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10), status: "active" });
  // решения владельца
  await D().insert(S().tasks).values({ title: "Отправить КП", kind: "outbox", draft: "текст", assigneeId: owner.id });
  return { owner, anna, igor };
}

const session = async (u: typeof dbm.schema.users.$inferSelect) => auth.sessionFromUser(u);
const eurRe = (c: number) => (Math.round(Math.abs(c)) / 100).toLocaleString("ru-RU", { maximumFractionDigits: 2 });

describe("digest(): цифры сводки = цифры панели (T2)", () => {
  it("каждое число facts сводки совпадает с ownerToday и с независимым подсчётом из источников панели", async () => {
    const { owner } = await seed();
    const s = await session(owner);
    const biz: ("polar" | "homestory")[] = ["polar", "homestory"];
    const panel = await own.ownerToday(biz, NOW, s);
    const d = await dg.digest("daily", { biz, now: NOW, session: s });
    for (const [k, v] of Object.entries(panel.facts)) expect(d.facts[k], k).toBe(v);

    // независимые источники панели
    const att = await ov.attention(biz);
    const debts = await fin.debts(NOW);
    expect(d.facts.unanswered).toBe(att.unanswered);
    expect(d.facts["unanswered.late"]).toBe(att.slaBreached);
    expect(d.facts["tasks.overdue"]).toBe(att.overdue);
    expect(d.facts["orders.stuck"]).toBe(att.stuckOrders);
    expect(d.facts["debt.cents"]).toBe(debts.reduce((a, r) => a + r.debtCents, 0));
    expect(d.facts["debt.late"]).toBe(debts.filter((r) => r.late).reduce((a, r) => a + r.debtCents, 0));
    // 120.50 + 340 − 40 = 420.50 сегодня; вчера 70; неделя + 500 (13 января)
    expect(d.facts["money.today"]).toBe(42050);
    expect(d.facts["money.yesterday"]).toBe(7000);
    expect(d.facts["money.week"]).toBe(42050 + 7000 + 50000);
    expect(d.facts["polar.visits.yesterday"]).toBe(2);
    expect(d.facts["polar.noshow.yesterday"]).toBe(1);
    expect(d.facts["passes.ending"]).toBe(1);
    expect(d.facts.decisions).toBe(1);
    expect(d.facts["debt.remindable"]).toBe(2);
  });

  it("строки сводки печатают те же числа, ≤10 строк, у каждой kind", async () => {
    const { owner } = await seed();
    const s = await session(owner);
    for (const kind of ["daily", "evening", "weekly"] as const) {
      const d = await dg.digest(kind, { now: NOW, session: s });
      expect(d.lines.length, kind).toBeGreaterThan(0);
      expect(d.lines.length + 1, kind).toBeLessThanOrEqual(10);
      expect(d.text.split("\n").length).toBeLessThanOrEqual(10);
    }
    const d = await dg.digest("daily", { now: NOW, session: s });
    const money = d.lines.find((l) => l.key === "money")!.text;
    expect(money).toContain(eurRe(d.facts["money.today"]));
    expect(money).toContain(eurRe(d.facts["money.yesterday"]));
    expect(money).toContain(eurRe(d.facts["money.week"]));
    const debt = d.lines.find((l) => l.key === "debt")!.text;
    expect(debt).toContain(eurRe(d.facts["debt.cents"]));
    expect(d.lines.find((l) => l.key === "overdue")!.text).toContain("Анна: 2");
    expect(d.lines.find((l) => l.key === "unanswered")!.text).toContain(`${d.facts.unanswered} клиента ждут ответа`);
    expect(d.lines.find((l) => l.key === "polar.yesterday")!.text).toContain("2 визита");
    expect(d.actions.some((a) => a.label.startsWith("Напомнить о долге (2)"))).toBe(true);
  });

  it("недельная: HomeStory, задачи, долги и команда; цифры недели совпадают с панелью", async () => {
    const { owner } = await seed();
    const s = await session(owner);
    const d = await dg.digest("weekly", { now: NOW, session: s });
    const keys = d.lines.map((l) => l.key);
    expect(keys).toEqual(expect.arrayContaining(["revenue", "polar", "hs", "hs.orders", "debt", "tasks", "team"]));
    expect(d.facts["week.revenue"]).toBe((await own.ownerToday(["polar", "homestory"], NOW, s)).facts["money.week"]);
    expect(d.facts["debt.cents"]).toBe(100000); // 1000−300 + 400−100
    expect(d.facts["debt.late"]).toBe(70000); // только заказ №8001 уже «Готов»
    expect(d.lines.find((l) => l.key === "team")!.text).toMatch(/Анна: 2/);
  });

  it("вечерняя: показывает, что день закрыт, и расхождение кассы", async () => {
    const { owner, anna } = await seed();
    const [admin] = await D().insert(S().users).values({ email: "ad@t.l", name: "Админ", passwordHash: "x", role: "staff", job: "admin" }).returning();
    const s = await session(owner);
    expect((await dg.digest("evening", { now: NOW, session: s })).lines.find((l) => l.key === "dayclose")!.text).toBe("День ещё не закрыт");
    await cd.closeDay({ userId: admin.id, name: admin.name, role: "staff", job: "admin" }, { business: "polar", day: "2030-01-16", cashCents: 5000, cashComment: "сдача" }, NOW);
    const d = await dg.digest("evening", { now: NOW, session: s });
    expect(d.facts["dayclose.done"]).toBe(1);
    expect(d.facts["dayclose.cashdiff.count"]).toBe(1);
    expect(d.lines.find((l) => l.key === "dayclose")!.text).toContain("расхождение кассы");
    void anna;
  });

  it("порт для Telegram-пульта отдаёт строки сводки", async () => {
    const { owner } = await seed();
    const r = await port.digestPortImpl.build("daily", await session(owner));
    expect(r!.lines.length).toBeGreaterThan(3);
  });
});
