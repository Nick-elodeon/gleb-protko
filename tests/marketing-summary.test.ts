/**
 * M0-4: goals form (`marketing_targets`) and the «Сводка» on current data: spend, CRM leads by deals.source/campaign, cost per lead,
 * by business; «Оба» only for the owner; money hidden from roles without `ads.read`.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }) }));

let dbm: typeof import("@/lib/db");
let auth: typeof import("@/lib/auth");
let targets: typeof import("@/lib/marketing/targets");
let summary: typeof import("@/lib/marketing/summary");
let scope: typeof import("@/lib/marketing/scope");
let ads: typeof import("@/lib/ads");
const D = () => dbm.db();
const DAY = 86_400_000;
const day = (n: number) => new Date(Date.now() - n * DAY).toISOString().slice(0, 10);
type Sess = import("@/lib/auth").Session;
let owner: Sess, mgrPolar: Sess, mgrHs: Sess, smm: Sess;

beforeAll(async () => {
  dbm = await import("@/lib/db"); auth = await import("@/lib/auth"); targets = await import("@/lib/marketing/targets");
  summary = await import("@/lib/marketing/summary"); scope = await import("@/lib/marketing/scope"); ads = await import("@/lib/ads");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await resetDb();
  const mk = async (email: string, role: "owner" | "manager" | "staff", job: "owner" | "manager" | "smm", businesses: ("polar" | "homestory")[]) => {
    const [u] = await D().insert(dbm.schema.users).values({ email, name: email, passwordHash: "x", role, job, businesses }).returning();
    return auth.sessionFromUser(u);
  };
  owner = await mk("o@t.l", "owner", "owner", ["polar", "homestory"]);
  mgrPolar = await mk("mp@t.l", "manager", "manager", ["polar"]);
  mgrHs = await mk("mh@t.l", "manager", "manager", ["homestory"]);
  smm = await mk("s@t.l", "staff", "smm", ["polar"]);
});

describe("marketing_targets", () => {
  it("defaults come from the assumptions table and are flagged «допущение»; Polar has no measure cost", async () => {
    const t = await targets.loadTargets(owner, "homestory");
    expect(t.values).toMatchObject({ marginPct: 40, avgCheckCents: 120_000, measureCostCents: 2_000, monthlyBudgetCents: 70_000, cplCents: null });
    expect(t.assumed).toMatchObject({ marginPct: true, measureCostCents: true, monthlyBudgetCents: true, cplCents: false });
    expect(t.resultMetric).toBe("cost_per_measure");
    expect((await targets.loadTargets(owner, "polar")).values).toMatchObject({ marginPct: 65, measureCostCents: null });
    expect((await targets.loadTargets(owner, "polar")).resultMetric).toBe("cost_per_booking");
  });

  it("owner saves: values stick, assumed flags clear, a re-save the same day updates (no duplicate rows), history by valid_from stays", async () => {
    const base = { cplCents: 1_200, costPerResultCents: 4_000, monthlyBudgetCents: 90_000, dailyCapCents: 3_500, avgCheckCents: 3_600, marginPct: 62.5, measureCostCents: null };
    await targets.saveTargets(owner, "polar", base, "2026-11-01");
    await targets.saveTargets(owner, "polar", { ...base, cplCents: 1_000 }, "2026-11-01");
    const t = await targets.loadTargets(owner, "polar", "2026-11-10");
    expect(t.values).toMatchObject({ cplCents: 1_000, costPerResultCents: 4_000, monthlyBudgetCents: 90_000, dailyCapCents: 3_500, marginPct: 62.5 });
    expect(t.assumed).toMatchObject({ cplCents: false, marginPct: false, monthlyBudgetCents: false });
    const [{ n }] = (await D().execute(sql`select count(*)::int n from marketing_targets where business = 'polar'`)) as unknown as { n: number }[];
    expect(n).toBe(3); // cpl, cost_per_booking, budget
    await targets.saveTargets(owner, "polar", { ...base, cplCents: 900 }, "2026-12-01");
    expect((await targets.loadTargets(owner, "polar", "2026-11-30")).values.cplCents).toBe(1_000); // the earlier version still applies before its successor
    expect((await targets.loadTargets(owner, "polar", "2026-12-02")).values.cplCents).toBe(900);
    const audit = (await D().execute(sql`select count(*)::int n from audit_log where entity_type = 'marketing_targets'`)) as unknown as { n: number }[];
    expect(audit[0].n).toBeGreaterThan(0);
    // another business is untouched
    expect((await targets.loadTargets(owner, "homestory")).values.cplCents).toBeNull();
  });

  it("clearing a value returns to the assumption; bad input is refused", async () => {
    const full = { cplCents: 1_200, costPerResultCents: null, monthlyBudgetCents: 50_000, dailyCapCents: null, avgCheckCents: null, marginPct: 70, measureCostCents: null };
    await targets.saveTargets(owner, "polar", full, "2026-11-01");
    await targets.saveTargets(owner, "polar", { ...full, marginPct: null }, "2026-11-01");
    const t = await targets.loadTargets(owner, "polar", "2026-11-02");
    expect(t.values.marginPct).toBe(65); expect(t.assumed.marginPct).toBe(true);
    await expect(targets.saveTargets(owner, "polar", { ...full, marginPct: 130 })).rejects.toThrow();
    await expect(targets.saveTargets(owner, "polar", { ...full, cplCents: -5 })).rejects.toThrow();
    await expect(targets.saveTargets(owner, "polar", { ...full, monthlyBudgetCents: 1_000, dailyCapCents: 2_000 })).rejects.toThrow(/Потолок/);
  });

  it("rights: manager reads his own business, never writes, never reads the other; SMM reads nothing", async () => {
    const v = { cplCents: 1, costPerResultCents: null, monthlyBudgetCents: null, dailyCapCents: null, avgCheckCents: null, marginPct: null, measureCostCents: null };
    await expect(targets.saveTargets(mgrPolar, "polar", v)).rejects.toMatchObject({ status: 403 });
    await expect(targets.saveTargets(smm, "polar", v)).rejects.toMatchObject({ status: 403 });
    expect((await targets.loadTargets(mgrPolar, "polar")).business).toBe("polar");
    await expect(targets.loadTargets(mgrPolar, "homestory")).rejects.toMatchObject({ status: 403 });
    await expect(targets.loadTargets(smm, "polar")).rejects.toMatchObject({ status: 403 });
  });
});

describe("marketingSummary", () => {
  async function seed() {
    // Polar: 100 € API on day(1) + 30 € CSV on day(2); HomeStory: 50 € CSV; one unassigned CSV 8 €
    await D().execute(sql`insert into ad_insights_daily (id, day, campaign_id, campaign_name, business, spend, impressions, clicks, leads, messages) values (${`${day(1)}:p`}, ${day(1)}, 'p', 'polar api', 'polar', 100, 1000, 40, 4, 1)`);
    await ads.importAdRows([{ date: day(2), campaignId: "pc", campaignName: "x", adsetId: null, adId: "pa", adName: "pa", creativeName: null, spendCents: 3_000, impressions: 100, reach: 80, clicks: 5, purchases: 0, purchaseValueCents: 0, leads: 1, frequency: 1, currency: "EUR" }], { business: "polar" });
    await ads.importAdRows([{ date: day(2), campaignId: "hc", campaignName: "h", adsetId: null, adId: "ha", adName: "ha", creativeName: null, spendCents: 5_000, impressions: 100, reach: 80, clicks: 5, purchases: 0, purchaseValueCents: 0, leads: 1, frequency: 1, currency: "EUR" }], { business: "homestory" });
    await ads.importAdRows([{ date: day(2), campaignId: "uc", campaignName: "u", adsetId: null, adId: "ua", adName: "ua", creativeName: null, spendCents: 800, impressions: 10, reach: 8, clicks: 1, purchases: 0, purchaseValueCents: 0, leads: 0, frequency: 1, currency: "EUR" }], { business: null });
    const mkDeal = async (business: "polar" | "homestory", source: string | null, campaign: string | null, n: number) => {
      const [c] = await D().insert(dbm.schema.contacts).values({ name: `c${Math.random()}`, businesses: [business] } as never).returning();
      for (let i = 0; i < n; i++) await D().insert(dbm.schema.deals).values({ business, contactId: c.id, title: "d", stage: "new", source: source as never, campaign });
    };
    await mkDeal("polar", "meta_lead", null, 3); // ad leads
    await mkDeal("polar", "instagram", "Лёд-1", 1); // campaign set → ad lead
    await mkDeal("polar", "phone", null, 2); // not ad
    await mkDeal("homestory", "meta_lead", null, 2);
  }

  it("Polar view: spend (API beats CSV only for the same day — both days counted), CRM ad leads, cost per lead; no HomeStory numbers", async () => {
    await seed();
    const ms = scope.resolveMarketingScope(mgrPolar, "homestory", undefined);
    const s = await summary.marketingSummary(mgrPolar, ms, 7);
    expect(s.money).toBe(true);
    expect(s.blocks).toHaveLength(1);
    expect(s.blocks[0]).toMatchObject({ business: "polar", spendCents: 13_000, crmAdLeads: 4, crmAllLeads: 6, cplCents: null, platformLeads: 6 }); // B6: 4 заявки — цену не показываем (от 5);
    expect(s.total).toBeNull();
    expect(s.unassigned).toBeNull();
    expect(JSON.stringify(s)).not.toContain("homestory");
  });

  it("«Оба» for the owner: totals add spend and leads, cost per lead stays per business, unassigned shown separately", async () => {
    await seed();
    const s = await summary.marketingSummary(owner, scope.resolveMarketingScope(owner, "all", undefined), 7);
    expect(s.blocks.map((b) => b.business)).toEqual(["polar", "homestory"]);
    expect(s.blocks[1]).toMatchObject({ spendCents: 5_000, crmAdLeads: 2, cplCents: null });
    expect(s.total).toEqual({ spendCents: 13_000 + 5_000 + 800, crmAdLeads: 6 });
    expect(s.unassigned?.spendCents).toBe(800);
    const one = await summary.marketingSummary(owner, scope.resolveMarketingScope(owner, "homestory", undefined), 7);
    expect(one.blocks).toHaveLength(1); expect(one.total).toBeNull(); expect(one.unassigned).toBeNull();
  });

  it("a manager passing a forged `all` scope object still gets only his business and no total", async () => {
    await seed();
    const forged = { scope: "all", biz: ["polar", "homestory"], options: ["polar", "homestory", "all"], replaced: false, isAll: true } as import("@/lib/marketing/scope").MarketingScope;
    const s = await summary.marketingSummary(mgrHs, forged, 7);
    expect(s.blocks.map((b) => b.business)).toEqual(["homestory"]);
    expect(s.unassigned).toBeNull();
  });

  it("SMM: money hidden, no ad table is read", async () => {
    await seed();
    const s = await summary.marketingSummary(smm, scope.resolveMarketingScope(smm, "polar", undefined), 7);
    expect(s).toMatchObject({ money: false, blocks: [], total: null, unassigned: null });
  });

  it("the budget line follows the target (assumption flagged until the owner saves it)", async () => {
    await seed();
    const ms = scope.resolveMarketingScope(owner, "polar", undefined);
    expect((await summary.marketingSummary(owner, ms, 7)).blocks[0].budget).toMatchObject({ monthlyCents: 70_000, assumed: true });
    await targets.saveTargets(owner, "polar", { cplCents: 3_000, costPerResultCents: null, monthlyBudgetCents: 20_000, dailyCapCents: null, avgCheckCents: null, marginPct: null, measureCostCents: null });
    const b = (await summary.marketingSummary(owner, ms, 7)).blocks[0];
    expect(b.budget).toMatchObject({ monthlyCents: 20_000, assumed: false });
    expect(b.targetCplCents).toBe(3_000);
  });
});
