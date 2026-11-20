/**
 * Close of a month (П4, W2): the snapshot freezes the AD MONEY inside the result, the VAT policy it was counted under and the profit of each business;
 * later changes of the cabinet data, of a platform bill or of `finance.ads_vat_refundable` do not move a closed month.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { useTestEnv } from "./setup-db";
import { resetAiDb } from "./ai-setup";
import { apiRow } from "./helpers/seed";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set() {}, delete() {} }),
  headers: async () => new Headers({ "user-agent": "Mozilla/5.0", "x-nonce": "test-nonce" }),
}));

let dbm: typeof import("@/lib/db");
let C: typeof import("@/lib/reports/close");
let PNL: typeof import("@/lib/reports/pnl");
let AP: typeof import("@/lib/approvals");
let settings: typeof import("@/lib/settings");
let flags: typeof import("@/lib/auth/flags");
const D = () => dbm.db();
const NOW = new Date("2026-11-20T10:00:00+02:00");
const M = "2026-10";
let ownerId = "";

const owner = () => ({
  userId: ownerId, role: "owner", name: "o", job: "owner", businesses: ["polar", "homestory"],
  flags: { finance: true, health: false, export: false, approve: true }, approveLimitCents: null, features: {},
}) as unknown as import("@/lib/auth").Session;

beforeAll(async () => {
  dbm = await import("@/lib/db"); C = await import("@/lib/reports/close"); PNL = await import("@/lib/reports/pnl"); AP = await import("@/lib/approvals");
  settings = await import("@/lib/settings"); flags = await import("@/lib/auth/flags");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await resetAiDb();
  flags.clearFeatureFlagCache(); settings.clearSettingsCache();
  const [o] = await D().insert(dbm.schema.users).values({ email: "owner@t.local", name: "Владелец", passwordHash: "x", role: "owner" }).returning();
  ownerId = o.id;
  const [c] = await D().insert(dbm.schema.contacts).values({ name: "Клиент", businesses: ["polar", "homestory"] }).returning();
  const pay = (business: string, euro: number, day: string) => D().insert(dbm.schema.payments).values({ business, contactId: c.id, amount: String(euro), kind: "payment", paidAt: new Date(`${day}T10:00:00+02:00`), note: "x", bookingId: "b-1" } as never);
  await pay("homestory", 1000, "2026-10-12"); await pay("polar", 400, "2026-10-03");
  await D().insert(dbm.schema.expenses).values({ business: "homestory", status: "confirmed", spentOn: "2026-10-05", amountCents: 10_000, category: "materials", supplier: "Ткани" } as never);
  await apiRow("2026-10-10", "homestory", "h1", { spend: 200 });
});

async function close() {
  const o = owner();
  const r = await C.requestClose(o, M, { now: NOW });
  await AP.decide(o, r.approvalId, "approve");
  return (await C.getClose(M))!;
}

describe("the snapshot of a closed month holds the ad money and the profit", () => {
  it("closed with the default VAT policy: ads with VAT inside the expenses, profit per business, the label", async () => {
    const row = await close();
    expect(row.status).toBe("closed");
    const s = row.snapshot as import("@/lib/reports/close").CloseSnapshotV2;
    expect(s.ads).toMatchObject({ cents: 24_200, netCents: 20_000, vatCents: 4_200, source: "cabinet", refundable: false });
    expect(s.cash.expensesCents).toBe(10_000 + 24_200); // ads are INSIDE the expenses of the snapshot
    expect(s.cash.resultCents).toBe(140_000 - 10_000 - 24_200);
    expect(s.profit).toMatchObject({ totalCents: s.cash.resultCents, polarCents: 40_000, homestoryCents: 100_000 - 10_000 - 24_200, unallocatedCents: 0, label: "≈, допущение: НДС с рекламы не возвращается" });
    expect(s.profit!.polarCents + s.profit!.homestoryCents - s.profit!.unallocatedCents).toBe(s.profit!.totalCents);
    expect(s.cash.resultCents).toBe((await PNL.loadPnl(M, "cash", "both", NOW)).resultCents);
    // та же прибыль лежит в своей колонке: по бизнесам, с рекламой и допущением про НДС
    const ps = row.profitSnapshot!;
    expect(ps.totalProfitCents).toBe(s.profit!.totalCents);
    expect(ps.byBusiness.polar.profitCents).toBe(40_000);
    expect(ps.byBusiness.homestory).toMatchObject({ revenueCents: 100_000, adsSpendCents: 24_200, profitCents: 100_000 - 10_000 - 24_200 });
    expect(ps.assumptions).toMatchObject({ adsVatRefundable: false, label: "≈, допущение: НДС с рекламы не возвращается" });
  });

  it("frozen: a late cabinet row, a new platform bill and a flipped VAT policy move the live P&L but not the snapshot", async () => {
    const row = await close();
    const frozen = JSON.stringify(row.snapshot);
    await apiRow("2026-10-20", "homestory", "h1", { spend: 500 }); // a late sync
    await settings.setSetting("finance.ads_vat_refundable", true);
    const live = await PNL.loadPnl(M, "cash", "both", NOW);
    expect(live.ads.cents).toBe(70_000); // 700 € without VAT, refundable
    expect(live.resultCents).not.toBe((row.snapshot as { cash: { resultCents: number } }).cash.resultCents);
    expect(JSON.stringify((await C.getClose(M))!.snapshot)).toBe(frozen);
  });

  it("the approval card tells the owner that ads are inside the result and that VAT is an assumption", async () => {
    await D().delete(dbm.schema.expenses).where((await import("drizzle-orm")).eq(dbm.schema.expenses.status, "draft"));
    const o = owner();
    const r = await C.requestClose(o, M, { now: NOW });
    const [a] = await D().select().from(dbm.schema.approvals).where((await import("drizzle-orm")).eq(dbm.schema.approvals.id, r.approvalId));
    const rows = (a.preview as { rows: [string, string][] }).rows;
    const ads = rows.find(([k]) => k.startsWith("В расходах реклама"));
    expect(ads?.[1]).toMatch(/242,00.*с НДС.*допущение/);
  });
});
