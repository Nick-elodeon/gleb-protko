/**
 * M3-13 «Тестовая среда» + M3-2 Google mutations (fixtures only): live mode needs a passed test mutation and the owner's step-up;
 * the «тест» mark survives a re-sync; the Google mutator speaks the REST contract (status / amount_micros / negatives, validateOnly),
 * never retries, maps 5xx → unknown and 429 → rejected, and is behind its own flag.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { setupActions, author, owner, OWNER_ID } from "./ads-actions-setup";
import { googleMutServer } from "./fixtures/ads/google-mut";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { adsSyncMeta: "ads-sync-meta" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));

let dbm: typeof import("@/lib/db"), S: typeof import("@/lib/ads/actions/service"), ARM: typeof import("@/lib/ads/actions/arming"), AP: typeof import("@/lib/approvals/service"), http: typeof import("@/lib/integrations/http"), F: typeof import("@/lib/auth/flags"), G: typeof import("@/lib/ads/actions/google-mutator");
const D = () => dbm.db();
const step = () => ({ ...owner(), stepUpUntil: Date.now() + 60_000 });

beforeAll(async () => {
  dbm = await import("@/lib/db"); S = await import("@/lib/ads/actions/service"); ARM = await import("@/lib/ads/actions/arming"); AP = await import("@/lib/approvals/service");
  http = await import("@/lib/integrations/http"); F = await import("@/lib/auth/flags"); G = await import("@/lib/ads/actions/google-mutator");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); F.clearFeatureFlagCache(); });
afterEach(() => { http.setMetaFetch(null); G.setGoogleMutateFetch(null); G.setGoogleTokenSource(null); });

const acct = async () => (await D().select().from(dbm.schema.adAccounts).where(eq(dbm.schema.adAccounts.externalId, "act_111")))[0];
/** M3 review: «тест» only on a ≤ 5 €/day campaign — make the local c1 a 1 €/day test campaign. */
const smallC1 = async () => { await D().update(dbm.schema.adsObjects).set({ budgetDailyCents: 100 }).where(eq(dbm.schema.adsObjects.externalId, "c1")); };

describe("test environment and arming", () => {
  it("a live cabinet starts in test mode: only the «тест» campaign may change; live needs a passed test and the owner's step-up", async () => {
    const { server, id } = await setupActions({ mode: "test", isTest: false });
    const a = await acct();
    await expect(ARM.setMutationsMode(step(), a.id, "live")).rejects.toThrow(/Сначала проверьте/);
    await expect(S.prepareAction(author(), { objectId: id("s1"), kind: "pause" })).rejects.toThrow(/тестовом режиме/);
    await expect(ARM.setTestMark(owner(), { campaignObjectId: id("c1"), test: true })).rejects.toThrow(/кодом/);
    // M3 review: a real 20 €/day campaign cannot be declared «тест» (that would open live money in test mode)
    await expect(ARM.setTestMark(step(), { campaignObjectId: id("c1"), test: true })).rejects.toThrow(/до 5 €/);
    await smallC1();
    await ARM.setTestMark(step(), { campaignObjectId: id("c1"), test: true });
    const p = await S.prepareAction(author(), { objectId: id("s1"), kind: "pause" }); // s1 belongs to the test campaign c1
    await AP.decide({ userId: OWNER_ID }, p.approvalId, "approve");
    const [row] = await D().select().from(dbm.schema.adsActions).where(eq(dbm.schema.adsActions.id, p.actionId));
    expect(row).toMatchObject({ status: "ok", isTest: true });
    expect(server.posts()).toHaveLength(1);
    await expect(ARM.setMutationsMode(author() as never, a.id, "live")).rejects.toThrow(/владелец/);
    await expect(ARM.setMutationsMode(owner(), a.id, "live")).rejects.toThrow(/2FA/);
    const live = await ARM.setMutationsMode(step(), a.id, "live");
    expect(live).toMatchObject({ mutationsMode: "live", mutationsArmedBy: OWNER_ID });
    const au = await D().select().from(dbm.schema.auditLog).where(eq(dbm.schema.auditLog.entityType, "ad_account"));
    expect(au.length).toBeGreaterThan(0);
  });

  it("the «тест» mark survives a re-sync of the structure", async () => {
    const { id } = await setupActions();
    await smallC1();
    await ARM.setTestMark(step(), { campaignObjectId: id("c1"), test: true });
    const { upsertObjects } = await import("@/lib/ads/sync/shared");
    const obj = { level: "campaign" as const, externalId: "c1", parentExternalId: null, campaignExternalId: "c1", name: "obj c1", status: "ACTIVE", effectiveStatus: "ACTIVE", objective: null, bidStrategy: null, budgetDailyCents: 2000, budgetLifetimeCents: null, budgetResource: "campaign" as const, learningState: null, creative: null, fingerprint: "x", flags: { startTime: null } };
    await upsertObjects(await acct(), [obj]);
    const [o] = await D().select().from(dbm.schema.adsObjects).where(eq(dbm.schema.adsObjects.id, id("c1")));
    expect(o.flags).toMatchObject({ test: true, startTime: null });
  });
});

