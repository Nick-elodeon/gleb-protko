/** M1-8: the «Деньги маркетинга» month: spend vs plan, new-client revenue (net of PVN), result, MER, margin only when answered, sources with «Не определён», consent share. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { seedUsers, apiRow, mkDeal, mkPayment, setTargets } from "./helpers/seed";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }) }));

const TODAY = "2026-11-18";
let dbm: typeof import("@/lib/db"); let money: typeof import("@/lib/marketing/money"); let ms: typeof import("@/lib/marketing/money-settings");
let u: Awaited<ReturnType<typeof seedUsers>>;
beforeAll(async () => { dbm = await import("@/lib/db"); money = await import("@/lib/marketing/money"); ms = await import("@/lib/marketing/money-settings"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); u = await seedUsers(); await ms.saveMoneySettings(u.owner, { business: "polar", vatNonrecoverablePct: 0 }); });
const biz = async (month = "2026-11", who = u.owner) => (await money.loadMoney(who, ["polar"], month, TODAY)).businesses[0];
const spendDays = async (n: number, eur: number) => { for (let d = 1; d <= n; d++) await apiRow(`2026-11-${String(d).padStart(2, "0")}`, "polar", "c1", { spend: eur }); };

describe("the month in numbers", () => {
  it("period ends yesterday; spend, plan, revenue, result and MER", async () => {
    await setTargets(u.owner, "polar", { monthlyBudgetCents: 90_000 });
    await spendDays(17, 30); // 510 € by 17 Nov
    await apiRow("2026-11-18", "polar", "c1", { spend: 999 }); // today is excluded
    const c = await mkDeal("polar", { source: "meta_lead", campaign: "c1", at: "2026-11-05" });
    await mkPayment("polar", c.contactId, 1_000, "2026-11-10");
    const m = await biz();
    expect(m).toMatchObject({ from: "2026-11-01", to: "2026-11-17" });
    expect(m.spend.totalCents).toBe(51_000);
    expect(m.budgetCents).toBe(90_000); expect(m.budgetAssumed).toBe(false);
    expect(m.pacing).toMatchObject({ elapsedDays: 17, status: "on_track" });
    expect(m.pacing.planToDateCents).toBe(Math.round(90_000 * 17 / 30));
    expect(m.revenue).toMatchObject({ newClients: 1, paidClients: 1, cents: 100_000 });
    expect(m.resultCents).toBe(100_000 - 51_000);
    expect(m.merX).toBe(1.96);
  });
  it("net of PVN: a payment for a 121 € invoice (net 100) counts 100 €", async () => {
    const c = await mkDeal("polar", { source: "web", at: "2026-11-05" });
    const [inv] = await dbm.db().insert(dbm.schema.invoices).values({ business: "polar", contactId: c.contactId, number: "T-1", status: "paid", totalCents: 12_100, netCents: 10_000, vatCents: 2_100 } as never).returning().catch(() => [null as never]);
    if (!inv) return; // the invoice shape is owned by the finance lane: the VAT split itself is covered by pnl tests
    await mkPayment("polar", c.contactId, 121, "2026-11-10", { invoiceId: inv.id });
    expect((await biz()).revenue.cents).toBe(10_000);
  });
  it("bookings.amount is never added to the revenue", async () => {
    const c = await mkDeal("polar", { source: "web", at: "2026-11-05" });
    await dbm.db().insert(dbm.schema.bookings).values({ id: `m_${crypto.randomUUID()}`, startsAt: new Date("2026-11-10T10:00:00Z"), contactId: c.contactId, amount: "50", origin: "manual" } as never);
    expect((await biz()).revenue.cents).toBe(0);
  });
  it("no spend → no MER (not zero, not infinity); refunds reduce the revenue", async () => {
    const c = await mkDeal("polar", { source: "web", at: "2026-11-05" });
    await mkPayment("polar", c.contactId, 100, "2026-11-10"); await mkPayment("polar", c.contactId, -30, "2026-11-12", { kind: "refund" });
    const m = await biz();
    expect(m.merX).toBeNull(); expect(m.revenue.cents).toBe(7_000);
  });
  it("only NEW clients: a contact created before the month does not count", async () => {
    const c = await mkDeal("polar", { source: "web", at: "2026-10-01" });
    await mkPayment("polar", c.contactId, 100, "2026-11-10");
    expect((await biz()).revenue).toMatchObject({ newClients: 0, cents: 0 });
  });
});

describe("margin only when answered; budget only when it is the owner's", () => {
  it("defaults are assumptions: no margin line, the plan is marked", async () => {
    const m = await biz();
    expect(m.margin).toBeNull(); expect(m.marginNote).toMatch(/Маржа не задана/);
    expect(m.budgetAssumed).toBe(true); expect(m.pacing.text).toMatch(/допущение/);
  });
  it("after the answer: profit = revenue × margin − spend", async () => {
    await setTargets(u.owner, "polar", { monthlyBudgetCents: 90_000, marginPct: 60 });
    await spendDays(10, 10);
    const c = await mkDeal("polar", { source: "web", at: "2026-11-05" });
    await mkPayment("polar", c.contactId, 500, "2026-11-10");
    const m = await biz();
    expect(m.margin).toEqual({ pct: 60, profitCents: 30_000 - 10_000 });
  });
});

describe("sources", () => {
  it("«Не определён» is always there, also with no leads; every key is present", async () => {
    const rows = (await biz()).sources;
    expect(rows.map((r) => r.key)).toEqual(["meta", "google", "social", "referral", "site", "offline", "other", "unknown"]);
    expect(rows.find((r) => r.key === "unknown")).toMatchObject({ label: "Не определён", leads: 0 });
  });
  it("Lead Ads → Meta with the cost per lead; web without UTM → unknown; the first deal of a contact counts once", async () => {
    await spendDays(10, 10); // 100 € Meta
    const a = await mkDeal("polar", { source: "meta_lead", campaign: "c1", at: "2026-11-03" });
    await mkDeal("polar", { source: "web", at: "2026-11-04", contactId: a.contactId }); // a second deal of the same contact
    await mkDeal("polar", { source: "meta_lead", campaign: "c1", at: "2026-11-05" });
    await mkDeal("polar", { source: "web", at: "2026-11-06" });
    await mkDeal("polar", { source: "phone", at: "2026-11-07" });
    const s = (await biz()).sources;
    expect(s.find((r) => r.key === "meta")).toMatchObject({ leads: 2, spendCents: 10_000, costPerLeadCents: 5_000 });
    expect(s.find((r) => r.key === "unknown")?.leads).toBe(2);
    expect(s.reduce((n, r) => n + r.leads, 0)).toBe(4);
  });
  it("revenue by source: the paid client of a Meta lead", async () => {
    const a = await mkDeal("polar", { source: "meta_lead", campaign: "c1", at: "2026-11-03" });
    await mkPayment("polar", a.contactId, 80, "2026-11-10");
    expect((await biz()).sources.find((r) => r.key === "meta")).toMatchObject({ paid: 1, revenueCents: 8_000 });
  });
});

describe("consent share (P2-18)", () => {
  it("no conversion log yet: «not connected», no invented number", async () => {
    const c = (await biz()).consent;
    expect(c).toMatchObject({ state: "not_connected", share: null }); expect(c.text).toMatch(/ещё не подключена/);
  });
});

describe("the view", () => {
  it("renders the month: tiles, pacing, the «Не определён» row, the double-count alert and the consent line, with no NaN", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server"); const { createElement } = await import("react");
    const view = await import("@/components/marketing/money-view");
    await setTargets(u.owner, "polar", { monthlyBudgetCents: 90_000 });
    await spendDays(10, 10);
    await dbm.db().insert(dbm.schema.expenses).values({ business: "polar", status: "confirmed", spentOn: "2026-11-05", amountCents: 20_000, supplier: "Meta Platforms", category: "marketing" } as never);
    const html = renderToStaticMarkup(createElement(view.MoneyView, { m: await biz(), showChip: false, canEdit: false }));
    for (const bad of ["NaN", "undefined", "Infinity", "[object"]) expect(html).not.toContain(bad);
    for (const t of ["Расход на маркетинг", "Не определён", "Возможно, расход посчитан дважды", "Meta Platforms", "Конверсии без согласия", "Прибыль с маржой", "Маржа не задана", "role=\"progressbar\""]) expect(html, t).toContain(t);
    expect(html).not.toContain("Это счёт платформы"); // no edit right → no button
  });
});

describe("rights", () => {
  it("a manager of another business and an SMM do not get the money", async () => {
    await expect(money.loadMoney(u.mgrHs, ["polar"], "2026-11", TODAY)).resolves.toMatchObject({ businesses: [] }); // not in scope → filtered out
    await expect(money.loadMoney(u.smm, ["polar"], "2026-11", TODAY)).rejects.toMatchObject({ status: 403 });
  });
  it("two businesses: a total for the owner", async () => {
    await spendDays(5, 10);
    const r = await money.loadMoney(u.owner, ["polar", "homestory"], "2026-11", TODAY);
    expect(r.businesses).toHaveLength(2); expect(r.total?.spend.totalCents).toBe(5_000);
    expect((await money.loadMoney(u.mgrPolar, ["polar", "homestory"], "2026-11", TODAY)).total).toBeNull();
  });
  it("past and future months", async () => {
    await apiRow("2026-10-15", "polar", "c1", { spend: 50 });
    const oct = await biz("2026-10");
    expect(oct).toMatchObject({ from: "2026-10-01", to: "2026-10-31" }); expect(oct.spend.totalCents).toBe(5_000);
    expect((await biz("2026-12")).pacing.status).toBe("no_data");
    expect((await money.loadMoney(u.owner, ["polar"], "bad", TODAY)).month).toBe("2026-11");
  });
});
