/**
 * M4-5 (critic P1-17): only /32 and /64, never a /24; term 14–30 days and removal through «Решения»; not Performance Max; ≤ 500 per
 * campaign; no IPs at all before the LIA; the Google call is the exact `campaignCriteria:mutate` with `ipBlock` (fake Google, no network);
 * the report counts the clicks cut.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { approver, OWNER_ID, owner } from "./ads-actions-setup";
import { mkUsers } from "./meta-setup";
import { forceFlag } from "./ads-actions-setup";
import { googleMutServer } from "./fixtures/ads/google-mut";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));

let dbm: typeof import("@/lib/db"), X: typeof import("@/lib/ads/protect/ipx"), HI: typeof import("@/lib/ads/protect/hits"), F: typeof import("@/lib/auth/flags"), GM: typeof import("@/lib/ads/actions/google-mutator");
const D = () => dbm.db();
const DAY = 86_400_000;
const NOW = new Date();

beforeAll(async () => { dbm = await import("@/lib/db"); X = await import("@/lib/ads/protect/ipx"); HI = await import("@/lib/ads/protect/hits"); F = await import("@/lib/auth/flags"); GM = await import("@/lib/ads/actions/google-mutator"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); F.clearFeatureFlagCache(); });
afterEach(() => { GM.setGoogleMutateFetch(null); GM.setGoogleTokenSource(null); });

async function setup(o: { pmax?: boolean; lia?: boolean } = {}) {
  await mkUsers();
  const { db, schema } = await import("@/lib/db");
  await db().insert(schema.users).values({ id: "00000000-0000-4000-8000-0000000000c1", email: "ap@test.local", name: "Анна", passwordHash: "x", role: "manager", job: "manager", businesses: ["polar"], canApprove: true, approveLimitCents: 30_000 }).onConflictDoNothing();
  await db().insert(schema.adAccounts).values({ platform: "google", externalId: "1234567890", name: "G", currency: "EUR", timezone: "Europe/Riga", mutationsMode: "live", isTest: true, credentialId: "00000000-0000-4000-8000-00000000cccc" });
  const [obj] = await db().insert(schema.adsObjects).values({ platform: "google", accountId: "1234567890", level: "campaign", externalId: "901", campaignExternalId: "901", business: "polar", name: "prc_google_search", status: "ENABLED", budgetDailyCents: 1500, budgetResource: "campaign", fingerprint: "fp", flags: o.pmax ? { pmax: true } : {}, objective: o.pmax ? "PERFORMANCE_MAX" : "SEARCH" }).returning();
  await forceFlag("ads.actions", true); await forceFlag("ads.actions.google", true);
  if (o.lia !== false) await HI.setLia(OWNER_ID, true, "v1");
  const url = "https://polar.lv/?gclid=g1&utm_campaign=prc_google_search";
  for (let i = 0; i < 5; i++) await HI.recordHit({ business: "polar", url, ip: "85.254.10.17", at: new Date(NOW.getTime() - (i + 1) * 3_600_000) });
  for (let i = 0; i < 3; i++) await HI.recordHit({ business: "polar", url, ip: "2001:db8:aa:bb::7", at: new Date(NOW.getTime() - (i + 1) * 3_600_000) });
  // mobile CGNAT: the same /24 with many different addresses, 1 click each
  for (let i = 0; i < 10; i++) await HI.recordHit({ business: "polar", url, ip: `85.254.10.${100 + i}`, at: new Date(NOW.getTime() - 3_600_000) });
  const [a] = await db().insert(schema.adsAlerts).values({ business: "polar", platform: "google", accountId: "1234567890", objectExternalId: "901", objectName: obj.name, level: "alarm", windowFrom: new Date(NOW.getTime() - DAY), windowTo: NOW, dedupeKey: "a1",
    signals: [{ code: "S2", on: true, value: 5, threshold: 3, text: "повторы" }, { code: "S4", on: true, value: 0.6, threshold: 0.5, text: "ночь" }] }).returning();
  const server = googleMutServer({ campaigns: { "901": { status: "ENABLED", budget: "customers/1234567890/campaignBudgets/77", micros: "15000000" } } });
  GM.setGoogleMutateFetch(server.fetch);
  GM.setGoogleTokenSource(async () => "tok");
  return { obj, alert: a, server };
}

describe("pure", () => {
  it("only exact addresses; a busy /24 never becomes an exclusion; own IP refused; 500 limit", () => {
    const r = X.pickExclusions([{ ip: "85.254.10.17", clicks: 5 }, { ip: "85.254.10.18", clicks: 1 }, { ip: "10.0.0.1", clicks: 9 }, { ip: "2001:db8:aa:bb::7", clicks: 3 }], { minClicks: 3, active: 0, whitelisted: (ip) => ip === "10.0.0.1", already: new Set() });
    expect(r.ok.map((x) => x.cidr)).toEqual(["85.254.10.17/32", "2001:db8:aa:bb::/64"]);
    expect(r.refused.map((x) => x.why)).toEqual(expect.arrayContaining(["свой адрес (белый список)", "меньше 3 кликов"]));
    expect(r.ok.every((x) => HI.isAllowedExclusion(x.cidr))).toBe(true);
    expect(X.pickExclusions([{ ip: "1.1.1.1", clicks: 5 }], { minClicks: 3, active: 500, whitelisted: () => false, already: new Set() }).refused[0].why).toMatch(/500/);
  });
});

describe("flow", () => {
  it("propose → approve → Google `ipBlock` /32 and /64 on the campaign; the term is 14–30 days; removal through «Решения»", async () => {
    const { alert, server } = await setup();
    const p = await X.proposeIpExclusions(approver(), alert.id, NOW);
    expect(p.count).toBe(2);
    const rows = await D().select().from(dbm.schema.adsIpExclusions);
    expect(rows.map((r) => r.cidr).sort()).toEqual(["2001:db8:aa:bb::/64", "85.254.10.17/32"]);
    expect(rows.every((r) => r.ttlDays >= 14 && r.ttlDays <= 30)).toBe(true);
    expect(rows.some((r) => r.cidr.endsWith("/24"))).toBe(false);
    const [ap] = await D().select().from(dbm.schema.approvals).where(eq(dbm.schema.approvals.id, p.approvalId));
    expect(ap.kind).toBe("ads.ip_exclude");
    expect(JSON.stringify(ap.preview)).not.toContain("85.254.10.17"); // masked in the preview
    const { decide } = await import("@/lib/approvals/service");
    const r = await decide({ userId: OWNER_ID }, p.approvalId, "approve");
    expect(r.settled).toBe("done");
    const muts = server.calls.filter((c) => c.path === "campaignCriteria:mutate");
    expect(muts.map((c) => (c.body.operations as { create: { ipBlock: { ipAddress: string }; negative: boolean } }[])[0].create)).toEqual(expect.arrayContaining([
      expect.objectContaining({ negative: true, ipBlock: { ipAddress: "85.254.10.17" } }), expect.objectContaining({ ipBlock: { ipAddress: "2001:db8:aa:bb::/64" } }),
    ]));
    const active = await D().select().from(dbm.schema.adsIpExclusions);
    expect(active.every((x) => x.status === "active" && x.criterionResource)).toBe(true);
    // the term comes → a removal «Решение» (not an automatic removal)
    await D().update(dbm.schema.adsIpExclusions).set({ expiresAt: new Date(NOW.getTime() + 3_600_000), criterionResource: "customers/1234567890/campaignCriteria/901~555" });
    expect(await X.proposeDueRemovals(NOW)).toBe(1);
    expect(await X.proposeDueRemovals(NOW)).toBe(0);
    const [rem] = await D().select().from(dbm.schema.approvals).where(eq(dbm.schema.approvals.kind, "ads.ip_exclude")).orderBy(dbm.schema.approvals.createdAt);
    expect(rem).toBeTruthy();
    const all = await D().select().from(dbm.schema.approvals).where(eq(dbm.schema.approvals.kind, "ads.ip_exclude"));
    const removal = all.find((x) => (x.payload as { op: string }).op === "remove")!;
    await decide({ userId: OWNER_ID }, removal.id, "approve");
    expect(server.calls.filter((c) => c.path === "campaignCriteria:mutate" && (c.body.operations as { remove?: string }[])[0].remove)).toHaveLength(2);
    expect((await D().select().from(dbm.schema.adsIpExclusions)).every((x) => x.status === "removed")).toBe(true);
    const rep = await X.ipExclusionReport("polar");
    expect(rep.cut).toBe(8); // 5 + 3 clicks of the excluded addresses
  });
  it("Performance Max → refused", async () => {
    const { alert } = await setup({ pmax: true });
    await expect(X.proposeIpExclusions(approver(), alert.id, NOW)).rejects.toThrow(/Performance Max/);
  });
  it("no LIA → no IPs, nothing to exclude", async () => {
    const { alert } = await setup({ lia: false });
    await expect(X.proposeIpExclusions(approver(), alert.id, NOW)).rejects.toThrow(/LIA/);
  });
  it("the mutator itself refuses a /24", async () => {
    const { server } = await setup();
    await expect(GM.googleMutator.mutate({ token: "t", account: { externalId: "1234567890", currency: "EUR", timezone: "Europe/Riga" }, throttle: {} as never }, { level: "campaign", externalId: "901" }, { op: "ip_block", action: "add", cidr: "85.254.10.0/24" }, { requestKey: "k" })).rejects.toThrow(/точный адрес/);
    expect(server.calls.filter((c) => c.path === "campaignCriteria:mutate")).toHaveLength(0);
    void owner;
  });
});
