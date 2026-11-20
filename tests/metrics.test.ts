import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetMetricsDb } from "./metrics-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let m: typeof import("@/lib/metrics/index");
let reg: typeof import("@/lib/metrics/registry");
let rs: typeof import("@/lib/metrics/resolve");
let ov: typeof import("@/lib/overview");
let own: typeof import("@/lib/today/owner");

const D = () => dbm.db();
const S = () => dbm.schema;
const NOW = new Date("2030-01-16T18:00:00+02:00"); // среда, Рига = UTC+2
const at = (day: string, hm = "12:00") => new Date(`${day}T${hm}:00+02:00`);
let n = 0;

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetMetricsDb();
  m = await import("@/lib/metrics/index"); reg = await import("@/lib/metrics/registry"); rs = await import("@/lib/metrics/resolve");
  ov = await import("@/lib/overview"); own = await import("@/lib/today/owner");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await D().execute(sql`truncate bookings, payments, orders, quotes, deals, contacts, metric_daily, goals, media_insights, account_daily, conversations, messages, passes restart identity cascade`);
});

async function contact(biz: "polar" | "homestory" = "polar") {
  n++;
  const [c] = await D().insert(S().contacts).values({ name: `Клиент ${n}`, phone: `+3712300${String(n).padStart(4, "0")}`, businesses: [biz] }).returning();
  return c;
}
async function visit(day: string, o: { first?: boolean; status?: string; amount?: string; contactId?: string; hm?: string } = {}) {
  n++;
  const c = o.contactId ? { id: o.contactId } : await contact();
  const [b] = await D().insert(S().bookings).values({ id: `m_${n}`, startsAt: at(day, o.hm ?? "12:00"), status: o.status ?? "attended", isFirstVisit: !!o.first, amount: o.amount ?? "0", origin: "manual", contactId: c.id }).returning();
  return b;
}
async function pay(business: "polar" | "homestory", day: string, amount: string, o: { orderId?: string; contactId?: string } = {}) {
  const c = o.contactId ? { id: o.contactId } : await contact(business);
  const [p] = await D().insert(S().payments).values({ business, contactId: c.id, orderId: o.orderId ?? null, amount, paidAt: at(day) }).returning();
  return p;
}
async function order(day: string, total = "100") {
  n++;
  const c = await contact("homestory");
  const [o] = await D().insert(S().orders).values({ number: n, kind: "sewing", contactId: c.id, total, createdAt: at(day) }).returning();
  return o;
}

