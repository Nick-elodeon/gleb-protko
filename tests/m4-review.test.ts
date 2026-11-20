/**
 * M4 review fixes (docs/council/mkt/17-m4-review.md): IP candidates and the evidence pack strictly of the alert's business and window,
 * CSV formula cells, incident holds capped at 180 days from the visit, the public `POST /api/t/hit` (pre-auth limit without the DB, body
 * limit, replay, no site enumeration, strict body), stale / immature hourly data (no verdict, «защита не получает данные»), leads counted
 * from the start of the window, autopause limits only stricter, the «сколько бы сработало» report says what would really be done,
 * masked IPs in the actions journal, rebinding between a decision and its execution (IP exclusions, resume after a stop).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { approver, owner, OWNER_ID, setupActions, OBJECTS } from "./ads-actions-setup";
import { mkUsers } from "./meta-setup";
import { googleMutServer } from "./fixtures/ads/google-mut";
import { setupProtect, NOW as PNOW, H } from "./protect-setup";
import { forceFlag } from "./ads-actions-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { adsSyncMeta: "ads-sync-meta" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));
const sessionBox: { s: unknown } = { s: null };
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), requireSession: async () => sessionBox.s }));
vi.mock("@/lib/auth/totp", async (orig) => ({ ...(await orig<typeof import("@/lib/auth/totp")>()), stepUpSatisfied: async () => true }));

let dbm: typeof import("@/lib/db"), HI: typeof import("@/lib/ads/protect/hits"), X: typeof import("@/lib/ads/protect/ipx"), F: typeof import("@/lib/auth/flags"), GM: typeof import("@/lib/ads/actions/google-mutator"), http: typeof import("@/lib/integrations/http");
const D = () => dbm.db();
const DAY = 86_400_000;
const NOW = new Date();
const stepped = () => ({ ...owner(), stepUpUntil: Date.now() + 60_000 });

beforeAll(async () => {
  dbm = await import("@/lib/db"); HI = await import("@/lib/ads/protect/hits"); X = await import("@/lib/ads/protect/ipx"); F = await import("@/lib/auth/flags");
  GM = await import("@/lib/ads/actions/google-mutator"); http = await import("@/lib/integrations/http");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); F.clearFeatureFlagCache(); HI.resetPreAuth(); process.env.SITE_HIT_KEYS = "polar:polar-site-key-0123456789,homestory:hs-site-key-0123456789abc"; });
afterEach(() => { GM.setGoogleMutateFetch(null); GM.setGoogleTokenSource(null); http.setMetaFetch(null); });

/** Google campaign 901 of Polar with an alarm over the last day; LIA signed. */
async function googleAlert() {
  await mkUsers();
  const { db, schema } = await import("@/lib/db");
  await db().insert(schema.users).values({ id: "00000000-0000-4000-8000-0000000000c1", email: "ap@test.local", name: "Анна", passwordHash: "x", role: "manager", job: "manager", businesses: ["polar"], canApprove: true, approveLimitCents: 30_000 }).onConflictDoNothing();
  await db().insert(schema.adAccounts).values({ platform: "google", externalId: "1234567890", name: "G", currency: "EUR", timezone: "Europe/Riga", mutationsMode: "live", isTest: true, credentialId: "00000000-0000-4000-8000-00000000cccc" });
  const [obj] = await db().insert(schema.adsObjects).values({ platform: "google", accountId: "1234567890", level: "campaign", externalId: "901", campaignExternalId: "901", business: "polar", name: "prc_google_search", status: "ENABLED", budgetDailyCents: 1500, budgetResource: "campaign", fingerprint: "fp", flags: {}, objective: "SEARCH" }).returning();
  await forceFlag("ads.actions", true); await forceFlag("ads.actions.google", true);
  await HI.setLia(OWNER_ID, true, "v1");
  const [a] = await db().insert(schema.adsAlerts).values({ business: "polar", platform: "google", accountId: "1234567890", objectExternalId: "901", objectName: obj.name, level: "alarm", windowFrom: new Date(NOW.getTime() - DAY), windowTo: NOW, dedupeKey: "a1",
    signals: [{ code: "S2", on: true, value: 5, threshold: 3, text: "повторы" }, { code: "S4", on: true, value: 0.6, threshold: 0.5, text: "ночь" }] }).returning();
  const server = googleMutServer({ campaigns: { "901": { status: "ENABLED", budget: "customers/1234567890/campaignBudgets/77", micros: "15000000" } } });
  GM.setGoogleMutateFetch(server.fetch);
  GM.setGoogleTokenSource(async () => "tok");
  return { obj, alert: a, server };
}
const hit = (business: "polar" | "homestory", url: string, ip: string, hoursAgo: number) => HI.recordHit({ business, url, ip, at: new Date(NOW.getTime() - hoursAgo * H) });

