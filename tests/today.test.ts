import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let arr: typeof import("@/lib/today/arrive");
let cd: typeof import("@/lib/today/close-day");
let adm: typeof import("@/lib/today/admin");
let stf: typeof import("@/lib/today/staff");
let bat: typeof import("@/lib/today/batch");
let own: typeof import("@/lib/today/owner");
let st: typeof import("@/lib/settings");
let ev: typeof import("@/lib/crm/events");
let tk: typeof import("@/lib/crm/tasks");
let mu: typeof import("@/lib/mutate");

const D = () => dbm.db();
const S = () => dbm.schema;
let n = 0;
const NOW = new Date("2030-01-16T18:00:00+02:00"); // Wednesday evening, Riga = UTC+2
const at = (hm: string, day = "2030-01-16") => new Date(`${day}T${hm}:00+02:00`);

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  arr = await import("@/lib/today/arrive"); cd = await import("@/lib/today/close-day"); adm = await import("@/lib/today/admin");
  stf = await import("@/lib/today/staff"); bat = await import("@/lib/today/batch"); own = await import("@/lib/today/owner");
  st = await import("@/lib/settings"); ev = await import("@/lib/crm/events"); tk = await import("@/lib/crm/tasks"); mu = await import("@/lib/mutate");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  st.clearSettingsCache(); ev.clearHandlers(); (await import("@/lib/crm/rules")).unregisterRules();
  await D().execute(sql`truncate bookings, payments, passes, activities, tasks, task_checklist_items, notifications, domain_events, audit_log, orders, contacts, posts, approvals, users restart identity cascade`);
  await tk.ensureStarterTemplates();
});

async function user(job: "owner" | "admin" | "manager" | "master", name = job) {
  n++;
  const [u] = await D().insert(S().users).values({ email: `${job}${n}@t.local`, name, passwordHash: "x", role: job === "owner" ? "owner" : job === "manager" ? "manager" : "staff", job }).returning();
  return { userId: u.id, name: u.name, role: u.role as "owner" | "manager" | "staff", job: u.job };
}
async function contact(name = "Гость", lang: "ru" | "lv" | "en" = "ru") {
  n++;
  const [c] = await D().insert(S().contacts).values({ name: `${name} ${n}`, phone: `+3712200${String(n).padStart(4, "0")}`, businesses: ["polar"], language: lang }).returning();
  return c;
}
async function booking(contactId: string, over: Partial<typeof dbm.schema.bookings.$inferInsert> & { expect?: number; payMode?: string } = {}) {
  n++;
  const { expect, payMode, ...rest } = over;
  const [b] = await D().insert(S().bookings).values({
    id: `m_${crypto.randomUUID()}`, startsAt: at("10:00"), endsAt: at("11:00"), serviceTitle: "Ледяная купель", serviceKey: "cold", resourceKey: "cold",
    status: "booked", origin: "manual", contactId, amount: expect ? (expect / 100).toFixed(2) : "0",
    raw: { payMode: payMode ?? "onsite", expectCents: expect }, ...rest,
  }).returning();
  return b;
}
const payments = async (bookingId: string) => D().select().from(S().payments).where(eq(S().payments.bookingId, bookingId));