describe("каталог метрик", () => {
  it("16 стартовых ключей из SPEC §4.8 и у каждой есть формула дня", async () => {
    const spec = ["polar.first_visits", "polar.visits", "polar.no_show_rate", "polar.load_tomorrow", "polar.revenue", "polar.pass_sales", "polar.repeat_30d", "hs.leads", "hs.quotes_sent", "hs.quote_to_prepay", "hs.paid_orders", "hs.revenue", "money.debt", "crm.first_reply_min", "ig.saves", "ig.profile_taps"];
    for (const k of spec) expect(reg.metricDef(k), k).toBeTruthy();
    for (const d of reg.METRICS) {
      const v = await rs.resolveDay(d.key, "2030-01-16");
      expect(Number.isFinite(v.value), d.key).toBe(true);
      expect(d.min_days).toBeGreaterThan(0);
    }
    expect(() => reg.mustMetric("nope")).toThrow(/Неизвестная метрика/);
  });

  it("формулы: визиты, первые, неявки, повторные, абонементы, заявки, КП, оплаченные заказы", async () => {
    const day = "2030-01-15";
    const c = await contact();
    await visit("2030-01-05", { contactId: c.id });
    await visit(day, { first: true });
    await visit(day, { contactId: c.id });
    await visit(day, { status: "no_show" });
    await visit(day, { status: "cancelled" });
    expect(await rs.resolveDay("polar.visits", day)).toEqual({ value: 2, n: 2 });
    expect((await rs.resolveDay("polar.first_visits", day)).value).toBe(1);
    expect(await rs.resolveDay("polar.no_show_rate", day)).toMatchObject({ n: 3 });
    expect((await rs.resolveDay("polar.no_show_rate", day)).value).toBeCloseTo(1 / 3, 6);
    expect(await rs.resolveDay("polar.repeat_30d", day)).toEqual({ value: 0.5, n: 2 });
    await D().insert(S().passes).values({ contactId: c.id, title: "5", createdAt: at(day) });
    expect((await rs.resolveDay("polar.pass_sales", day)).value).toBe(1);
    const cc = await contact("homestory");
    await D().insert(S().deals).values({ business: "homestory", contactId: cc.id, title: "Шторы", stage: "new", createdAt: at(day) });
    expect((await rs.resolveDay("hs.leads", day)).value).toBe(1);
    const o = await order(day);
    await D().insert(S().quotes).values({ orderId: o.id, number: "Q1", token: "t1", status: "sent", sentAt: at(day), lines: [] });
    await D().insert(S().quotes).values({ orderId: o.id, number: "Q2", token: "t2", status: "accepted", sentAt: at(day), lines: [] });
    expect((await rs.resolveDay("hs.quotes_sent", day)).value).toBe(2);
    expect((await rs.resolveDay("hs.quotes_unanswered", day)).value).toBe(1);
    await pay("homestory", day, "50", { orderId: o.id });
    await pay("homestory", "2030-01-16", "50", { orderId: o.id }); // вторая оплата не считается «новым оплаченным заказом»
    expect((await rs.resolveDay("hs.paid_orders", day)).value).toBe(1);
    expect((await rs.resolveDay("hs.paid_orders", "2030-01-16")).value).toBe(0);
    expect(await rs.resolveDay("hs.quote_to_prepay", day)).toEqual({ value: 0.5, n: 2 });
  });
});

describe("ОДНА функция: «Сегодня», цели, baseline", () => {
  it("деньги: metricPeriod = bizRevenue = facts «Сегодня» (за 7 дней), цель той же недели и baseline лаборатории считаются тем же числом", async () => {
    // Polar: платежи и визит Altegio без платежа за последние дни
    await pay("polar", "2030-01-16", "35.50");
    await pay("polar", "2030-01-15", "20");
    await pay("polar", "2030-01-12", "80.25");
    const c = await contact();
    await D().insert(S().bookings).values({ id: "alt_1", startsAt: at("2030-01-14"), status: "attended", amount: "40", origin: "altegio", contactId: c.id, isFirstVisit: true });
    await pay("polar", "2030-01-10", "999"); // вне недели
    const todayFacts = await own.ownerToday(["polar"], NOW);
    const rolling = await m.metricPeriod("polar.revenue", { from: "2030-01-10", to: "2030-01-16" }, { now: NOW });
    // «7 дней» «Сегодня»: 10..16 янв (включая 10-е, 999 €)
    expect(Math.round((rolling.value ?? 0) * 100)).toBe(todayFacts.facts["money.week"]);
    const direct = await ov.bizRevenue("polar", at("2030-01-10", "00:00"), NOW);
    expect(Math.round((rolling.value ?? 0) * 100)).toBe(direct.cents);

    // Цель недели (пн 14 — вс 20 янв): тот же metricPeriod
    await m.setGoal({ business: "polar", key: "polar.revenue", period: "week", target: 100, now: NOW });
    const lights = await m.goalLights(["polar"], NOW);
    const rev = lights.find((l) => l.slot.key === "polar.revenue")!;
    const wk = await m.metricPeriod("polar.revenue", { from: "2030-01-14", to: "2030-01-20" }, { now: NOW });
    expect(rev.value).toBe(wk.value);
    expect(rev.value).toBeCloseTo(35.5 + 20, 4); // визит Altegio без оплаты в «Получено» не входит (он в unpaidVisits)
    const wkDirect = await ov.bizRevenue("polar", at("2030-01-14", "00:00"), NOW);
    expect(Math.round(rev.value! * 100)).toBe(wkDirect.cents);

    // Baseline лаборатории: окно 1 неделя до сегодня = те же числа
    const b = await m.labBaseline("polar.revenue", { asOf: NOW, now: NOW, weeks: 1 });
    expect([b.from, b.to]).toEqual(["2030-01-09", "2030-01-15"]);
    const same = await m.metricPeriod("polar.revenue", { from: b.from, to: b.to }, { now: NOW });
    expect(b.value).toBe(same.value);
    const baseDirect = await ov.bizRevenue("polar", at("2030-01-09", "00:00"), at("2030-01-16", "00:00"));
    expect(Math.round(b.value! * 100)).toBe(baseDirect.cents);
    expect(b.perWeek).toBeCloseTo(b.value!, 3); // perDay округляется до 4 знаков
  });

  it("кэш metric_daily и живой расчёт дают одно число (дни старше окна читаются из кэша)", async () => {
    const old = "2029-12-10";
    await pay("polar", old, "120.5");
    await visit(old, { first: true });
    const live = await m.metricPeriod("polar.revenue", { from: old, to: old }, { now: NOW });
    expect(live.series[0].source).toBe("live"); // кэша ещё нет
    await m.runMetricsNightly(NOW);
    const cached = await m.metricPeriod("polar.revenue", { from: old, to: old }, { now: NOW });
    expect(cached.series[0].source).toBe("cache");
    expect(cached.value).toBe(live.value);
    expect((await m.metricPeriod("polar.first_visits", { from: old, to: old }, { now: NOW })).value).toBe(1);
    // платёж задним числом в окне «живых» дней сразу виден (кэш не подменяет)
    await pay("polar", "2030-01-12", "10");
    expect((await m.metricPeriod("polar.revenue", { from: "2030-01-12", to: "2030-01-12" }, { now: NOW })).value).toBe(10);
  });

  it("доли считаются взвешенно: период = сумма value·n / сумма n, а не среднее дней", async () => {
    await visit("2030-01-13", { status: "no_show" });
    for (let i = 0; i < 3; i++) await visit("2030-01-14");
    const p = await m.metricPeriod("polar.no_show_rate", { from: "2030-01-13", to: "2030-01-14" }, { now: NOW });
    expect(p.value).toBeCloseTo(1 / 4, 6); // не (1 + 0) / 2
    expect(p.n).toBe(4);
  });
});

