/**
 * «Прибыль» (П4, W2; B4/B7 of 01-numbers-truth): ad money is INSIDE the profit, counted once (the cabinet OR the platform's own bill, never both), under ONE VAT
 * policy `settings.finance.ads_vat_refundable` (default: VAT on ads is not returned → «≈, допущение»). The profit of the screen is the P&L of the report.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";
import { apiRow, adRows, seedUsers } from "./helpers/seed";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let N: typeof import("@/lib/numbers");
let settings: typeof import("@/lib/settings");
let pnl: typeof import("@/lib/reports/pnl");
const D = () => dbm.db();
const NOW = new Date("2026-11-20T10:00:00+02:00");
const TODAY = "2026-11-20";
const M = "2026-10"; // a whole month
type Biz = "polar" | "homestory";

beforeAll(async () => { dbm = await import("@/lib/db"); N = await import("@/lib/numbers"); settings = await import("@/lib/settings"); pnl = await import("@/lib/reports/pnl"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); settings.clearSettingsCache(); });

let contactId = "";
async function pay(business: Biz, euro: number, day: string) {
  if (!contactId) { const [c] = await D().insert(dbm.schema.contacts).values({ name: "Клиент", businesses: ["polar", "homestory"] }).returning(); contactId = c.id; }
  await D().insert(dbm.schema.payments).values({ business, contactId, amount: String(euro), kind: "payment", paidAt: new Date(`${day}T10:00:00+02:00`) } as never);
}
async function expense(o: { business: Biz | null; day: string; amount: number; vat?: number; supplier?: string; category?: string; platformInvoice?: boolean }) {
  const [e] = await D().insert(dbm.schema.expenses).values({
    business: o.business, status: "confirmed", spentOn: o.day, amountCents: o.amount, vatCents: o.vat ?? 0, supplier: o.supplier ?? "Поставщик", category: o.category ?? "materials", platformInvoice: o.platformInvoice ?? false,
  } as never).returning();
  return e;
}
const refundable = (v: boolean) => settings.setSetting("finance.ads_vat_refundable", v);
const P = (biz: Biz[], month = M) => N.profit(biz, month, TODAY, NOW);

/** HomeStory: revenue 1000 €, expense 100 €, Meta cabinet 200 € in October. */
async function homestoryMonth() {
  await pay("homestory", 1000, "2026-10-12");
  await expense({ business: "homestory", day: "2026-10-05", amount: 10_000 });
  await apiRow("2026-10-10", "homestory", "h1", { spend: 120 });
  await apiRow("2026-10-11", "homestory", "h1", { spend: 80 });
}

describe("B4: the profit includes the ad money", () => {
  it("revenue − expenses − ads; the default policy adds VAT that is not returned and says so", async () => {
    await homestoryMonth();
    const p = await P(["homestory"]);
    expect(p.revenueCents).toBe(100_000);
    expect(p.adsNetCents).toBe(20_000);
    expect(p.adsVatCents).toBe(4_200); // 21 % by default (no accountant answer yet)
    expect(p.adsCents).toBe(24_200);
    expect(p.expensesCents).toBe(10_000 + 24_200); // ads are a part of the expenses
    expect(p.value).toBe(100_000 - 10_000 - 24_200);
    expect(p.approx).toBe(true);
    expect(p.label).toBe("≈, допущение: НДС с рекламы не возвращается");
    expect(p.caveat).toBe(p.label);
    expect(p.source).toBe("платежи минус расходы и реклама");
    expect(p.period.label).toBe("01.10–31.10");
  });
  it("ads_vat_refundable = true: ads without VAT, the label says why", async () => {
    await homestoryMonth();
    await refundable(true);
    const p = await P(["homestory"]);
    expect(p.adsCents).toBe(20_000);
    expect(p.value).toBe(100_000 - 10_000 - 20_000);
    expect(p.label).toMatch(/НДС возвращается/);
  });
  it("the screen profit IS the cash report of the P&L: same result, ads as a line with its documents", async () => {
    await homestoryMonth();
    const p = await P(["homestory"]);
    const r = await pnl.loadPnl(M, "cash", "homestory", NOW);
    expect(p.value).toBe(r.resultCents);
    const line = r.expenses.lines.find((l) => l.key === "ads")!;
    expect(line.cents).toBe(r.ads.cents);
    expect(line.docs.reduce((a, d) => a + d.cents, 0)).toBe(line.cents); // drill-down = total
    expect(line.docs[0]).toMatchObject({ kind: "ads", business: "homestory" });
    expect(r.expenses.totalCents).toBe(r.expenses.lines.reduce((a, l) => a + l.cents, 0));
    expect(r.expenses.adsCents).toBe(line.cents);
  });
  it("no ads: no label, nothing assumed; Polar has no cabinet", async () => {
    await homestoryMonth();
    await pay("polar", 300, "2026-10-03");
    const p = await P(["polar"]);
    expect(p.value).toBe(30_000);
    expect(p.adsCents).toBe(0);
    expect(p.label).toBeNull();
    expect(p.approx).toBe(false);
    expect(p.adsSource).toBe("none");
  });
  it("the cabinet of the current month ends YESTERDAY (today is incomplete)", async () => {
    await apiRow("2026-11-19", "homestory", "h1", { spend: 50 });
    await apiRow("2026-11-20", "homestory", "h1", { spend: 999 });
    await refundable(true);
    const p = await P(["homestory"], "2026-11");
    expect(p.adsNetCents).toBe(5_000);
  });
});

