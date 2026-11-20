/**
 * `lib/numbers` on a database (03-spec §10.2 П4): B1 (Meta and Google never added up), B2 (file rows are not counted twice in «По данным
 * объявлений»), `received` without the Altegio estimate, `ownerLine`, `costPerLead`, and the reconciliation with the SQL of
 * 01-numbers-truth §4 (the same queries, run on the test data, give the same numbers as the functions).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { apiRow, adRows, mkDeal, mkPayment, seedUsers } from "./helpers/seed";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let N: typeof import("@/lib/numbers");
let repo: typeof import("@/lib/ads/repo");
let overview: typeof import("@/lib/overview");
const D = () => dbm.db();
const TODAY = "2026-11-20";
const ALL = { biz: ["polar", "homestory"] as ("polar" | "homestory")[], unassigned: true };
const sp = (s: string) => s.replace(/\s/g, " ");
const rows = async <T,>(q: ReturnType<typeof sql>) => (await D().execute(q)) as unknown as T[];

beforeAll(async () => { dbm = await import("@/lib/db"); N = await import("@/lib/numbers"); repo = await import("@/lib/ads/repo"); overview = await import("@/lib/overview"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); });

async function google(date: string, business: "polar" | "homestory", spend: number, leads: number) {
  await D().execute(sql`insert into ads_stats_daily (platform, account_id, level, object_external_id, campaign_external_id, business, date, source, spend_cents, currency, impressions, clicks, leads, platform_results)
    values ('google', 'g_t', 'campaign', ${`g-${business}`}, ${`g-${business}`}, ${business}, ${date}, 'api', ${Math.round(spend * 100)}, 'EUR', 5000, 100, ${leads}, ${leads})`);
}

/** The demo of the audit in miniature: Meta API 100 € / 40 results, Google 50 € / 70 conversions, a file that overlaps the API and a file for a day without API. */
async function adsData() {
  await apiRow("2026-11-10", "polar", "m1", { spend: 100, leads: 40 });
  await google("2026-11-10", "polar", 50, 70);
  await adRows([
    { date: "2026-11-10", business: "polar", campaignId: "csv-c", adId: "f1", spendCents: 3_000, leads: 5 }, // same day as the API: NOT in the totals
    { date: "2026-11-12", business: "polar", campaignId: "csv-c", adId: "f2", spendCents: 2_000, leads: 4 }, // a day without API: counted
  ]);
}

describe("B1: Meta results and Google conversions are never one number", () => {
  it("platformResults returns them apart and has no total", async () => {
    await adsData();
    const r = N.platformResults(ALL, N.resolveRange("30d", TODAY, "yesterday"));
    const { meta, google: g } = await r;
    expect(meta.value).toBe(44); // 40 + 4 of the counted file row
    expect(g.value).toBe(70);
    expect(meta.source).toMatch(/Meta/); expect(g.source).toMatch(/конверсии/);
    expect(Object.keys(await r).sort()).toEqual(["google", "meta"]);
    // the repo-level sum without a platform is exactly the thing the screens used to print as «Заявки и переписки»
    expect((await repo.adsTotals(ALL, "2026-10-21", "2026-11-19")).leads).toBe(114);
    const byP = await repo.adsTotalsByPlatform(ALL, "2026-10-21", "2026-11-19");
    expect([byP.meta.leads, byP.google.leads]).toEqual([44, 70]);
  });
  it("adsDaySummary (metrics ads_leads / ads_cpl): leads of Meta only, the price uses Meta spend", async () => {
    await adsData();
    expect(await repo.adsDaySummary("polar", "2026-11-10")).toMatchObject({ spendCents: 15_000, metaSpendCents: 10_000, leads: 40 });
  });
  it("overview.kpis adLeads = Meta results, spend = Meta + Google", async () => {
    await adsData();
    const k = await overview.kpis(["polar"], new Date("2026-11-09T22:00:00Z"), new Date("2026-11-19T22:00:00Z"));
    expect(k.polar.spend).toBe(170);
    expect(k.polar.adLeads).toBe(44);
  });
});