describe("arrive: «Пришёл» одной транзакцией", () => {
  it("абонемент: один тап, платежа нет, визит отмечен, клиент пересчитан", async () => {
    const c = await contact();
    const [pass] = await D().insert(S().passes).values({ contactId: c.id, title: "5 сеансов", sessionsTotal: 5, status: "active" }).returning();
    const b = await booking(c.id, { passId: pass.id, payMode: "pass" });
    const r = await arr.arrive(b.id, { name: "Админ" });
    expect(r).toMatchObject({ status: "attended", paymentCents: 0 });
    expect((await D().select().from(S().bookings).where(eq(S().bookings.id, b.id)))[0].status).toBe("attended");
    expect(await payments(b.id)).toHaveLength(0);
    const [cc] = await D().select().from(S().contacts).where(eq(S().contacts.id, c.id));
    expect(cc.visits).toBe(1);
  });

  it("«оплатит на месте» с известной суммой: платёж и визит в одной транзакции, повторный тап не задваивает", async () => {
    const c = await contact();
    const b = await booking(c.id, { expect: 3500 });
    const r = await arr.arrive(b.id, { name: "Админ" });
    expect(r).toMatchObject({ status: "attended", paymentCents: 3500, method: "cash" });
    await expect(arr.arrive(b.id)).rejects.toThrow(/уже отмечен/);
    const p = await payments(b.id);
    expect(p).toHaveLength(1);
    expect(Number(p[0].amount)).toBe(35);
    const [cc] = await D().select().from(S().contacts).where(eq(S().contacts.id, c.id));
    expect(Number(cc.ltv)).toBe(35);
  });

  it("суммы нет: needs_payment, ничего не записано; потом с суммой и способом прошлой оплаты", async () => {
    const c = await contact();
    await D().insert(S().payments).values({ business: "polar", contactId: c.id, amount: "20.00", method: "card", kind: "payment" });
    const b = await booking(c.id);
    const r = await arr.arrive(b.id);
    expect(r).toEqual({ status: "needs_payment", suggestedCents: null, method: "card" });
    expect((await D().select().from(S().bookings).where(eq(S().bookings.id, b.id)))[0].status).toBe("booked");
    const r2 = await arr.arrive(b.id, {}, { amountCents: 4000, method: "card" });
    expect(r2).toMatchObject({ status: "attended", paymentCents: 4000, method: "card" });
  });

  it("откат: ошибка внутри внешней транзакции не оставляет «пришёл» без денег", async () => {
    const c = await contact();
    const b = await booking(c.id, { expect: 2000 });
    await expect(mu.withTx(async (tx) => { await arr.arriveTx(tx, b.id, {}); throw new Error("boom"); })).rejects.toThrow("boom");
    expect((await D().select().from(S().bookings).where(eq(S().bookings.id, b.id)))[0].status).toBe("booked");
    expect(await payments(b.id)).toHaveLength(0);
  });

  it("записи Altegio только для чтения; второй визит за 30 дней без абонемента — подсказка продать", async () => {
    const c = await contact();
    const a = await booking(c.id, { origin: "altegio" });
    await expect(arr.arrive(a.id)).rejects.toThrow(/Altegio/);
    const b1 = await booking(c.id, { startsAt: at("09:00", "2030-01-10"), endsAt: at("10:00", "2030-01-10"), expect: 1000 });
    await arr.arrive(b1.id);
    const b2 = await booking(c.id, { expect: 1000 });
    const r = await arr.arrive(b2.id);
    expect(r).toMatchObject({ status: "attended", suggestPass: true });
  });
});

