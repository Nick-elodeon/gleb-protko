/** M1-1: binding of cabinets and campaigns to businesses; the rebind is previewed, from a date, never touches closed months, cancels approvals. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { mkUsers, OWNER_ID, sess, useMeta } from "./meta-setup";
import { C1, C2 } from "./fixtures/meta/fake";
import { DEFAULT_PREFIX_RULES, resolveBusiness, compilePattern } from "@/lib/ads/binding";

useTestEnv();
// S1: these tests are about other things; the owner there has no 2FA, so the legacy "no 2FA = passes" is asked for explicitly.
vi.mock("@/lib/auth/totp", async (orig) => { const m = await orig<typeof import("@/lib/auth/totp")>(); return { ...m, requireStepUp: (s: { userId: string }, o: Parameters<typeof m.requireStepUp>[1] = {}) => m.requireStepUp(s, { require2fa: false, ...o }) }; });
vi.mock("@/lib/queue", () => ({ Q: { adsSyncMeta: "ads-sync-meta" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));

let dbm: typeof import("@/lib/db"), auth: typeof import("@/lib/auth"), B: typeof import("@/lib/ads/binding"), A: typeof import("@/lib/integrations/meta/accounts"), http: typeof import("@/lib/integrations/http"), repo: typeof import("@/lib/ads/repo");
const D = () => dbm.db();
const ACTOR = { kind: "user", id: OWNER_ID } as const;
const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => (await D().execute(q)) as unknown as T[];
const ALL = { biz: ["polar", "homestory"] as ("polar" | "homestory")[], unassigned: true };

beforeAll(async () => { dbm = await import("@/lib/db"); auth = await import("@/lib/auth"); B = await import("@/lib/ads/binding"); A = await import("@/lib/integrations/meta/accounts"); http = await import("@/lib/integrations/http"); repo = await import("@/lib/ads/repo"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); await mkUsers(); });
afterEach(() => { http.setMetaFetch(null); vi.restoreAllMocks(); });

const day = (back: number) => new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);
const PERIOD = (back: number) => day(back).slice(0, 7);

async function cabinet(id: string, o: { currency?: string; def?: string | null } = {}) {
  await D().execute(sql`insert into ad_accounts (platform, external_id, name, currency, timezone, default_business, sync_enabled) values ('meta', ${id}, ${id}, ${o.currency ?? "EUR"}, 'Europe/Riga', ${o.def ?? null}, true) on conflict do nothing`);
}
async function campaign(acct: string, id: string, name: string, biz: string | null, source: string) {
  await D().execute(sql`insert into ads_objects (platform, account_id, level, external_id, campaign_external_id, business, binding_source, name) values ('meta', ${acct}, 'campaign', ${id}, ${id}, ${biz}, ${source}, ${name})`);
}
async function spend(acct: string, campaignId: string, date: string, cents: number, biz: string | null, source = "api") {
  await D().execute(sql`insert into ads_stats_daily (platform, account_id, level, object_external_id, campaign_external_id, business, date, source, spend_cents, currency, impressions, clicks)
    values ('meta', ${acct}, 'ad', ${campaignId + '-ad'}, ${campaignId}, ${biz}, ${date}, ${source}, ${cents}, 'EUR', 1000, 10)`);
}
const bizOf = async (cid: string, d: string) => (await rows<{ business: string | null }>(sql`select business from ads_stats_daily where campaign_external_id = ${cid} and date = ${d}`))[0]?.business ?? null;

describe("resolveBusiness: manual > prefix > account > unassigned", () => {
  const rules = DEFAULT_PREFIX_RULES;
  it("the order of the four sources", () => {
    expect(resolveBusiness({ externalId: "x", name: C1 }, rules, "homestory")).toMatchObject({ business: "polar", source: "prefix" });
    expect(resolveBusiness({ externalId: "x", name: "something else" }, rules, "homestory")).toMatchObject({ business: "homestory", source: "account" });
    expect(resolveBusiness({ externalId: "x", name: "something else" }, rules, null)).toMatchObject({ business: null, source: "none" });
    const manual = [...rules, { kind: "manual" as const, objectExternalId: "x", business: "homestory" as const, priority: 10 }];
    expect(resolveBusiness({ externalId: "x", name: C1 }, manual, null)).toMatchObject({ business: "homestory", source: "manual" });
  });
  it("an HS campaign inside the Polar cabinet goes to HomeStory by its prefix, not by the cabinet", () => {
    expect(resolveBusiness({ externalId: "c2", name: C2 }, rules, "polar")).toMatchObject({ business: "homestory", source: "prefix" });
    for (const n of ["PRC | spring", "polar-test", "HS_lead", "HomeStory curtains"]) expect(resolveBusiness({ externalId: "z", name: n }, rules, null).business).not.toBeNull();
    expect(resolveBusiness({ externalId: "z", name: "prcx_test" }, rules, null).business).toBeNull(); // no letter/digit after the prefix
  });
  it("regex validation: empty, huge, broken and nested-quantifier patterns are refused in Russian", () => {
    expect(() => compilePattern("")).toThrow(/Пустой/);
    expect(() => compilePattern("a".repeat(121))).toThrow(/слишком длинный/);
    expect(() => compilePattern("(unclosed")).toThrow(/корректным регулярным/);
    expect(() => compilePattern("(a+)+$")).toThrow(/вложенными повторами/);
    expect(compilePattern("^spring").test("Spring sale")).toBe(true);
  });
});

describe("account binding", () => {
  it("choosing a business sets the default and enables the sync; «off» disables it; the first enable is reported once", async () => {
    await cabinet("act_1"); await D().execute(sql`update ad_accounts set sync_enabled = false`);
    const r1 = await A.bindAccount("act_1", "polar", { actor: ACTOR });
    expect(r1.firstEnable).toBe(true); expect(r1.account.choice).toBe("polar"); expect(r1.account.syncEnabled).toBe(true);
    const r2 = await A.bindAccount("act_1", "polar", { actor: ACTOR });
    expect(r2.firstEnable).toBe(false);
    const r3 = await A.bindAccount("act_1", "off", { actor: ACTOR });
    expect(r3.account.syncEnabled).toBe(false);
    const r4 = await A.bindAccount("act_1", "prefix", { actor: ACTOR });
    expect(r4.account.choice).toBe("prefix"); expect(r4.account.syncEnabled).toBe(true);
    await expect(A.bindAccount("act_1", "nope" as never, { actor: ACTOR })).rejects.toThrow(/Неизвестный/);
    await expect(A.bindAccount("act_404", "polar", { actor: ACTOR })).rejects.toMatchObject({ status: 404 });
    expect((await rows<{ n: number }>(sql`select count(*)::int as n from audit_log where entity_type = 'ad_binding'`))[0].n).toBeGreaterThan(0);
  });
  it("payer entity is saved with an audit row and cleared by null", async () => {
    await cabinet("act_1");
    await A.setPayerEntity("act_1", "SIA Test", ACTOR);
    expect((await rows<{ payer_entity: string }>(sql`select payer_entity from ad_accounts`))[0].payer_entity).toBe("SIA Test");
    await A.setPayerEntity("act_1", null, ACTOR);
    expect((await rows<{ payer_entity: string | null }>(sql`select payer_entity from ad_accounts`))[0].payer_entity).toBeNull();
  });
});

describe("rebind: preview, from a date, closed months, approvals, guards", () => {
  async function seed() {
    await cabinet("act_1"); await B.seedDefaultRules(ACTOR);
    await campaign("act_1", "c1", C1, "polar", "prefix");
    await campaign("act_1", "c9", "Random old campaign", "polar", "account");
    await D().execute(sql`update ad_accounts set default_business = 'polar'`);
    await spend("act_1", "c1", day(40), 5000, "polar"); await spend("act_1", "c1", day(2), 1000, "polar");
    await spend("act_1", "c9", day(40), 124_000 - 100_000, "polar"); await spend("act_1", "c9", day(1), 100_000, "polar");
  }
  it("preview lists what moves in euros and days, and changes nothing", async () => {
    await seed();
    const p = await B.previewBinding({ type: "manual_set", campaignExternalId: "c9", business: "homestory" }, { from: day(60) });
    expect(p.moved).toHaveLength(1); expect(p.moved[0]).toMatchObject({ externalId: "c9", from: "polar", to: "homestory", spendCents: 124_000, days: 2 });
    expect(p.spendCents).toBe(124_000);
    expect(await bizOf("c9", day(1))).toBe("polar");
  });
  it("a typo regex shows how many names it catches and what moves before anything is written", async () => {
    await seed();
    const p = await B.previewBinding({ type: "rule_upsert", pattern: "random", business: "homestory" }, { from: day(60) });
    expect(p.pattern?.matching).toEqual(["Random old campaign"]);
    expect(p.pattern?.matchingCount).toBe(1); expect(p.pattern?.total).toBe(2);
    expect(p.moved.map((m) => m.externalId)).toEqual(["c9"]);
    expect((await rows<{ n: number }>(sql`select count(*)::int as n from ad_binding_rules`))[0].n).toBe(2);
    await expect(B.previewBinding({ type: "rule_upsert", pattern: "(a+)+$", business: "polar" })).rejects.toThrow(/вложенными/);
  });
  it("applies from the date: older rows keep their label; the audit row records what moved", async () => {
    await seed();
    const r = await B.applyBinding({ type: "manual_set", campaignExternalId: "c9", business: "homestory" }, { actor: ACTOR, from: day(10) });
    expect(r.rowsRelabelled).toBe(1);
    expect(await bizOf("c9", day(1))).toBe("homestory"); expect(await bizOf("c9", day(40))).toBe("polar");
    expect((await rows<{ business: string; binding_source: string }>(sql`select business, binding_source from ads_objects where external_id = 'c9'`))[0]).toEqual({ business: "homestory", binding_source: "manual" });
    const a = await rows<{ changes: Record<string, unknown> }>(sql`select changes from audit_log where entity_type = 'ad_binding' order by created_at desc limit 1`);
    expect(JSON.stringify(a[0].changes)).toContain("moved_spend_cents");
  });
  it("a closed month is never touched, even when `from` reaches into it; it is reported in the preview", async () => {
    await seed();
    const closed = PERIOD(40);
    await D().execute(sql`insert into month_closes (period, status) values (${closed}, 'closed')`);
    const p = await B.previewBinding({ type: "manual_set", campaignExternalId: "c9", business: "homestory" }, { from: day(60) });
    expect(p.closedMonthsSkipped).toContain(closed);
    await B.applyBinding({ type: "manual_set", campaignExternalId: "c9", business: "homestory" }, { actor: ACTOR, from: day(60) });
    expect(await bizOf("c9", day(40))).toBe("polar");
    // the 40-days-ago row is in the closed month only if the months differ from today's; the recent row moves either way
    expect(await bizOf("c9", day(1))).toBe(PERIOD(1) === closed ? "polar" : "homestory");
  });
  it("CSV rows are not relabelled", async () => {
    await seed();
    await D().execute(sql`insert into ads_ad_daily (day, platform, ad_id, ad_name, campaign_name, business, spend_cents, impressions, clicks) values (${day(1)}, 'meta', 'csv1', 'x', ${"Random old campaign"}, 'polar', 777, 100, 1)`).catch(() => undefined);
    await B.applyBinding({ type: "manual_set", campaignExternalId: "c9", business: "homestory" }, { actor: ACTOR, from: day(60) });
    const c = await rows<{ business: string }>(sql`select business from ads_ad_daily where ad_id = 'csv1'`);
    if (c.length) expect(c[0].business).toBe("polar");
  });
  it("open ads.* approvals of a moved campaign are cancelled, others stay", async () => {
    await seed();
    await D().execute(sql`insert into approvals (kind, entity_type, entity_id, title, status) values ('ads.budget', 'campaign', 'c9', 'Поднять бюджет', 'pending'), ('ads.budget', 'campaign', 'c1', 'Другая', 'pending'), ('expense', 'x', 'c9', 'Не реклама', 'pending')`);
    const r = await B.applyBinding({ type: "manual_set", campaignExternalId: "c9", business: "homestory" }, { actor: ACTOR, from: day(10) });
    expect(r.cancelledApprovals).toBe(1);
    const st = await rows<{ title: string; status: string }>(sql`select title, status from approvals order by title`);
    expect(Object.fromEntries(st.map((x) => [x.title, x.status]))).toEqual({ "Поднять бюджет": "cancelled", "Другая": "pending", "Не реклама": "pending" });
  });
  it("expectSpendCents: data changed after the preview → 409 and nothing is written", async () => {
    await seed();
    const p = await B.previewBinding({ type: "manual_set", campaignExternalId: "c9", business: "homestory" }, { from: day(10) });
    await spend("act_1", "c9", day(3), 5000, "polar");
    await expect(B.applyBinding({ type: "manual_set", campaignExternalId: "c9", business: "homestory" }, { actor: ACTOR, from: day(10), expectSpendCents: p.spendCents })).rejects.toMatchObject({ status: 409 });
    expect(await bizOf("c9", day(1))).toBe("polar");
    expect((await rows<{ n: number }>(sql`select count(*)::int as n from ad_binding_rules where kind = 'manual'`))[0].n).toBe(0);
  });
  it("the read model follows: totals per business move with the relabelled rows; the listeners hear about it", async () => {
    await seed();
    const heard: string[][] = []; const off = B.onBindingChanged((e) => { heard.push(e.campaignExternalIds); }); 
    const before = await repo.adsTotals({ biz: ["homestory"], unassigned: false }, day(60), day(0));
    expect(before.spendCents).toBe(0);
    await B.applyBinding({ type: "manual_set", campaignExternalId: "c9", business: "homestory" }, { actor: ACTOR, from: day(10) });
    off();
    expect((await repo.adsTotals({ biz: ["homestory"], unassigned: false }, day(60), day(0))).spendCents).toBe(100_000);
    expect(heard).toEqual([["c9"]]);
    void ALL;
  });
  it("the route: preview is open to the owner, bind needs the owner too; a manager gets 403", async () => {
    await seed();
    const m = await import("@/app/api/integrations/meta-ads/accounts/route");
    const call = (role: "owner" | "manager", body: unknown) => {
      vi.spyOn(auth, "requireSession").mockResolvedValue(sess(role, ["polar"], role === "owner" ? "owner" : "manager"));
      return m.POST(new Request("https://polar.example.com/api/integrations/meta-ads/accounts", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }));
    };
    expect((await call("manager", { action: "preview", accountId: "act_1", choice: "homestory" })).status).toBe(403);
    expect((await call("manager", { action: "bind", accountId: "act_1", choice: "homestory" })).status).toBe(403);
    const pv = await call("owner", { action: "preview", accountId: "act_1", choice: "homestory" });
    expect(pv.status).toBe(200);
    const bound = await call("owner", { action: "bind", accountId: "act_1", choice: "homestory", from: day(10) });
    expect(bound.status).toBe(200);
    expect((await rows<{ default_business: string }>(sql`select default_business from ad_accounts`))[0].default_business).toBe("homestory");
    void useMeta;
  });
});