describe("IP exclusions: only this business, this window, never an own address", () => {
  it("HomeStory gbraid clicks and old Polar clicks are never candidates (the unbracketed OR matched them)", async () => {
    const { alert } = await googleAlert();
    for (let i = 0; i < 4; i++) await hit("homestory", "https://homestory.lv/?gbraid=hs1", "7.7.7.7", i + 1); // another business
    for (let i = 0; i < 4; i++) await hit("polar", "https://polar.lv/?wbraid=old", "8.8.8.8", 24 * 5 + i); // outside the window
    for (let i = 0; i < 3; i++) await hit("polar", "https://polar.lv/?gclid=g1&utm_campaign=prc_google_search", "85.254.10.17", i + 1);
    const p = await X.proposeIpExclusions(approver(), alert.id, NOW);
    const rows = await D().select().from(dbm.schema.adsIpExclusions);
    expect(p.count).toBe(1);
    expect(rows.map((r) => r.cidr)).toEqual(["85.254.10.17/32"]);
  });
  it("an address whitelisted AFTER its visits were logged is refused", async () => {
    const { alert } = await googleAlert();
    for (let i = 0; i < 3; i++) await hit("polar", "https://polar.lv/?gclid=g1", "85.254.10.17", i + 1);
    for (let i = 0; i < 3; i++) await hit("polar", "https://polar.lv/?gclid=g1", "85.254.10.18", i + 1);
    await D().insert(dbm.schema.adsWhitelists).values({ business: "polar", kind: "ip", value: "85.254.10.18", note: "офис" });
    const p = await X.proposeIpExclusions(approver(), alert.id, NOW);
    expect(p.count).toBe(1);
    expect(p.refused.map((r) => r.why)).toContain("свой адрес (белый список)");
  });
  it("a campaign re-bound to another business between the decision and its run → nothing reaches Google", async () => {
    const { alert, server } = await googleAlert();
    for (let i = 0; i < 3; i++) await hit("polar", "https://polar.lv/?gclid=g1", "85.254.10.17", i + 1);
    const p = await X.proposeIpExclusions(approver(), alert.id, NOW);
    await D().update(dbm.schema.adsObjects).set({ business: "homestory" }).where(eq(dbm.schema.adsObjects.externalId, "901"));
    const { decide } = await import("@/lib/approvals/service");
    await decide({ userId: OWNER_ID }, p.approvalId, "approve").catch(() => null);
    expect(server.calls.filter((c) => c.path === "campaignCriteria:mutate")).toHaveLength(0);
  });
  it("after removal + 30 days the exclusion keeps only the mask", async () => {
    const { obj } = await googleAlert();
    await D().insert(dbm.schema.adsIpExclusions).values({ business: "polar", accountId: obj.accountId, campaignExternalId: "901", cidr: "85.254.10.17/32", ipVersion: 4, status: "removed", expiresAt: NOW, removedAt: new Date(NOW.getTime() - 31 * DAY) });
    expect(await X.forgetOldExclusions(NOW)).toBe(1);
    const [r] = await D().select().from(dbm.schema.adsIpExclusions);
    expect(r.cidr).toBe("85.254.10.x/32");
    expect(await X.forgetOldExclusions(NOW)).toBe(0);
  });
  it("the actions journal shows a masked IP to a manager, the full one to the owner", async () => {
    const { ipActionText } = await import("@/lib/ads/actions/view");
    expect(ipActionText({ text: "85.254.10.17/32", level: "add" }, false)).toBe("исключить IP 85.254.10.x/32");
    expect(ipActionText({ text: "85.254.10.17/32", level: "add" }, true)).toContain("85.254.10.17");
    expect(ipActionText({ text: "2001:db8:aa:bb::/64", level: "add" }, false)).not.toContain("aa:bb");
  });
});

