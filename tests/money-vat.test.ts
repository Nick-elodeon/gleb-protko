/** M1-8 (P1-14): spend in «Деньги» = platform spend × (1 + non-recoverable VAT); default 21 % marked as an assumption; payer_entity; E3 off for different entities. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";
import { sql } from "drizzle-orm";
import { withVat, e3Enabled, DEFAULT_VAT_PCT } from "@/lib/marketing/vat";
import { seedUsers, apiRow, setTargets } from "./helpers/seed";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }) }));

describe("withVat (pure)", () => {
  it("no answer: 21 % and «допущение»", () => {
    expect(withVat(10_000, null, null)).toEqual({ cents: 12_100, vatCents: 2_100, pct: DEFAULT_VAT_PCT, assumed: true, included: false });
    expect(withVat(10_000, { vatNonrecoverablePct: null }, { vatIncludedInSpend: null }).assumed).toBe(true);
  });
  it("the accountant's answer: that share, not an assumption; 0 % is an answer too", () => {
    expect(withVat(10_000, { vatNonrecoverablePct: 12 }, null)).toMatchObject({ cents: 11_200, pct: 12, assumed: false });
    expect(withVat(10_000, { vatNonrecoverablePct: 0 }, null)).toMatchObject({ cents: 10_000, vatCents: 0, assumed: false });
  });
  it("the platform figure already includes VAT: nothing is added", () => {
    expect(withVat(10_000, null, { vatIncludedInSpend: true })).toEqual({ cents: 10_000, vatCents: 0, pct: 0, assumed: false, included: true });
  });
  it("rounding: 1 cent at 21 % rounds to 0, 3 cents to 1", () => {
    expect(withVat(1, null, null).vatCents).toBe(0); expect(withVat(3, null, null).vatCents).toBe(1); expect(withVat(0, null, null).cents).toBe(0);
  });
  it("E3 only when BOTH businesses are explicitly the same entity", () => {
    expect(e3Enabled({ sameLegalEntity: true }, { sameLegalEntity: true })).toBe(true);
    for (const [a, b] of [[true, false], [true, null], [null, null], [false, false]] as const) expect(e3Enabled({ sameLegalEntity: a }, { sameLegalEntity: b })).toBe(false);
    expect(e3Enabled(null, null)).toBe(false);
  });
});

describe("on the screen (database)", () => {
  let dbm: typeof import("@/lib/db"); let money: typeof import("@/lib/marketing/money"); let ms: typeof import("@/lib/marketing/money-settings");
  let u: Awaited<ReturnType<typeof seedUsers>>;
  const TODAY = "2026-11-18";
  beforeAll(async () => { dbm = await import("@/lib/db"); money = await import("@/lib/marketing/money"); ms = await import("@/lib/marketing/money-settings"); });
  afterAll(async () => { await dbm.closeDb(); });
  beforeEach(async () => { await resetDb(); u = await seedUsers(); for (let d = 1; d <= 10; d++) await apiRow(`2026-11-${String(d).padStart(2, "0")}`, "polar", "c1", { spend: 100 }); }); // 1000 € on Meta
  const load = async () => (await money.loadMoney(u.owner, ["polar"], "2026-11", TODAY)).businesses[0];

  it("no answer: 1 000 € becomes 1 210 €, marked as an assumption", async () => {
    const m = await load();
    const meta = m.spend.platforms.find((p) => p.platform === "meta")!;
    expect(meta).toMatchObject({ rawCents: 100_000, vatCents: 21_000, cents: 121_000, vatAssumed: true });
    expect(m.spend).toMatchObject({ adsCents: 121_000, totalCents: 121_000, vatCents: 21_000, vatPct: 21, vatAssumed: true });
  });
  it("the owner answers 0 %: the assumption flag goes away; a manager cannot answer", async () => {
    await expect(ms.saveMoneySettings(u.mgrPolar, { business: "polar", vatNonrecoverablePct: 0 })).rejects.toMatchObject({ status: 403 });
    await ms.saveMoneySettings(u.owner, { business: "polar", vatNonrecoverablePct: 0 });
    const m = await load();
    expect(m.spend).toMatchObject({ totalCents: 100_000, vatCents: 0, vatPct: 0, vatAssumed: false });
    await expect(ms.saveMoneySettings(u.owner, { business: "polar", vatNonrecoverablePct: 120 })).rejects.toMatchObject({ httpStatus: 422 });
  });
  it("payer_entity: «VAT already in the platform figure» removes the surcharge", async () => {
    await expect(ms.saveMoneySettings(u.owner, { business: "polar", payer: { platform: "meta", payerEntity: "SIA Polar Recovery", vatIncludedInSpend: true } })).rejects.toMatchObject({ httpStatus: 422 }); // no cabinet yet: nowhere to keep the payer
    await dbm.db().execute(sql`insert into ad_accounts (platform, external_id, name, default_business) values ('meta', 'act_1', 'Polar', 'polar')`);
    await ms.saveMoneySettings(u.owner, { business: "polar", payer: { platform: "meta", payerEntity: "SIA Polar Recovery", vatIncludedInSpend: true } });
    expect((await dbm.db().execute(sql`select payer_entity from ad_accounts`))[0]).toMatchObject({ payer_entity: "SIA Polar Recovery" });
    const m = await load();
    expect(m.spend.totalCents).toBe(100_000);
    expect(m.spend.platforms.find((p) => p.platform === "meta")).toMatchObject({ vatIncluded: true, vatAssumed: false });
    expect(m.payers).toEqual([{ platform: "meta", payerEntity: "SIA Polar Recovery", vatIncludedInSpend: true }]);
  });
  it("E3 is off by default and on only when both businesses answered «одно юрлицо»", async () => {
    expect((await load()).e3.enabled).toBe(false);
    await ms.saveMoneySettings(u.owner, { business: "polar", sameLegalEntity: true });
    expect((await load()).e3.enabled).toBe(false);
    await ms.saveMoneySettings(u.owner, { business: "homestory", sameLegalEntity: true });
    expect((await load()).e3).toMatchObject({ enabled: true });
    await ms.saveMoneySettings(u.owner, { business: "homestory", sameLegalEntity: false });
    expect((await load()).e3.enabled).toBe(false);
  });
  it("manual Google spend gets VAT too, and the platform invoice flag keeps the expense out of the spend", async () => {
    const manual = await import("@/lib/marketing/manual-spend");
    await manual.saveManualSpend(u.owner, { business: "polar", platform: "google", periodFrom: "2026-11-02", periodTo: "2026-11-08", spendCents: 7_000 }, TODAY);
    const [e1] = await dbm.db().insert(dbm.schema.expenses).values({ business: "polar", status: "confirmed", spentOn: "2026-11-05", amountCents: 20_000, supplier: "Google Ads", category: "marketing" } as never).returning();
    const [e2] = await dbm.db().insert(dbm.schema.expenses).values({ business: "polar", status: "confirmed", spentOn: "2026-11-06", amountCents: 5_000, supplier: "Печать флаеров", category: "marketing" } as never).returning();
    let m = await load();
    expect(m.spend.platforms.find((p) => p.platform === "google")).toMatchObject({ rawCents: 7_000, cents: 8_470, origin: "manual" });
    // B4: a marketing expense of Google / Meta is the platform's own bill: shown as a hint, NOT added a second time
    expect(m.spend.otherCents).toBe(5_000);
    expect(m.spend.doubleCount.map((d) => d.id)).toEqual([e1.id]);
    await ms.setPlatformInvoice(u.owner, e1.id, true);
    m = await load();
    expect(m.spend.otherCents).toBe(5_000); expect(m.spend.doubleCount).toEqual([]);
    expect(m.spend.totalCents).toBe(121_000 + 8_470 + 5_000);
    void e2;
  });
});