describe("B2: «По данным объявлений» does not count file rows twice", () => {
  it("the report sums rows of the totals only; the shadowed file rows are returned apart", async () => {
    await adsData();
    const owner = (await seedUsers()).owner;
    const r = await repo.loadAdReport(owner, { days: 30, today: TODAY });
    const meta = await repo.adsTotals(ALL, r.from, r.to, "meta");
    expect(Math.round(r.report.overview.spend * 100)).toBe(meta.spendCents); // 120 €, not 150 €
    expect(meta.spendCents).toBe(12_000);
    expect(r.fileOnly).toEqual({ spendCents: 3_000, leads: 5, rows: 1 });
    // the raw drill-down still has every file row (nothing is hidden), the default of loadAdRows is unchanged
    expect((await repo.loadAdRows(ALL, r.from, r.to)).map((x) => x.adId).sort()).toEqual(["f1", "f2", "m1:ad"]);
    expect((await repo.loadAdRows(ALL, r.from, r.to, { counted: true })).map((x) => x.adId).sort()).toEqual(["f2", "m1:ad"]);
    expect((await repo.loadAdRows(ALL, r.from, r.to, { fileOnly: true })).map((x) => x.adId)).toEqual(["f1"]);
  });
  it("«to» is a Riga day (not the UTC date) when no day is given", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-11-19T23:30:00Z")); // 20.11 01:30 in Riga, still 19.11 in UTC
      const owner = (await seedUsers()).owner;
      expect((await repo.loadAdReport(owner, { days: 7 })).to).toBe("2026-11-20");
    } finally { vi.useRealTimers(); }
  });
});

describe("adSpend: one definition, Meta and Google as parts, net or gross", () => {
  it("net spend = in_totals (file row of an API day is out); gross adds the assumed VAT with a caveat", async () => {
    await adsData();
    const range = N.resolveRange("30d", TODAY, "yesterday");
    const net = await N.adSpend(ALL, range);
    expect(net.value).toBe(17_000);
    expect(net.parts.map((p) => p.value)).toEqual([12_000, 5_000]);
    expect(net.period.label).toBe("21.10–19.11");
    expect(net.source).toMatch(/без НДС/);
    expect(net.asOf).toBe("2026-11-12");
    const gross = await N.adSpend(ALL, range, { vat: "gross" });
    expect(gross.value).toBe(Math.round(12_000 * 1.21) + Math.round(5_000 * 1.21));
    expect(gross.caveat).toMatch(/НДС/); expect(gross.source).toMatch(/допущение 21 %/);
  });
  it("the same window on every screen gives the same number (SQL of the truth doc, §4)", async () => {
    await adsData();
    const range = N.resolveRange("14d", TODAY, "yesterday"); // 06.11–19.11
    const [q] = await rows<{ s: string }>(sql`select sum(spend_cents)::text as s from ads_daily_v where in_totals and date between ${range.from} and ${range.to}`);
    expect((await N.adSpend(ALL, range)).value).toBe(Number(q.s));
  });
});

describe("adsHeadline: what /marketing and /ads print as the first line", () => {
  it("spend → CRM leads, cabinets' results apart, price null below 5 CRM leads; same numbers as the single functions", async () => {
    await adsData();
    await mkDeal("polar", { source: "meta_lead", at: "2026-11-11" });
    const range = N.resolveRange("14d", TODAY, "yesterday");
    const h = await N.adsHeadline(ALL, range);
    expect(h.spend.value).toBe(17_000);
    expect(h.leads.value).toBe(1);
    expect(h.platform.meta.value).toBe(44); expect(h.platform.google.value).toBe(70);
    expect(h.cost.value).toBeNull();
    expect(h.cost.reason).toMatch(/мало заявок/);
    // enough CRM leads: the price is spend ÷ CRM leads, not ÷ the cabinets' 114
    for (let i = 0; i < 4; i++) await mkDeal("polar", { campaign: "К", at: "2026-11-12" });
    const h5 = await N.adsHeadline(ALL, range);
    expect(h5.leads.value).toBe(5);
    expect(h5.cost.value).toBe(3_400);
  });
});