describe("closeDay: закрытие дня", () => {
  it("план предлагает «пришёл» для оплаченных и «не пришёл» для неоплаченных; касса ожидается из наличных оплат дня", async () => {
    const admin = await user("admin");
    const c1 = await contact(), c2 = await contact();
    const paid = await booking(c1.id, { raw: { payMode: "paid" } });
    await D().insert(S().payments).values({ business: "polar", contactId: c1.id, bookingId: paid.id, amount: "30.00", method: "cash", kind: "payment", paidAt: at("10:00") });
    await booking(c2.id, { startsAt: at("12:00"), endsAt: at("13:00"), expect: 2500 });
    const plan = await cd.closeDayPlan(admin, "polar", NOW);
    expect(plan.visits.map((v) => v.proposed).sort()).toEqual(["attend", "no_show"]);
    expect(plan.cashExpectedCents).toBe(3000);
    expect(plan.tomorrow.free.length).toBeGreaterThan(0);
  });

  it("расхождение кассы > 5 € требует комментарий; с комментарием закрывает, уведомляет владельца, повтор не дублирует", async () => {
    const admin = await user("admin"), owner = await user("owner");
    const c = await contact();
    const b = await booking(c.id, { expect: 2500 });
    const input = { business: "polar" as const, day: "2030-01-16", visits: [{ id: b.id, action: "attend" as const }], cashCents: 1000 };
    await expect(cd.closeDay(admin, input, NOW)).rejects.toThrow(/комментарий/);
    // откат целиком: визит не отмечен
    expect((await D().select().from(S().bookings).where(eq(S().bookings.id, b.id)))[0].status).toBe("booked");
    const r = await cd.closeDay(admin, { ...input, cashComment: "унесли на сдачу" }, NOW);
    expect(r).toMatchObject({ duplicate: false, attended: 1, cashDiffCents: -1500, needsAttention: true });
    const notes = await D().select().from(S().notifications).where(eq(S().notifications.userId, owner.userId));
    expect(notes).toHaveLength(1);
    expect(notes[0].title).toContain("Расхождение кассы");
    const [t] = await D().select().from(S().tasks).where(eq(S().tasks.id, r.taskId));
    expect(t.status).toBe("done");
    expect(t.templateKey).toBe("polar.shift_close");
    const r2 = await cd.closeDay(admin, { ...input, cashComment: "x" }, NOW);
    expect(r2.duplicate).toBe(true);
    expect(await D().select().from(S().notifications).where(eq(S().notifications.userId, owner.userId))).toHaveLength(1);
  });

  it("точная касса не требует комментария; задачи: перенос на завтра и закрытие с причиной", async () => {
    const admin = await user("admin");
    const [t1] = await D().insert(S().tasks).values({ title: "Позвонить", assigneeId: admin.userId, dueAt: at("12:00"), business: "polar" }).returning();
    const [t2] = await D().insert(S().tasks).values({ title: "Купить воду", assigneeId: admin.userId, dueAt: at("12:00"), business: "polar" }).returning();
    await expect(cd.closeDay(admin, { business: "polar", day: "2030-01-16", cashCents: 0, tasks: [{ id: t2.id, action: "close" }] }, NOW)).rejects.toThrow(/причину/);
    const r = await cd.closeDay(admin, { business: "polar", day: "2030-01-16", cashCents: 0, tasks: [{ id: t1.id, action: "tomorrow" }, { id: t2.id, action: "close", reason: "не нужно" }] }, NOW);
    expect(r).toMatchObject({ moved: 1, closed: 1, needsAttention: false });
    const a = (await D().select().from(S().tasks).where(eq(S().tasks.id, t1.id)))[0];
    expect(a.dueAt!.getTime()).toBeGreaterThan(NOW.getTime());
    expect((await D().select().from(S().tasks).where(eq(S().tasks.id, t2.id)))[0].status).toBe("cancelled");
  });

  it("«не пришёл» создаёт запись «К отправке» через старое правило; HomeStory закрывает день задачей без кассы", async () => {
    const admin = await user("admin"), mgr = await user("manager");
    const c = await contact();
    const b = await booking(c.id, { expect: 2500 });
    const r = await cd.closeDay(admin, { business: "polar", day: "2030-01-16", cashCents: 0, visits: [{ id: b.id, action: "no_show" }] }, NOW);
    expect(r.noShows).toBe(1);
    expect((await D().select().from(S().bookings).where(eq(S().bookings.id, b.id)))[0].status).toBe("no_show");
    const hs = await cd.closeDay(mgr, { business: "homestory", day: "2030-01-16" }, NOW);
    expect(hs.cashDiffCents).toBeNull();
  });
});

describe("день администратора и свободные окна", () => {
  it("resourceStates: занято сейчас, следующий сеанс через N минут; needNow находит визиты без отметки", async () => {
    const c = await contact();
    await booking(c.id, { startsAt: at("17:30"), endsAt: at("18:30"), expect: 1000 });
    await booking(c.id, { startsAt: at("18:14"), endsAt: at("19:00"), resourceKey: "sauna", serviceKey: "sauna" });
    await booking(c.id, { startsAt: at("09:00"), endsAt: at("10:00"), expect: 1000 });
    const day = await adm.adminDay(NOW, "2030-01-16");
    const cold = day.resources.find((r) => r.key === "cold")!;
    expect(cold.busy).toBe(1);
    expect(day.resources.find((r) => r.key === "sauna")!.nextInMin).toBe(14);
    expect(day.nextSessionInMin).toBe(14);
    expect(day.needNow.map((x) => x.kind)).toContain("unmarked");
  });

  it("freeWindows: окна от часа между записями", () => {
    const start = at("00:00");
    const rows = [{ resourceKey: "cold", startsAt: at("10:00"), endsAt: at("11:00"), status: "booked" }];
    const w = cd.freeWindows(rows, ["08:00", "12:30"], [{ key: "cold", name: "Купель" }], start);
    expect(w).toEqual([{ resource: "Купель", from: "08:00", to: "10:00" }, { resource: "Купель", from: "11:00", to: "12:30" }]);
  });
});