describe("M3 review: arming", () => {
  it("a test action closed WITHOUT a request (object already in the wanted state) does not unlock live", async () => {
    const { id } = await setupActions({ mode: "test", isTest: false });
    await smallC1();
    await ARM.setTestMark(step(), { campaignObjectId: id("c1"), test: true });
    const p = await S.prepareAction(author(), { objectId: id("a1"), kind: "pause" });
    // simulate «already paused» on the platform: mark the action ok without a call (attempts 0)
    await D().update(dbm.schema.adsActions).set({ status: "ok", executedAt: new Date() }).where(eq(dbm.schema.adsActions.id, p.actionId));
    expect(await ARM.testPassed("meta")).toBe(false);
    await expect(ARM.setMutationsMode(step(), (await acct()).id, "live")).rejects.toThrow(/Сначала проверьте/);
  });
});

describe("Google mutator (REST fixtures)", () => {
  const ctx = (externalId = "123-456-7890") => ({ token: "ya29.SECRET_ACCESS", account: { externalId, currency: "EUR", timezone: "Europe/Riga" }, throttle: { afterCall: async () => ({ pct: 0, regainSec: 0, tier: null }) } as never });

  it("status, budget (micros), negative — one call each, validateOnly passes through; REMOVE is impossible", async () => {
    await resetDb();
    const srv = googleMutServer();
    G.setGoogleMutateFetch(srv.fetch);
    const snap = await G.googleMutator.readObject(ctx(), { level: "campaign", externalId: "901" });
    expect(snap).toMatchObject({ status: "ENABLED", budgetDailyCents: 1500, budgetShared: false });
    await G.googleMutator.mutate(ctx(), { level: "campaign", externalId: "901" }, { op: "status", status: "PAUSED" }, { requestKey: "k1", validateOnly: true });
    expect(srv.camps["901"].status).toBe("ENABLED"); // validate only
    expect(srv.calls.at(-1)!.body).toMatchObject({ validateOnly: true, partialFailure: false, operations: [{ updateMask: "status" }] });
    await G.googleMutator.mutate(ctx(), { level: "campaign", externalId: "901" }, { op: "status", status: "PAUSED" }, { requestKey: "k2" });
    expect(srv.camps["901"].status).toBe("PAUSED");
    await G.googleMutator.mutate(ctx(), { level: "campaign", externalId: "901" }, { op: "budget", dailyCents: 1800 }, { requestKey: "k3" });
    expect(srv.camps["901"].micros).toBe("18000000");
    await G.googleMutator.mutate(ctx(), { level: "campaign", externalId: "901" }, { op: "negative_add", text: "вакансия", matchType: "PHRASE", level: "campaign" }, { requestKey: "k4" });
    expect(srv.calls.at(-1)!.path).toBe("campaignCriteria:mutate");
    expect(srv.calls.at(-1)!.body).toMatchObject({ operations: [{ create: { negative: true, keyword: { text: "вакансия", matchType: "PHRASE" } } }] });
    await expect(G.googleMutator.mutate(ctx(), { level: "campaign", externalId: "901" }, { op: "status", status: "REMOVED" as never }, { requestKey: "k5" })).rejects.toThrow(/REMOVE/);
    await expect(G.googleMutator.mutate(ctx(), { level: "campaign", externalId: "901" }, { op: "negative_add", text: "x", matchType: "BROAD" as never, level: "campaign" }, { requestKey: "k6" })).rejects.toThrow(/фразовые или точные/);
    expect(JSON.stringify(srv.calls.map((c) => c.body))).not.toMatch(/"remove"/);
  });

  it("5xx → unknown, 429 → rejected, network → unknown; the token never appears in the message", async () => {
    const srv = googleMutServer();
    G.setGoogleMutateFetch(srv.fetch);
    const { MutationOutcomeUnknown, MutationRejected } = await import("@/lib/ads/providers/types");
    srv.failNext("500");
    await expect(G.googleMutator.mutate(ctx(), { level: "campaign", externalId: "901" }, { op: "status", status: "PAUSED" }, { requestKey: "a" })).rejects.toBeInstanceOf(MutationOutcomeUnknown);
    srv.failNext("429");
    const e = await G.googleMutator.mutate(ctx(), { level: "campaign", externalId: "901" }, { op: "status", status: "PAUSED" }, { requestKey: "b" }).catch((x) => x);
    expect(e).toBeInstanceOf(MutationRejected);
    expect((e as InstanceType<typeof MutationRejected>).rateLimited).toBe(true);
    srv.failNext("timeout");
    const n = await G.googleMutator.mutate(ctx(), { level: "campaign", externalId: "901" }, { op: "status", status: "PAUSED" }, { requestKey: "c" }).catch((x) => x);
    expect(n).toBeInstanceOf(MutationOutcomeUnknown);
    expect(String(n.message)).not.toContain("SECRET_ACCESS");
    expect(srv.calls.filter((c) => c.path.endsWith(":mutate"))).toHaveLength(3);
  });

  it("Google actions need their own flag on top of `ads.actions`", async () => {
    const P = await import("@/lib/ads/actions/platform");
    await F.setFeatureFlag("ads.actions", true);
    await expect(P.assertActionsEnabled("google")).rejects.toThrow(/ads\.actions\.google/);
    await F.setFeatureFlag("ads.actions.google", true);
    await expect(P.assertActionsEnabled("google")).resolves.toBeUndefined();
  });
});