describe("crmLeads and costPerLead (B6: comparable numerator and denominator)", () => {
  it("fromAds = deals with a Lead Ads source or a campaign (the SQL of §4); new people count once", async () => {
    const a = await mkDeal("polar", { source: "meta_lead", at: "2026-11-17" });
    await mkDeal("homestory", { campaign: "Окна", at: "2026-11-17" });
    await mkDeal("polar", { at: "2026-11-18" }); // not from ads
    await mkDeal("polar", { contactId: a.contactId, source: "meta_lead", at: "2026-11-18" }); // second deal of the same person
    const range = N.resolveRange("14d", TODAY, "yesterday");
    const [q] = await rows<{ n: number }>(sql`select count(*)::int as n from deals where (source = 'meta_lead' or campaign is not null) and created_at >= '2026-11-05 22:00+00' and created_at < '2026-11-19 22:00+00'`);
    expect((await N.crmLeads(ALL, range, { fromAds: true })).value).toBe(q.n);
    expect(q.n).toBe(3);
    expect((await N.crmLeads(ALL, range)).value).toBe(3); // three PEOPLE (the fourth deal is a known person)
    expect((await N.crmLeads({ biz: ["polar"], unassigned: false }, range)).value).toBe(2);
  });
  it("a price is not made of different periods or scopes, nor from fewer than 5 leads", async () => {
    const range = N.resolveRange("14d", TODAY, "yesterday");
    const mk = (v: number, scope = "polar", r = range): import("@/lib/numbers").Num => ({ value: v, unit: v > 100 ? "eur" : "count", period: N.periodOf(r), source: "x", scope });
    const spend = { ...mk(108_601), unit: "eur" as const }, few = { ...mk(1), unit: "count" as const }, enough = { ...mk(10), unit: "count" as const };
    expect(N.costPerLead(spend, few)).toMatchObject({ value: null, reason: expect.stringMatching(/цену покажем от 5/) });
    expect(N.costPerLead(spend, enough).value).toBe(10_860);
    expect(N.costPerLead(spend, { ...enough, scope: "homestory" })).toMatchObject({ value: null, reason: expect.stringMatching(/не совпадают/) });
    expect(N.costPerLead(spend, { ...enough, period: N.periodOf(N.resolveRange("30d", TODAY)) }).value).toBeNull();
    expect(N.costPerLead(spend, enough, { unlinkedShare: 0.5 })).toMatchObject({ value: null });
    expect(N.costPerLead(spend, enough, { unlinkedShare: 0.2 }).value).toBe(10_860);
    expect(N.costReasonText(N.costPerLead(spend, few))).toMatch(/мало заявок/);
  });
});

describe("received: the payment journal only; the Altegio estimate is a separate line", () => {
  it("1415 + 915 stays 1415 (the SQL of §4) and the estimate is 915", async () => {
    const { contactId } = await mkDeal("polar", { at: "2026-11-01" });
    await mkPayment("polar", contactId, 1_000, "2026-11-05");
    await mkPayment("polar", contactId, 415, "2026-11-06");
    await mkPayment("polar", contactId, -15, "2026-11-07", { kind: "refund" });
    await D().execute(sql`insert into payments (business, contact_id, amount, kind, paid_at, voided_at) values ('polar', ${contactId}, 999, 'payment', '2026-11-08T10:00:00Z', now())`); // voided: out
    await mkPayment("polar", contactId, 5, "2026-10-30"); // before the month
    for (const [id, amount] of [["alt1", "500"], ["alt2", "415"]]) {
      await D().execute(sql`insert into bookings (id, starts_at, status, amount, origin) values (${id}, '2026-11-09T10:00:00Z', 'attended', ${amount}, 'altegio')`);
    }
    await D().execute(sql`insert into bookings (id, starts_at, status, amount, origin) values ('alt3', '2026-11-09T11:00:00Z', 'attended', 60, 'altegio')`);
    await D().execute(sql`insert into payments (business, contact_id, amount, kind, paid_at, booking_id) values ('polar', ${contactId}, 60, 'payment', '2026-11-09T12:00:00Z', 'alt3')`); // paid visit: no estimate for it (and its 60 is a payment)
    const range = N.resolveRange("mtd", TODAY, "today");
    const rec = await N.received(["polar"], range);
    const [q] = await rows<{ s: string }>(sql`select sum(amount)::text as s from payments where voided_at is null and paid_at >= '2026-10-31 22:00+00' and paid_at < '2026-11-20 22:00+00'`);
    expect(rec.value).toBe(Math.round(Number(q.s) * 100)); // 1000 + 415 − 15 + 60 = 1460 €
    expect(rec.value).toBe(146_000);
    const est = await N.altegioUnpaidEstimate(["polar"], range);
    expect(est.value).toBe(91_500);
    expect(est.source).toMatch(/оценка/);
    expect(est.caveat).toMatch(/не поступления/i);
    expect(await N.altegioUnpaidEstimate(["homestory"], range)).toMatchObject({ value: 0 });
    // W2: `bizRevenue().cents` is money that came (= `received`); the estimate is only `altegioCents`
    const br = await overview.bizRevenue("polar", ...Object.values(N.rangeBounds(range)) as [Date, Date]);
    expect(br.cents).toBe(146_000);
    expect(br.altegioCents).toBe(91_500);
  });
  it("revenueNet takes a payment of an invoice as net/total of the invoice", async () => {
    const { contactId } = await mkDeal("polar", { at: "2026-11-01" });
    const [inv] = await D().insert(dbm.schema.invoices).values({ business: "polar", contactId, vat: { mode: "included", rate: 21 }, netCents: 10_000, vatCents: 2_100, totalCents: 12_100, status: "paid" } as never).returning();
    await mkPayment("polar", contactId, 121, "2026-11-05", { invoiceId: inv.id });
    await mkPayment("polar", contactId, 50, "2026-11-06");
    const range = N.resolveRange("mtd", TODAY, "today");
    expect((await N.revenueNet(["polar"], range)).value).toBe(10_000 + 5_000);
    expect((await N.received(["polar"], range)).value).toBe(17_100);
  });
});