describe("B7: the same euro is counted once (cabinet OR the platform's bill)", () => {
  it("a bill of the platform for the business and month REPLACES the cabinet of that platform, never adds to it", async () => {
    await homestoryMonth();
    await expense({ business: "homestory", day: "2026-10-31", amount: 24_200, vat: 4_200, supplier: "Meta Platforms Ireland", category: "marketing", platformInvoice: true });
    const p = await P(["homestory"]);
    expect(p.adsSource).toBe("bill");
    expect(p.adsNetCents).toBe(20_000); // the bill without VAT
    expect(p.adsCents).toBe(24_200); // not returned: the whole bill
    expect(p.value).toBe(100_000 - 10_000 - 24_200); // not 24 200 twice
    await refundable(true);
    const q = await P(["homestory"]);
    expect(q.adsCents).toBe(20_000);
    expect(q.value).toBe(100_000 - 10_000 - 20_000);
    // the bill is not an ordinary expense line
    const r = await pnl.loadPnl(M, "cash", "homestory", NOW);
    expect(r.expenses.lines.map((l) => l.key).sort()).toEqual(["ads", "materials"]);
  });
  it("a marketing expense of «Google Ads» that the owner did not mark is still a platform bill (B4); the other platform stays on its cabinet", async () => {
    await homestoryMonth();
    await expense({ business: "homestory", day: "2026-10-20", amount: 6_050, vat: 1_050, supplier: "Google Ads", category: "marketing" });
    await D().execute((await import("drizzle-orm")).sql`insert into ads_stats_daily (platform, account_id, level, object_external_id, campaign_external_id, business, date, source, spend_cents, currency, impressions, clicks, leads, platform_results)
      values ('google', 'g_t', 'campaign', 'g1', 'g1', 'homestory', '2026-10-15', 'api', 5000, 'EUR', 100, 10, 0, 0)`);
    await refundable(true);
    const p = await P(["homestory"]);
    expect(p.adsSource).toBe("mixed");
    expect(p.adsCents).toBe(20_000 /* Meta cabinet */ + 5_000 /* the Google bill without VAT, not the cabinet's 50 € on top */);
    expect(p.expensesCents).toBe(10_000 + 25_000);
  });
  it("a SHARED bill (no business) does not replace anything: the cabinets stay and the bill is shown as a control", async () => {
    await homestoryMonth();
    await expense({ business: null, day: "2026-10-31", amount: 24_200, vat: 4_200, supplier: "Meta Platforms Ireland", category: "marketing", platformInvoice: true });
    await refundable(true);
    const r = await pnl.loadPnl(M, "cash", "both", NOW);
    expect(r.ads.cents).toBe(20_000);
    expect(r.ads.source).toBe("cabinet");
    expect(r.ads.sharedBills).toHaveLength(1);
    expect(r.expenses.totalCents).toBe(10_000 + 20_000);
  });
  it("a bill of another month does not touch the cabinet of this month", async () => {
    await homestoryMonth();
    await expense({ business: "homestory", day: "2026-09-30", amount: 12_100, vat: 2_100, supplier: "Meta Platforms", category: "marketing", platformInvoice: true });
    await refundable(true);
    expect((await P(["homestory"])).adsSource).toBe("cabinet");
  });
  it("input VAT: a platform bill counts as deductible VAT only when the VAT is returned", async () => {
    await homestoryMonth();
    await expense({ business: "homestory", day: "2026-10-31", amount: 24_200, vat: 4_200, supplier: "Meta Platforms Ireland", category: "marketing", platformInvoice: true });
    expect((await pnl.loadPnl(M, "cash", "homestory", NOW)).vat.inputCents).toBe(0);
    await refundable(true);
    expect((await pnl.loadPnl(M, "cash", "homestory", NOW)).vat.inputCents).toBe(4_200);
  });
});