describe("ночной metric_daily и бэкфилл 90 дней", () => {
  it("бэкфилл за 90 дней, повторный запуск идемпотентен (те же строки, те же значения)", async () => {
    for (let i = 1; i <= 80; i += 7) await pay("polar", new Date(NOW.getTime() - i * 86_400_000).toISOString().slice(0, 10), `${10 + i}`);
    const snap = reg.METRICS.filter((x) => x.agg === "snapshot").length;
    const flow = reg.METRICS.length - snap;
    const r1 = await m.runMetricsNightly(NOW);
    expect(r1.from).toBe("2029-10-19");
    const rows1 = await D().select().from(S().metricDaily);
    expect(rows1).toHaveLength(flow * 90 + snap);
    expect(new Set(rows1.filter((r) => r.metricKey === "polar.revenue").map((r) => r.day)).size).toBe(90);
    const sum1 = Number(rows1.filter((r) => r.metricKey === "polar.revenue").reduce((s, r) => s + Number(r.value), 0).toFixed(4));
    const r2 = await m.runMetricsNightly(NOW);
    const rows2 = await D().select().from(S().metricDaily);
    expect(rows2).toHaveLength(rows1.length);
    expect(Number(rows2.filter((r) => r.metricKey === "polar.revenue").reduce((s, r) => s + Number(r.value), 0).toFixed(4))).toBe(sum1);
    expect(r2.written).toBeLessThan(r1.written); // второй раз пересчитывается только окно 7 дней
    // моментальные метрики пишутся только за сегодня: прошлое не выдумываем
    const debtRows = rows2.filter((r) => r.metricKey === "money.debt");
    expect(debtRows.map((r) => r.day)).toEqual(["2030-01-16"]);
  });

  it("новый день: добавляется одна строка на метрику, старые не трогаются", async () => {
    await m.runMetricsNightly(NOW);
    const before = (await D().select().from(S().metricDaily)).length;
    await m.runMetricsNightly(new Date(NOW.getTime() + 86_400_000));
    const after = await D().select().from(S().metricDaily);
    const flow = reg.METRICS.filter((x) => x.agg !== "snapshot").length;
    const snap = reg.METRICS.length - flow;
    expect(after.length - before).toBe(flow * 1 + snap);
  });
});