describe("owed (definition v1) and ownerLine", () => {
  async function hsOrder(total: number, paid: number, stage: string, n: number) {
    const { contactId } = await mkDeal("homestory", { at: "2026-11-01" });
    await D().insert(dbm.schema.orders).values({ number: n, kind: "sewing", contactId, total: String(total), paid: String(paid), stage } as never);
  }
  it("owed = HomeStory orders balance, not cancelled; late = ready/done (the SQL of §4)", async () => {
    await hsOrder(925, 0, "ready", 1); await hsOrder(140, 0, "in_work", 2); await hsOrder(300, 300, "done", 3); await hsOrder(777, 0, "cancelled", 4);
    const o = await N.owedV1(["polar", "homestory"], TODAY);
    const [q] = await rows<{ s: string }>(sql`select sum(total-paid)::text as s from orders where stage <> 'cancelled' and total > paid`);
    expect(o.value).toBe(Math.round(Number(q.s) * 100));
    expect(o.value).toBe(106_500);
    expect(o).toMatchObject({ lateCents: 92_500, orders: 2 });
    expect(o.period.label).toBe("на 20.11");
    expect((await N.owedV1(["polar"], TODAY)).value).toBe(0);
  });
  it("ownerLine: four numbers with periods and sources; money by today, ads by yesterday; the same figures as the single functions", async () => {
    await adsData();
    const u = await seedUsers();
    const { contactId } = await mkDeal("polar", { source: "meta_lead", at: "2026-11-17" });
    await mkPayment("polar", contactId, 200, "2026-11-12");
    await hsOrder(500, 100, "in_work", 11);
    const line = await N.ownerLine(u.owner, TODAY);
    expect(line.received).toMatchObject({ value: 20_000 });
    expect(line.received!.period.label).toBe("01.11–20.11");
    expect(line.owed).toMatchObject({ value: 40_000 });
    expect(line.leads!.value).toBe(2); // two people: the Polar lead and the HomeStory order contact
    expect(line.ads!.spend.value).toBe(17_000);
    expect(line.ads!.spend.period.label).toBe("06.11–19.11"); // ONE default window of ad money: 14 days by yesterday
    expect(line.ads!.leads.value).toBe(1);
    expect(line.ads!.cost.value).toBeNull(); // 1 lead < 5
    expect(line.ads!.cost.reason).toMatch(/цену покажем от 5/);
    expect(line.ranges.money.to).toBe("2026-11-20"); expect(line.ranges.ads.to).toBe("2026-11-19");
    for (const n of [line.received, line.owed, line.leads, line.ads!.spend, line.ads!.leads]) { expect(n!.period.label).toBeTruthy(); expect(n!.source).toBeTruthy(); }
    // the same number as the function the «Реклама» and «Деньги» screens call with the same window
    expect(line.ads!.spend.value).toBe((await N.adSpend(ALL, N.resolveRange("14d", TODAY, "yesterday"))).value);
    expect(line.received!.value).toBe((await N.received(["polar", "homestory"], N.resolveRange("mtd", TODAY, "today"))).value);
  });
  it("rights are checked inside: SMM gets no money and no ads, a Polar manager without finance flag gets no money", async () => {
    await adsData();
    const u = await seedUsers();
    const smm = await N.ownerLine(u.smm, TODAY);
    expect(smm.received).toBeNull(); expect(smm.owed).toBeNull(); expect(smm.ads).toBeNull();
    const mgr = await N.ownerLine(u.mgrPolar, TODAY);
    expect(mgr.received).toBeNull(); // no finance flag
    expect(mgr.ads!.spend.value).toBe(17_000); // ads.read yes, scope = his business only
    const hs = await N.ownerLine(u.mgrHs, TODAY);
    expect(hs.ads!.spend.value).toBe(0);
  });
});
