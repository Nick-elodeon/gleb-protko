/**
 * M6: the rest of the wave — attribution priority and lookback, rules G8 / G13 / G14, owner-only sites and destinations (step-up, 14 days of
 * test before live), the outbound pause, the enqueue scan, retention and erasure, ad copy drafts, the health job.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { seedUsers } from "./helpers/seed";
import { flags, attributedLead, destination, GRANTED } from "./m6-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db"); let resolve: typeof import("@/lib/tracking/resolve"); let rules: typeof import("@/lib/marketing/rules/tracking");
let site: typeof import("@/lib/tracking/site"); let state: typeof import("@/lib/conversions/state"); let E: typeof import("@/lib/conversions/enqueue");
let prune: typeof import("@/lib/tracking/prune"); let drafts: typeof import("@/lib/marketing/ad-drafts"); let settings: typeof import("@/lib/settings");
let u: Awaited<ReturnType<typeof seedUsers>>;
beforeAll(async () => {
  dbm = await import("@/lib/db"); resolve = await import("@/lib/tracking/resolve"); rules = await import("@/lib/marketing/rules/tracking"); site = await import("@/lib/tracking/site");
  state = await import("@/lib/conversions/state"); E = await import("@/lib/conversions/enqueue"); prune = await import("@/lib/tracking/prune"); drafts = await import("@/lib/marketing/ad-drafts"); settings = await import("@/lib/settings");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); settings.clearSettingsCache(); u = await seedUsers(); });

const T0 = new Date("2026-11-18T10:00:00Z");
const touch = (o: Partial<import("@/lib/tracking/resolve").TouchLite> & { hoursBefore: number }): import("@/lib/tracking/resolve").TouchLite => ({
  id: crypto.randomUUID(), occurredAt: new Date(T0.getTime() - o.hoursBefore * 3_600_000), kind: "web", platform: "direct", campaignId: null, adsetId: null, adId: null, clickIds: {},
  utmSource: null, utmMedium: null, utmCampaign: null, referrerHost: null, ...o,
});

describe("attribution (pure)", () => {
  it("priority deterministic > click_id > utm > referrer; last paid touch among equals; first touch kept", () => {
    const org = touch({ hoursBefore: 100, platform: "organic", referrerHost: "google.com" });
    const utm = touch({ hoursBefore: 50, platform: "google", utmSource: "google", utmMedium: "cpc", campaignId: "9" });
    const click = touch({ hoursBefore: 30, platform: "meta", clickIds: { fbclid: "F" }, campaignId: "7" });
    const click2 = touch({ hoursBefore: 10, platform: "meta", clickIds: { fbclid: "F2" }, campaignId: "8" });
    const lead = touch({ hoursBefore: 60, kind: "meta_lead", platform: "meta", clickIds: { leadgen_id: "1" }, adId: "5", campaignId: "6" });
    expect(resolve.chooseAttribution([org, utm, click, click2], T0, 14)).toMatchObject({ method: "click_id", campaignId: "8", firstTouchId: org.id, lastTouchId: click2.id });
    expect(resolve.chooseAttribution([org, utm, click, lead], T0, 14)).toMatchObject({ method: "leadgen", confidence: "deterministic", campaignId: "6" });
    expect(resolve.chooseAttribution([org, utm], T0, 14)).toMatchObject({ method: "utm", platform: "google" });
    expect(resolve.chooseAttribution([org], T0, 14)).toMatchObject({ method: "referrer", platform: "organic", unattributedReason: "no_paid_touch" });
  });
  it("lookback: a click 20 days before is outside Polar (14) but inside HomeStory (60); self-reported fills only the gap", () => {
    const old = touch({ hoursBefore: 20 * 24, platform: "meta", clickIds: { fbclid: "F" } });
    expect(resolve.chooseAttribution([old], T0, 14)).toMatchObject({ method: "unknown", unattributedReason: "outside_lookback" });
    expect(resolve.chooseAttribution([old], T0, 60)).toMatchObject({ method: "click_id" });
    expect(resolve.chooseAttribution([], T0, 14, "friends")).toMatchObject({ method: "self_reported", platform: "organic" });
    expect(resolve.chooseAttribution([], T0, 14, "dont_remember")).toMatchObject({ method: "unknown", unattributedReason: "no_touch" });
  });
});

describe("rules G8 / G13 / G14 (pure)", () => {
  const base = (over: Partial<import("@/lib/marketing/rules/tracking").TrackingRuleInput> = {}) => {
    const days = Array.from({ length: 28 }, (_, i) => ({ date: new Date(Date.parse("2026-10-21") + i * 86_400_000).toISOString().slice(0, 10), clicks: 40, crmLeads: i >= 25 ? 0 : 1 }));
    return { business: "polar", today: "2026-11-18", tracking: { sitesActive: 1, days, last14: { leads: 10, unattributed: 3 }, campaigns: [], ...over } } as never;
  };
  const run = (key: string, input: never) => { const r = rules.TRACKING_RULES.find((x) => x.key === key)!; return r.evaluate(input, r.defaults); };
  it("G8: stable clicks and 0 CRM leads for 3 days → «проверьте форму», never pause; a drop of clicks → nothing", () => {
    const c = run("G8", base()).cards;
    expect(c).toHaveLength(1); expect(c[0].proposal.kind).toBe("tracking"); expect(c[0].proposal.action).toMatch(/не выключайте/);
    const t = base(); (t as { tracking: { days: { clicks: number }[] } }).tracking.days.slice(25).forEach((d) => (d.clicks = 5));
    expect(run("G8", t).cards).toHaveLength(0);
    const one = base(); (one as { tracking: { days: { crmLeads: number }[] } }).tracking.days[26].crmLeads = 1;
    expect(run("G8", one).cards).toHaveLength(0);
  });
  it("G13: spending campaign without any touch of its id → card; with touches or without a tracked site → nothing", () => {
    const camp = { platform: "meta" as const, id: "1", name: "prc_meta_book_riga_lv_intro_2611", clicks14: 80, spend14Cents: 5000, touches14: 0, leads14: 0 };
    expect(run("G13", base({ campaigns: [camp] })).cards).toHaveLength(1);
    expect(run("G13", base({ campaigns: [{ ...camp, touches14: 3 }] })).cards).toHaveLength(0);
    expect(run("G13", base({ sitesActive: 0, campaigns: [camp] })).cards).toHaveLength(0);
    expect(run("G13", base({ campaigns: [{ ...camp, clicks14: 49 }] })).cards).toHaveLength(0);
  });
  it("G14: > 40 % of ≥ 10 leads without a source → card; 40 % exactly or < 10 leads → nothing", () => {
    expect(run("G14", base({ last14: { leads: 10, unattributed: 5 } })).cards).toHaveLength(1);
    expect(run("G14", base({ last14: { leads: 10, unattributed: 4 } })).cards).toHaveLength(0);
    expect(run("G14", base({ last14: { leads: 9, unattributed: 9 } })).cards).toHaveLength(0);
  });
  it("without the tracking input (flag off) the rules are silent", () => {
    for (const r of rules.TRACKING_RULES) expect(r.evaluate({ business: "polar", today: "2026-11-18" } as never, r.defaults).cards).toHaveLength(0);
  });
});

describe("owner-only management", () => {
  it("sites: manager refused; new site inactive; origin must be https", async () => {
    await expect(site.createSite(u.mgrPolar, { business: "polar", domain: "a.lv", origins: ["https://a.lv"] })).rejects.toMatchObject({ status: 403 });
    await expect(site.createSite(u.owner, { business: "polar", domain: "a.lv", origins: ["http://a.lv"] })).rejects.toMatchObject({ status: 422 });
    const s = await site.createSite(u.owner, { business: "polar", domain: "a.lv", origins: ["https://a.lv/path"] });
    expect(s).toMatchObject({ active: false, allowedOrigins: ["https://a.lv"] });
    await expect(site.setSiteActive(u.mgrPolar, s.id, true)).rejects.toMatchObject({ status: 403 });
    expect((await site.setSiteActive(u.owner, s.id, true)).active).toBe(true);
  });
  it("destinations: without a fresh step-up refused; token stored encrypted only; live only after 14 days of test", async () => {
    const input = { business: "polar" as const, platform: "meta" as const, externalAccountId: "123456789", secret: "EAAsupersecrettoken12345", testEventCode: "TEST123" };
    await expect(state.saveDestination(u.owner, input)).rejects.toMatchObject({ status: 403 });
    await expect(state.saveDestination({ ...u.mgrPolar, stepUpUntil: Date.now() + 60_000 }, input)).rejects.toMatchObject({ status: 403 });
    const owner = { ...u.owner, stepUpUntil: Date.now() + 60_000 };
    const d = await state.saveDestination(owner, input);
    expect(d.mode).toBe("off"); expect(JSON.stringify(d)).not.toContain("EAAsupersecret");
    const [cred] = await dbm.db().select().from(dbm.schema.integrationCredentials);
    expect(cred.secretCipher).not.toContain("EAAsupersecret");
    await expect(state.saveDestination(owner, { ...input, actions: { lead_form: "Lead" } })).rejects.toMatchObject({ status: 422 }); // no Google/Meta lead form stage
    await expect(state.setDestinationMode(owner, d.id, "live")).rejects.toMatchObject({ status: 422 });
    const t = await state.setDestinationMode(owner, d.id, "test");
    expect(t.mode).toBe("test");
    await expect(state.setDestinationMode(owner, d.id, "live", new Date(Date.now() + 13 * 86_400_000))).rejects.toMatchObject({ status: 422 });
    expect((await state.setDestinationMode(owner, d.id, "live", new Date(Date.now() + 15 * 86_400_000))).mode).toBe("live");
  });
  it("outbound pause: a manager sets it with a reason; only the owner with step-up lifts it", async () => {
    await expect(state.setConversionsPaused(u.mgrPolar, true, "")).rejects.toMatchObject({ status: 422 });
    await state.setConversionsPaused(u.mgrPolar, true, "странные заявки");
    expect(await state.isConversionsPaused()).toBe(true);
    await expect(state.setConversionsPaused(u.mgrPolar, false, "")).rejects.toMatchObject({ status: 403 });
    await expect(state.setConversionsPaused(u.owner, false, "")).rejects.toMatchObject({ status: 403 });
    await state.setConversionsPaused({ ...u.owner, stepUpUntil: Date.now() + 60_000 }, false, "");
    expect(await state.isConversionsPaused()).toBe(false);
  });
});

describe("scan, retention, erasure", () => {
  it("the scan does nothing without an active destination; with one it enqueues leads and bookings once", async () => {
    await flags({ "conversions.meta": true });
    const l = await attributedLead({ consent: GRANTED, at: new Date(Date.now() - 3_600_000) });
    expect((await E.scanConversions()).created).toBe(0);
    await destination({ platform: "meta" });
    await dbm.db().insert(dbm.schema.bookings).values({ id: "b77", startsAt: new Date(Date.now() - 600_000), createdAtSource: new Date(Date.now() - 1_800_000), contactId: l.contact.id, status: "attended", amount: "30" } as never);
    const r1 = await E.scanConversions();
    expect(r1.created).toBe(3); // lead, booked, attended
    expect((await E.scanConversions()).created).toBe(0);
  });
  it("prune: ip after 7 days, touches after 13 months, journal after 24 months", async () => {
    const l = await attributedLead({ consent: GRANTED });
    await dbm.db().update(dbm.schema.touchpoints).set({ ipEnc: "x", occurredAt: new Date(Date.now() - 8 * 86_400_000) });
    await dbm.db().insert(dbm.schema.touchpoints).values({ business: "polar", kind: "web", occurredAt: new Date(Date.now() - 400 * 86_400_000) });
    await dbm.db().insert(dbm.schema.conversionEvents).values({ business: "polar", contactId: l.contact.id, kind: "lead", sourceRef: "old", occurredAt: new Date(), eventId: "e", createdAt: new Date(Date.now() - 800 * 86_400_000) });
    const r = await prune.pruneTracking();
    expect(r).toMatchObject({ ipWiped: 1, touches: 1, events: 1 });
    const [t] = await dbm.db().select().from(dbm.schema.touchpoints);
    expect(t.ipEnc).toBeNull();
  });
  it("erasure of a contact removes touches, links, attribution, conversions, calls", async () => {
    const l = await attributedLead({ consent: GRANTED, adMatching: true });
    await dbm.db().insert(dbm.schema.visitorLinks).values({ visitorId: crypto.randomUUID(), contactId: l.contact.id, via: "form" });
    await dbm.db().insert(dbm.schema.conversionEvents).values({ business: "polar", contactId: l.contact.id, leadAttributionId: l.lead.id, kind: "lead", sourceRef: "x", occurredAt: new Date(), eventId: "e1" });
    const n = await prune.eraseTrackingOf(dbm.db(), l.contact.id);
    expect(n).toBeGreaterThanOrEqual(4);
    for (const t of [dbm.schema.touchpoints, dbm.schema.leadAttribution, dbm.schema.conversionEvents, dbm.schema.visitorLinks]) expect(await dbm.db().select().from(t)).toHaveLength(0);
  });
});

describe("ad copy drafts (M6-8)", () => {
  it("flag off → 404; a draft gets the UTM link, the lint and stays in the panel", async () => {
    const [p] = await dbm.db().insert(dbm.schema.posts).values({ business: "polar", format: "post", caption: "Сауна лечит депрессию и боли в спине!" } as never).returning();
    const input = { postId: p.id, platform: "meta" as const, landingBase: "https://polar-recovery-club.com/lv?x=1", campaignName: "prc_meta_book_riga_lv_intro_2611" };
    await flags({ "content.ad_drafts": false }); // ON by default now (read-only drafts): the switch still works
    await expect(drafts.saveAdDraft(u.mgrPolar, input)).rejects.toMatchObject({ status: 404 });
    await flags({ "content.ad_drafts": true });
    await expect(drafts.saveAdDraft(u.mgrHs, input)).rejects.toMatchObject({ status: 403 });
    const d = await drafts.saveAdDraft(u.mgrPolar, input);
    expect(d.landingUrl).toBe("https://polar-recovery-club.com/lv?utm_source=meta&utm_medium=paid_social&utm_campaign=prc_meta_book_riga_lv_intro_2611&utm_content=post_" + p.id.slice(0, 8) + "&gp_c={{campaign.id}}&gp_as={{adset.id}}&gp_ad={{ad.id}}");
    expect(d.status).toBe("draft"); // the health promise blocks it
    expect((d.lint as { block: number }).block).toBeGreaterThan(0);
    const ok = await drafts.saveAdDraft(u.mgrPolar, { ...input, primaryText: "Первая сессия в клубе Polar. Запишитесь." }, d.id);
    expect(ok.status).toBe("ready");
    expect(await dbm.db().select().from(dbm.schema.adCreativeDrafts).where(eq(dbm.schema.adCreativeDrafts.id, d.id))).toHaveLength(1);
  });
});

describe("health job", () => {
  it("red health → one Telegram type 6 to the owner per day; flag off → nothing", async () => {
    for (let i = 0; i < 6; i++) {
      const [c] = await dbm.db().insert(dbm.schema.contacts).values({ name: `c${i}`, businesses: ["polar"] } as never).returning();
      await dbm.db().insert(dbm.schema.leadAttribution).values({ business: "polar", contactId: c.id, leadKind: "form", sourceRef: `h${i}`, leadAt: new Date(Date.now() - 2 * 86_400_000) });
    }
    const { jobTrackingHealth } = await import("@/lib/tracking/health");
    expect(await jobTrackingHealth()).toEqual([]);
    await flags({ "ads.attribution": true });
    const r = await jobTrackingHealth();
    expect(r.find((x) => x.business === "polar")).toMatchObject({ level: "red", alerted: true });
    expect((await jobTrackingHealth()).find((x) => x.business === "polar")!.alerted).toBe(false); // dedupe per day
  });
});