describe("цели и светофоры", () => {
  it("цвета: поток по темпу, «меньше лучше», моментальные; без цели и без данных — серый", () => {
    const flow = reg.mustMetric("polar.revenue"), down = reg.mustMetric("money.debt"), snap = reg.mustMetric("polar.load_tomorrow");
    expect(m.trafficLight(flow, 50, null, { elapsed: 3, total: 7 })).toBe("gray");
    expect(m.trafficLight(flow, null, 100, { elapsed: 3, total: 7 })).toBe("gray");
    expect(m.trafficLight(flow, 100, 100, { elapsed: 1, total: 7 })).toBe("green");
    expect(m.trafficLight(flow, 52, 100, { elapsed: 4, total: 7 })).toBe("green"); // темп 57,1; ≥ 90 % темпа
    expect(m.trafficLight(flow, 45, 100, { elapsed: 4, total: 7 })).toBe("yellow");
    expect(m.trafficLight(flow, 30, 100, { elapsed: 4, total: 7 })).toBe("red");
    expect(m.trafficLight(down, 1000, 1000, null)).toBe("green");
    expect(m.trafficLight(down, 1200, 1000, null)).toBe("yellow");
    expect(m.trafficLight(down, 1300, 1000, null)).toBe("red");
    expect(m.trafficLight(snap, 8, 10, null)).toBe("yellow");
    expect(m.trafficLight(snap, 6, 10, null)).toBe("red");
    expect(m.trafficLight(snap, 10, 10, null)).toBe("green");
  });

  it("периоды: неделя с понедельника, месяц", () => {
    expect(m.periodBounds("week", "2030-01-16")).toEqual({ start: "2030-01-14", end: "2030-01-20" });
    expect(m.periodBounds("week", "2030-01-20")).toEqual({ start: "2030-01-14", end: "2030-01-20" });
    expect(m.periodBounds("month", "2030-02-10")).toEqual({ start: "2030-02-01", end: "2030-02-28" });
  });

  it("шесть светофоров владельца; без цели — серые; цель по клику; деньги скрываются без доступа к финансам", async () => {
    const all = await m.goalLights(["polar", "homestory"], NOW);
    expect(all.map((l) => l.slot.key)).toEqual(["polar.revenue", "polar.load_tomorrow", "polar.first_visits", "hs.paid_orders", "hs.quotes_unanswered", "money.debt"]);
    expect(all.every((l) => l.light === "gray" && l.target === null)).toBe(true);
    expect((await m.goalLights(["polar"], NOW)).map((l) => l.slot.key)).toEqual(["polar.revenue", "polar.load_tomorrow", "polar.first_visits"]);
    expect((await m.goalLights(["polar", "homestory"], NOW, { money: false })).map((l) => l.slot.key)).toEqual(["polar.load_tomorrow", "polar.first_visits", "hs.paid_orders", "hs.quotes_unanswered"]);

    await visit("2030-01-15", { first: true }); await visit("2030-01-16", { first: true });
    await m.setGoal({ business: "polar", key: "polar.first_visits", period: "week", target: 4, now: NOW });
    const fv = (await m.goalLights(["polar"], NOW)).find((l) => l.slot.key === "polar.first_visits")!;
    expect(fv.value).toBe(2);
    expect(fv.target).toBe(4);
    expect(fv.light).toBe("green"); // темп за 3 из 7 дней = 1,71; 2 ≥ 90 % темпа
    await m.setGoal({ business: "polar", key: "polar.first_visits", period: "week", target: 6, now: NOW });
    expect((await m.goalLights(["polar"], NOW)).find((l) => l.slot.key === "polar.first_visits")!.light).toBe("yellow"); // темп 2,57; 2 ≥ 60 %
  });

  it("моментальные: КП без ответа и долг считаются тем же кодом, что и ежедневная строка", async () => {
    const o = await order("2030-01-10", "500");
    await D().update(S().orders).set({ paid: "100" }).where(eq(S().orders.id, o.id));
    await D().insert(S().quotes).values({ orderId: o.id, number: "Q9", token: "t9", status: "sent", sentAt: at("2030-01-12"), lines: [] });
    await m.setGoal({ business: "homestory", key: "money.debt", period: "week", target: 300, now: NOW });
    await m.setGoal({ business: "homestory", key: "hs.quotes_unanswered", period: "week", target: 0, now: NOW });
    const ls = await m.goalLights(["homestory"], NOW);
    const debt = ls.find((l) => l.slot.key === "money.debt")!, q = ls.find((l) => l.slot.key === "hs.quotes_unanswered")!;
    expect(debt.value).toBe(400);
    expect(debt.light).toBe("red");
    expect(q.value).toBe(1);
    expect(q.light).toBe("red");
    expect(debt.value).toBe((await ov.receivables()).cents / 100);
  });

  it("цель прошлой недели переносится и помечена; новая цель текущей недели её заменяет; валидация", async () => {
    await m.setGoal({ business: "polar", key: "polar.revenue", period: "week", target: 100, now: new Date(NOW.getTime() - 7 * 86_400_000) });
    let rev = (await m.goalLights(["polar"], NOW)).find((l) => l.slot.key === "polar.revenue")!;
    expect(rev.target).toBe(100);
    expect(rev.carried).toBe(true);
    await m.setGoal({ business: "polar", key: "polar.revenue", period: "week", target: 200, now: NOW });
    await m.setGoal({ business: "polar", key: "polar.revenue", period: "week", target: 250, now: NOW }); // обновление, не дубль
    rev = (await m.goalLights(["polar"], NOW)).find((l) => l.slot.key === "polar.revenue")!;
    expect([rev.target, rev.carried]).toEqual([250, false]);
    expect(await D().select().from(S().goals)).toHaveLength(2);
    await expect(m.setGoal({ business: "polar", key: "polar.revenue", period: "week", target: -1, now: NOW })).rejects.toThrow(/не меньше нуля/);
    await expect(m.setGoal({ business: "homestory", key: "polar.revenue", period: "week", target: 1, now: NOW })).rejects.toThrow(/другому бизнесу/);
  });
});