describe("evidence pack and holds", () => {
  it("CSV only of the alert's business and window; formula cells neutralised", async () => {
    const { alert } = await googleAlert();
    sessionBox.s = { ...owner(), role: "owner" };
    await hit("polar", "https://polar.lv/?gclid=g1&utm_campaign=%3DHYPERLINK(%22http%3A%2F%2Fx%22)", "85.254.10.17", 2);
    await hit("homestory", "https://homestory.lv/?gbraid=hs", "7.7.7.7", 2);
    await hit("polar", "https://polar.lv/?fbclid=old", "8.8.8.8", 24 * 6);
    const { GET } = await import("@/app/api/ads/protect/evidence/route");
    const res = await GET(new Request(`https://panel.test/api/ads/protect/evidence?alert=${alert.id}`));
    expect(res.status).toBe(200);
    const csv = await res.text();
    const lines = csv.trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(csv).toContain("85.254.10.17");
    expect(csv).not.toContain("7.7.7.7");
    expect(csv).not.toContain("8.8.8.8");
    expect(csv).toContain(`"'=HYPERLINK`);
  });
  it("a claim hold never reaches beyond 180 days from the visit and never shortens a hold", async () => {
    await HI.setLia(OWNER_ID, true, "v1");
    const h = await HI.recordHit({ business: "polar", url: "https://polar.lv/?gclid=1", ip: "1.2.3.4", at: new Date(NOW.getTime() - 100 * DAY) });
    await HI.holdIncident("polar", "00000000-0000-4000-8000-00000000aaaa", [h.ipHash!], new Date(NOW.getTime() - 101 * DAY), NOW, true, NOW);
    const [r1] = await D().select().from(dbm.schema.siteHits);
    expect(Math.round((r1.holdUntil!.getTime() - r1.ts.getTime()) / DAY)).toBe(180);
    // a later export does not extend it
    await HI.holdIncident("polar", "00000000-0000-4000-8000-00000000aaaa", [h.ipHash!], new Date(NOW.getTime() - 101 * DAY), NOW, true, new Date(NOW.getTime() + 30 * DAY));
    const [r2] = await D().select().from(dbm.schema.siteHits);
    expect(r2.holdUntil!.getTime()).toBe(r1.holdUntil!.getTime());
  });
});