describe("«Мой день»: выезд по шагам", () => {
  it("Я выехал → Я на месте → Готово (нужно обязательное фото)", async () => {
    const master = await user("master");
    const [t] = await mu.withTx((tx) => tk.createFromTemplate(tx, "hs.install", { assigneeId: master.userId, dueAt: at("13:00"), business: "homestory" }).then((x) => [x]));
    const day = await stf.myDay(master, at("08:00"));
    expect(day.trips).toHaveLength(1);
    expect(day.trips[0].state).toBe("planned");
    expect(day.trips[0].photosMissing).toEqual(["Фото «после»"]);
    await expect(stf.advanceTripTx(master, t.id, "arrived")).rejects.toThrow(/Я выехал/);
    expect(await stf.advanceTripTx(master, t.id, "left")).toBe("left");
    expect(await stf.advanceTripTx(master, t.id, "arrived")).toBe("arrived");
    await expect(stf.advanceTripTx(master, t.id, "done")).rejects.toThrow(/обязательный пункт/);
    const other = await user("master");
    await expect(stf.advanceTripTx(other, t.id, "done")).rejects.toThrow(/другого/);
    expect((await stf.myDay(master, at("17:45"))).canCloseDay).toBe(true);
    expect((await stf.myDay(master, at("12:00"))).canCloseDay).toBe(false);
  });
});

describe("массовые действия плиток", () => {
  it("«Напомнить N»: один раз на заказ и день", async () => {
    const c = await contact("Белова", "lv");
    await D().insert(S().orders).values({ number: 7001, kind: "sewing", contactId: c.id, total: "500.00", paid: "100.00", stage: "ready" });
    await D().insert(S().orders).values({ number: 7002, kind: "sewing", contactId: c.id, total: "200.00", paid: "200.00", stage: "ready" });
    const r1 = await bat.remindDebts();
    expect(r1.created).toBe(1);
    const r2 = await bat.remindDebts();
    expect(r2.created).toBe(0);
    expect(r2.skipped).toBe(1);
    const t = (await D().select().from(S().tasks).where(eq(S().tasks.kind, "outbox")))[0];
    expect(t.draft).toContain("7001");
  });

  it("«Написать всем» абонементам на грани: на языке клиента, без дублей, без адреса пропускается", async () => {
    const lv = await contact("Jānis", "lv"), ru = await contact("Иван", "ru");
    const [noAddr] = await D().insert(S().contacts).values({ name: "Без телефона", businesses: ["polar"] }).returning();
    const soon = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
    for (const c of [lv, ru, noAddr]) await D().insert(S().passes).values({ contactId: c.id, title: "10 сеансов", sessionsTotal: 10, validUntil: soon, status: "active" });
    const r = await bat.writeEndingPasses({ now: NOW });
    expect(r).toMatchObject({ created: 2, skipped: 0, withoutAddress: 1 });
    expect((await bat.writeEndingPasses({ now: NOW })).created).toBe(0);
    const drafts = await D().select().from(S().tasks).where(eq(S().tasks.kind, "outbox"));
    expect(drafts.find((d) => d.contactId === lv.id)!.draft).toMatch(/abonements/);
    expect(drafts.find((d) => d.contactId === ru.id)!.draft).toMatch(/абонемент/);
  });
});

describe("ownerToday", () => {
  it("деньги сегодня/вчера/7 дней по журналу платежей, возвраты вычитаются, отменённые не считаются", async () => {
    const c = await contact();
    const p = (amount: string, d: Date, extra: object = {}) => D().insert(S().payments).values({ business: "polar", contactId: c.id, amount, method: "cash", kind: "payment", paidAt: d, ...extra });
    await p("100.00", at("10:00")); await p("-20.00", at("11:00"), { kind: "refund" }); await p("50.00", at("12:00"), { voidedAt: at("12:30") });
    await p("200.00", at("10:00", "2030-01-15")); await p("300.00", at("10:00", "2030-01-12")); await p("999.00", at("10:00", "2030-01-01"));
    const t = await own.ownerToday(["polar"], NOW);
    expect(t.facts["money.today"]).toBe(8000);
    expect(t.facts["money.yesterday"]).toBe(20000);
    expect(t.facts["money.week"]).toBe(8000 + 20000 + 30000);
  });
});
