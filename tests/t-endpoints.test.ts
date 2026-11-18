/** M6-1: /api/t/intent and /api/t/lead — flag, site, origin (CORS), limits, honeypot, consent rules (no cookie / no PII without consent). */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { flags, mkSite, req, leadBody, GRANTED, DENIED, ORIGIN, countRows } from "./m6-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db"); let intent: typeof import("@/app/api/t/intent/route"); let lead: typeof import("@/app/api/t/lead/route");
beforeAll(async () => { dbm = await import("@/lib/db"); intent = await import("@/app/api/t/intent/route"); lead = await import("@/app/api/t/lead/route"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); await flags({ "tracking.sites": true }); });

const touches = () => dbm.db().select().from(dbm.schema.touchpoints);

describe("front door", () => {
  it("flag off → 503; unknown / inactive site → 404; foreign origin → 403 without CORS headers", async () => {
    const site = await mkSite();
    await flags({ "tracking.sites": false });
    expect((await intent.POST(req("/api/t/intent", { k: site.siteKey, kind: "wa_click" }))).status).toBe(503);
    await flags({ "tracking.sites": true });
    expect((await intent.POST(req("/api/t/intent", { k: "gpk_doesnotexist1", kind: "wa_click" }))).status).toBe(404);
    const off = await mkSite({ active: false, origin: "https://homestory-riga.com", business: "homestory" });
    expect((await intent.POST(req("/api/t/intent", { k: off.siteKey, kind: "wa_click" }, { origin: "https://homestory-riga.com" }))).status).toBe(404);
    const r = await intent.POST(req("/api/t/intent", { k: site.siteKey, kind: "wa_click" }, { origin: "https://evil.example" }));
    expect(r.status).toBe(403);
    expect(r.headers.get("access-control-allow-origin")).toBeNull();
    const noOrigin = await lead.POST(req("/api/t/lead", leadBody(site), { origin: null }));
    expect(noOrigin.status).toBe(403);
    expect(await countRows("touchpoints")).toBe(0);
    expect(await countRows("contacts")).toBe(0);
  });
  it("preflight answers only for an origin of an active site; never `*`", async () => {
    await mkSite();
    const good = await intent.OPTIONS(new Request("https://panel.example/api/t/intent", { method: "OPTIONS", headers: { origin: ORIGIN } }));
    expect(good.status).toBe(204);
    expect(good.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    const bad = await intent.OPTIONS(new Request("https://panel.example/api/t/intent", { method: "OPTIONS", headers: { origin: "https://evil.example" } }));
    expect(bad.status).toBe(403);
  });
  it("a site of another business does not accept the origin of this one (no cross-business writes)", async () => {
    await mkSite({ business: "homestory", origin: "https://homestory-riga.com" });
    const polar = await mkSite();
    const r = await lead.POST(req("/api/t/lead", leadBody(polar), { origin: "https://homestory-riga.com" }));
    expect(r.status).toBe(403);
  });
  it("rate limit per ip on leads → 429", async () => {
    const site = await mkSite();
    const codes: number[] = [];
    for (let i = 0; i < 7; i++) codes.push((await lead.POST(req("/api/t/lead", leadBody(site, { phone: `+3712000010${i}`, email: `x${i}@example.com` }), { ip: "10.9.9.9" }))).status);
    expect(codes.slice(0, 5).every((c) => c === 200)).toBe(true);
    expect(codes).toContain(429);
  });
});

describe("intent", () => {
  it("without consent: no visitor id, no click ids, no ip — UTM only", async () => {
    const site = await mkSite();
    const r = await intent.POST(req("/api/t/intent", { k: site.siteKey, kind: "tel_click", vid: crypto.randomUUID(), consent: DENIED, q: { utm_source: "meta", utm_medium: "paid_social", utm_campaign: "prc_meta_book_riga_lv_intro_2611", fbclid: "AbC123", gp_c: "1200001" }, path: "/lv/?email=a@b.lv" }));
    expect(r.status).toBe(200);
    expect(r.headers.get("set-cookie")).toBeNull(); // the server never sets a cookie
    const [t] = await touches();
    expect(t.visitorId).toBeNull(); expect(t.clickIds).toEqual({}); expect(t.ipEnc).toBeNull();
    expect(t.platform).toBe("meta"); expect(t.campaignId).toBe("1200001"); expect(t.namingOk).toBe(true);
    expect(t.landingPath).toBe("/lv/"); // query dropped
    expect(t.kind).toBe("phone_click");
  });
  it("with consent: visitor id and click ids are kept; ip only encrypted", async () => {
    const site = await mkSite();
    const vid = crypto.randomUUID();
    await intent.POST(req("/api/t/intent", { k: site.siteKey, kind: "page", vid, consent: GRANTED, q: { gclid: "Gclid_1", utm_source: "google", utm_medium: "cpc" } }, { ip: "203.0.113.7" }));
    const [t] = await touches();
    expect(t.visitorId).toBe(vid); expect(t.clickIds).toEqual({ gclid: "Gclid_1" }); expect(t.platform).toBe("google");
    expect(t.ipEnc).toBeTruthy(); expect(t.ipEnc).not.toContain("203.0.113.7");
  });
  it("a bare visit without a source is not stored; WhatsApp click returns a neutral ref code", async () => {
    const site = await mkSite();
    const bare = await (await intent.POST(req("/api/t/intent", { k: site.siteKey, kind: "page", consent: GRANTED }))).json();
    expect(bare.stored).toBe(false);
    const wa = await (await intent.POST(req("/api/t/intent", { k: site.siteKey, kind: "wa_click", consent: DENIED }))).json();
    expect(wa.ref).toMatch(/^[A-Z2-9]{6}$/);
    const [t] = await touches();
    expect(t.refCode).toBe(wa.ref);
  });
  it("bad JSON / oversized body → 400", async () => {
    const site = await mkSite();
    expect((await intent.POST(req("/api/t/intent", "{not json"))).status).toBe(400);
    expect((await intent.POST(req("/api/t/intent", { k: site.siteKey, kind: "page", pad: "x".repeat(20_000) }))).status).toBe(400);
  });
});

describe("lead", () => {
  it("creates contact, deal, task, consents, touch and attribution in one go; the touch carries no personal data", async () => {
    const site = await mkSite();
    const vid = crypto.randomUUID();
    const r = await lead.POST(req("/api/t/lead", leadBody(site, { vid, consent: GRANTED, ad_matching: true, q: { utm_source: "meta", utm_medium: "paid_social", utm_campaign: "prc_meta_book_riga_lv_intro_2611", fbclid: "Fb_1", gp_c: "1200001", gp_ad: "1300001" } })));
    expect(r.status).toBe(200);
    const j = await r.json();
    const [c] = await dbm.db().select().from(dbm.schema.contacts);
    expect(c.phone).toBe("+37120000001");
    const purposes = (await dbm.db().select().from(dbm.schema.consentRecords).where(eq(dbm.schema.consentRecords.contactId, c.id))).map((x) => x.purpose).sort();
    expect(purposes).toEqual(["ad_matching", "data_processing"]);
    const [la] = await dbm.db().select().from(dbm.schema.leadAttribution);
    expect(la).toMatchObject({ platform: "meta", method: "click_id", confidence: "high", campaignId: "1200001", adId: "1300001", leadKind: "form" });
    expect(la.leadEventId).toBe(j.event_id);
    const ts = await touches();
    expect(ts.length).toBe(1);
    const text = JSON.stringify(ts[0]);
    expect(text).not.toContain("+37120000001"); expect(text).not.toContain("anna@example.com"); expect(text).not.toContain("Anna");
    expect(await countRows("tasks")).toBe(1);
    expect(await countRows("deals")).toBe(1);
  });
  it("without consent and without ad_matching: the lead is accepted, click ids are not kept, no visitor link", async () => {
    const site = await mkSite();
    await lead.POST(req("/api/t/lead", leadBody(site, { vid: crypto.randomUUID(), consent: DENIED, q: { utm_source: "google", utm_medium: "cpc", gclid: "G1" } })));
    const [t] = await touches();
    expect(t.clickIds).toEqual({}); expect(t.visitorId).toBeNull(); expect(t.ipEnc).toBeNull();
    expect(await countRows("visitor_links")).toBe(0);
    const [la] = await dbm.db().select().from(dbm.schema.leadAttribution);
    expect(la.method).toBe("utm"); // UTM of the page itself still names the campaign
  });
  it("honeypot filled → 200 and nothing stored; too fast → 422; no consent → 422", async () => {
    const site = await mkSite();
    expect((await lead.POST(req("/api/t/lead", leadBody(site, { website: "http://spam" })))).status).toBe(200);
    expect(await countRows("contacts")).toBe(0);
    expect((await lead.POST(req("/api/t/lead", leadBody(site, { t_ms: 300 })))).status).toBe(422);
    expect((await lead.POST(req("/api/t/lead", leadBody(site, { consent_processing: false })))).status).toBe(422);
    expect(await countRows("contacts")).toBe(0);
  });
  it("the same person twice within 30 days: CRM keeps both requests (the repeat as an activity of the deal, M6 review), attribution counts one lead", async () => {
    const site = await mkSite();
    await lead.POST(req("/api/t/lead", leadBody(site)));
    await lead.POST(req("/api/t/lead", leadBody(site)));
    expect(await countRows("deals")).toBe(1);
    expect((await dbm.db().select().from(dbm.schema.activities)).filter((a) => a.text.startsWith("Повторная заявка"))).toHaveLength(1);
    expect(await countRows("lead_attribution")).toBe(1);
  });
});