describe("POST /api/t/hit", () => {
  const url = "https://polar.lv/?gclid=g1&utm_campaign=x";
  const req = (raw: string, headers: Record<string, string> = {}) => new Request("https://panel.test/api/t/hit", { method: "POST", body: raw, headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.9", ...headers } });
  const signed = (body: unknown, key = "polar-site-key-0123456789", t = Math.floor(Date.now() / 1000)) => { const raw = JSON.stringify(body); return req(raw, { "x-gp-signature": HI.signHit(key, t, raw) }); };
  const POST = async (r: Request) => (await import("@/app/api/t/hit/route")).POST(r);
  const rateRows = async () => (await D().select().from(dbm.schema.rateLimits)).length;

  it("an unsigned flood is refused before any DB work: 401, then 429 from the in-memory limit; no DB rate-limit rows", async () => {
    await F.setFeatureFlag("ads.site_hits", true);
    const first = await POST(req(JSON.stringify({ business: "polar", url })));
    expect(first.status).toBe(401);
    let last = 0;
    for (let i = 0; i < 125; i++) last = (await POST(req(JSON.stringify({ business: "polar", url })))).status;
    expect(last).toBe(429);
    expect(await rateRows()).toBe(0);
    expect(await D().select().from(dbm.schema.siteHits)).toHaveLength(0);
  });
  it("body over 8 KB → 413 (by content-length and by the stream)", async () => {
    expect((await POST(req("{}", { "content-length": "9000" }))).status).toBe(413);
    const big = JSON.stringify({ business: "polar", url: "x".repeat(1900), ua: "y".repeat(7000) });
    expect((await POST(req(big))).status).toBe(413);
  });
  it("a replayed signed request is stored once", async () => {
    await F.setFeatureFlag("ads.site_hits", true);
    const body = { business: "polar", url };
    const raw = JSON.stringify(body), sig = HI.signHit("polar-site-key-0123456789", Math.floor(Date.now() / 1000), raw);
    expect((await POST(req(raw, { "x-gp-signature": sig }))).status).toBe(202);
    expect((await POST(req(raw, { "x-gp-signature": sig }))).status).toBe(409);
    expect(await D().select().from(dbm.schema.siteHits)).toHaveLength(1);
  });
  it("no enumeration: a business without a key answers 401 like a bad signature; 503 only with no key at all", async () => {
    await F.setFeatureFlag("ads.site_hits", true);
    process.env.SITE_HIT_KEYS = "polar:polar-site-key-0123456789";
    expect((await POST(signed({ business: "homestory", url }))).status).toBe(401);
    expect((await POST(signed({ business: "homestory", url }, "anything-0123456789abc"))).status).toBe(401);
    process.env.SITE_HIT_KEYS = "";
    expect((await POST(signed({ business: "polar", url }))).status).toBe(503);
  });
  it("unknown fields and a bad country are refused (strict body)", async () => {
    await F.setFeatureFlag("ads.site_hits", true);
    expect((await POST(signed({ business: "polar", url, email: "a@b.lv" }))).status).toBe(400);
    expect((await POST(signed({ business: "polar", url, country: "<s" }))).status).toBe(400);
    expect((await POST(signed({ business: "polar", url, country: "lv" }))).status).toBe(202);
  });
  it("a malformed signature header with extra parts is refused", async () => {
    await F.setFeatureFlag("ads.site_hits", true);
    const raw = JSON.stringify({ business: "polar", url });
    const sig = HI.signHit("polar-site-key-0123456789", Math.floor(Date.now() / 1000), raw);
    expect((await POST(req(raw, { "x-gp-signature": `x${sig},v0=1` }))).status).toBe(401);
  });
});

describe("thresholds and data maturity (sweep)", () => {
  const alerts = async () => (await D().select().from(dbm.schema.adsAlerts)).filter((a) => a.kind !== "pacing");
  it("a lead at the START of the window (25 h ago) counts: no autopause", async () => {
    const { server } = await setupProtect({ attack: true, mode: "auto", level: 4 });
    const [c] = await D().select().from(dbm.schema.contacts).limit(1);
    await D().insert(dbm.schema.deals).values({ business: "polar", contactId: c.id, title: "Лид из начала окна", stage: "new", campaign: "obj c1", source: "web", createdAt: new Date(PNOW.getTime() - 25 * H) } as never);
    const { runProtectSweep } = await import("@/lib/ads/protect/sweep");
    await runProtectSweep(PNOW, ["polar"]);
    const a = await alerts();
    expect(a.every((x) => x.level !== "autopause" && x.level !== "alarm")).toBe(true);
    expect(server.posts().filter((p) => p.params.status === "PAUSED")).toHaveLength(0);
  });
  it("stale hourly rows (token / cabinet died): no verdict, no pause, health «stale»", async () => {
    const { server } = await setupProtect({ attack: true, mode: "auto", level: 4 });
    await D().update(dbm.schema.adsStatsHourly).set({ syncedAt: new Date(PNOW.getTime() - 5 * H) });
    const SW = await import("@/lib/ads/protect/sweep");
    const r = await SW.runProtectSweep(PNOW, ["polar"]);
    expect(r.businesses.polar!.stale).toBe(1);
    expect(await alerts()).toHaveLength(0);
    expect(server.posts()).toHaveLength(0);
    const { judgeProtect } = await import("@/lib/ads/protect/health");
    const h = judgeProtect(true, await SW.lastHeartbeat(), new Date(PNOW.getTime() + 60_000));
    expect(h.status).toBe("stale");
    expect(h.error).toMatch(/Polar/);
  });
  it("an hour counts only after it matured (delay D before the last sync): «данные до» follows the sync", async () => {
    await setupProtect({ attack: true });
    await D().update(dbm.schema.adsStatsHourly).set({ syncedAt: new Date(PNOW.getTime() - 50 * 60_000) }); // 12:40Z
    const { runProtectSweep } = await import("@/lib/ads/protect/sweep");
    await runProtectSweep(PNOW, ["polar"]);
    const [a] = await alerts();
    expect(a.evidence.dataUntil).toBe("2026-11-17T11:00:00.000Z"); // Meta D = 1 h before 12:40 → hours up to 11:00
  });
  it("autopause limits can only be made stricter", async () => {
    await setupProtect({});
    const { setBusinessSettings } = await import("@/lib/ads/protect/settings");
    await expect(setBusinessSettings(stepped(), "polar", { maxPerDay: 2 })).rejects.toThrow(/ужесточить/);
    await expect(setBusinessSettings(stepped(), "polar", { maxPerBusinessDay: 3 })).rejects.toThrow(/ужесточить/);
    const r = await setBusinessSettings(stepped(), "polar", { maxPerWeek: 2 });
    expect(r.maxPerWeek).toBe(2);
  });
});

describe("pure", () => {
  it("S1 never claims «заявок 0» when leads are unknown; S9 waits for 6 hours of the day", async () => {
    const S = await import("@/lib/ads/protect/signals");
    const T = await import("@/lib/ads/protect/thresholds");
    const history = Array.from({ length: 14 }, (_, i) => ({ date: `2026-11-${String(i + 1).padStart(2, "0")}`, spendCents: 1000, clicks: 10, impressions: 500, invalidClicks: null, leads: 1 }));
    const base = { platform: "meta" as const, clicks24: 60, spend24Cents: 3000, impressions24: 600, nightClicks24: null, nightShareBase: null, spendDayCents: 900, hoursElapsed: 4, dailyBudgetCents: 1000, history, leads24: null, invalid24: null, outsideGeoClicks: null, hits: null, active: true, t: T.DEFAULT_THRESHOLDS };
    const s1 = S.s1Spike(base, T.DEFAULT_THRESHOLDS);
    expect(s1.text).not.toMatch(/заявок 0/);
    expect(S.s9Overspend(base, T.DEFAULT_THRESHOLDS).unavailable).toMatch(/начался/);
    expect(S.s9Overspend({ ...base, hoursElapsed: 6, spendDayCents: 600 }, T.DEFAULT_THRESHOLDS).on).toBe(true);
  });
  it("«сколько бы сработало»: levels are not pauses — current modes, exemptions and limits decide", async () => {
    const { replayActions } = await import("@/lib/ads/protect/report");
    const ev = (date: string, campaignId: string, level: "alarm" | "autopause") => ({ date, campaignId, campaign: campaignId, level, signs: [] });
    const events = [ev("2026-11-01", "a", "autopause"), ev("2026-11-02", "a", "autopause"), ev("2026-11-03", "a", "autopause"), ev("2026-11-04", "a", "autopause"), ev("2026-11-04", "b", "autopause"), ev("2026-11-04", "c", "autopause"), ev("2026-11-05", "brand", "autopause"), ev("2026-11-05", "a", "alarm")];
    expect(replayActions(events, { modeOf: () => "alert", exempt: () => false })).toMatchObject({ paused: 0, proposed: 0, notified: 8 });
    const auto = replayActions(events, { modeOf: () => "auto", exempt: (id) => id === "brand" });
    expect(auto.paused).toBe(5); // a: 3 a week (the 4th is limited); 11-04: b and c → 2 per business a day (a was limited)
    expect(auto.limited).toBe(1);
    expect(auto.exempt).toBe(1);
  });
});

describe("emergency stop: rebinding between stop and resume", () => {
  it("a campaign moved to HomeStory is not resumed under the Polar stop", async () => {
    const OBJS = [...OBJECTS, { id: "c3", level: "campaign" as const, status: "ACTIVE", daily_budget: "1000", bid_strategy: "LOWEST_COST_WITHOUT_CAP" }];
    const { server } = await setupActions({ objects: OBJS });
    const KS = await import("@/lib/ads/killswitch");
    await KS.emergencyStop(owner(), { scopes: ["polar"], reason: "атака", pauseAll: true });
    const cand = await KS.resumeCandidates("polar");
    await D().update(dbm.schema.adsObjects).set({ business: "homestory" }).where(and(eq(dbm.schema.adsObjects.externalId, "c3"), eq(dbm.schema.adsObjects.level, "campaign")));
    const r = await KS.ownerResume(stepped(), "polar", cand.rows.map((x) => x.objectId));
    const c3 = cand.rows.find((x) => x.externalId === "c3")!;
    expect(r.results[c3.objectId]).toMatchObject({ status: "skipped" });
    expect(server.posts().filter((p) => p.params.status === "ACTIVE").map((p) => p.path)).toEqual(["c1"]);
  });
});