describe("the businesses add up to the total", () => {
  it("both = Polar + HomeStory − what belongs to nobody (shared expense, cabinet bound to no business)", async () => {
    await homestoryMonth();
    await pay("polar", 400, "2026-10-04");
    await expense({ business: "polar", day: "2026-10-06", amount: 5_000 });
    await expense({ business: null, day: "2026-10-07", amount: 3_000 }); // shared
    await adRows([{ date: "2026-10-09", business: null, campaignId: "u1", adId: "ua", spendCents: 6_000 }]); // cabinet bound to nobody
    await refundable(true);
    const [both, polar, hs] = await Promise.all([P(["polar", "homestory"]), P(["polar"]), P(["homestory"])]);
    expect(polar.value).toBe(40_000 - 5_000);
    expect(hs.value).toBe(100_000 - 10_000 - 20_000);
    expect(both.value).toBe(polar.value! + hs.value! - 3_000 - 6_000);
    expect(both.pnl.ads.unassignedCents).toBe(6_000);
    expect(polar.pnl.ads.unassignedCents).toBe(0);
  });
});

describe("ownerLine: the 5th number «Прибыль ≈» with the assumption", () => {
  it("month by today, ad money inside, the label travels with the number; no right to ads or money → no profit", async () => {
    const u = await seedUsers();
    await pay("homestory", 500, "2026-11-10");
    await apiRow("2026-11-12", "homestory", "h1", { spend: 100 });
    const line = await N.ownerLine(u.owner, TODAY);
    expect(line.profit?.value).toBe(50_000 - 12_100);
    expect(line.profit?.label).toBe("≈, допущение: НДС с рекламы не возвращается");
    expect(line.profit?.period.label).toBe("01.11–20.11");
    const smm = await N.ownerLine(u.smm, TODAY);
    expect(smm.profit ?? null).toBeNull();
    const hsMgr = await N.ownerLine(u.mgrHs, TODAY); // a manager without the «finances» flag: no money, so no profit either
    expect(hsMgr.profit ?? null).toBeNull();
    expect((await N.ownerLine(u.owner, TODAY, { business: "homestory" })).profit?.scope).toBe("homestory");
  });
});

describe("«Итог месяца»: one sentence", () => {
  it("verdict words", () => {
    const row = (name: string, resultCents: number, adsCents = 0, before = resultCents + adsCents) => ({ name, resultCents, adsCents, resultBeforeAdsCents: before, hasData: true });
    const v = (...a: Parameters<typeof N.verdictOf>) => N.verdictOf(...a).replace(/\s/g, " ");
    expect(v([row("Polar", 10_000), row("HomeStory", 20_000)], 30_000)).toBe("Оба бизнеса в плюсе: вместе ≈ 300 €.");
    expect(v([row("Polar", -108_601, 108_601, 5_000), row("HomeStory", 50_000)], -58_601)).toBe("HomeStory в плюсе, Polar в минусе из-за рекламы 1 086 €.");
    expect(v([row("Polar", -5_000), row("HomeStory", 50_000)], 45_000)).toBe("HomeStory в плюсе, Polar в минусе: расходы больше выручки.");
    expect(v([{ name: "Polar", resultCents: 0, adsCents: 0, resultBeforeAdsCents: 0, hasData: false }], 0)).toBe("Платежей и расходов за месяц пока нет.");
  });
  it("monthResult from the database: businesses side by side, rights checked, owed and received per business", async () => {
    const u = await seedUsers();
    await homestoryMonth();
    await pay("polar", 400, "2026-10-04");
    const r = await N.monthResult(u.owner, M, TODAY, NOW);
    expect(r?.businesses.map((b) => b.business)).toEqual(["polar", "homestory"]);
    expect(r?.businesses[1].received.value).toBe(100_000);
    expect(r?.total.value).toBe((r?.businesses[0].profit.value ?? 0) + (r?.businesses[1].profit.value ?? 0) - (r?.unallocatedCents ?? 0));
    expect(r?.verdict).toMatch(/в плюсе/);
    expect(await N.monthResult(u.smm, M, TODAY, NOW)).toBeNull();
  });
});