describe("привязка к лаборатории и UTM", () => {
  it("пост, рассылка, сделка: lab_item_id, вариант, UTM; повтор обновляет; bindingsOf собирает по эксперименту", async () => {
    const item = crypto.randomUUID();
    const post = crypto.randomUUID();
    const b1 = await m.setBinding({ entityType: "post", entityId: post, labItemId: item, variant: "A", utm: { source: "Instagram", medium: "Social Post", campaign: "Зима 2030!" } });
    expect(b1).toMatchObject({ labItemId: item, variant: "A", utmSource: "instagram", utmMedium: "social_post", utmCampaign: "2030" });
    await m.setBinding({ entityType: "post", entityId: post, labItemId: item, variant: "B" });
    await m.setBinding({ entityType: "campaign", entityId: crypto.randomUUID(), labItemId: item, variant: "A" });
    await m.setBinding({ entityType: "deal", entityId: crypto.randomUUID(), labItemId: crypto.randomUUID() });
    expect((await m.getBinding("post", post))?.variant).toBe("B");
    expect(await m.bindingsOf(item)).toHaveLength(2);
    await expect(m.setBinding({ entityType: "post", entityId: post, labItemId: "не-uuid" })).rejects.toThrow(/Неверный идентификатор/);
    expect(m.withUtm("https://polar.example.com/book?x=1&utm_source=own", { utmSource: "ig", utmMedium: "post", utmCampaign: null, utmContent: "a" })).toBe("https://polar.example.com/book?x=1&utm_source=own&utm_medium=post&utm_content=a");
    await m.clearBinding("post", post);
    expect(await m.getBinding("post", post)).toBeNull();
  });
});
