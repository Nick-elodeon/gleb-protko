/**
 * M6-1 / M0-6: WhatsApp `[ref:…]` code and Telegram `/start …` link a site click to the person; Click-to-WhatsApp `referral`, Instagram
 * `referral.ad_id` and Lead Ads ids become deterministic touches; a repeated webhook does not duplicate anything; referral texts are not stored.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { flags, mkSite, req, DENIED } from "./m6-setup";

useTestEnv();
process.env.WHATSAPP_PHONE_ID_POLAR = "PHONE_POLAR";
process.env.WHATSAPP_PHONE_ID_HOMESTORY = "PHONE_HS";
process.env.IG_INBOX_ID_POLAR = "IG_POLAR";
process.env.META_PAGE_ID_POLAR = "PAGE_POLAR";
process.env.META_PAGE_ID_HOMESTORY = "PAGE_HS";
process.env.META_ADS_ACCESS_TOKEN = "ADS";
vi.mock("@/lib/queue", () => ({ Q: { syncBookings: "sync-bookings" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db"); let hooks: typeof import("@/lib/crm/webhooks"); let ref: typeof import("@/lib/tracking/refcode"); let intent: typeof import("@/app/api/t/intent/route");
beforeAll(async () => {
  dbm = await import("@/lib/db"); hooks = await import("@/lib/crm/webhooks"); ref = await import("@/lib/tracking/refcode"); intent = await import("@/app/api/t/intent/route");
  hooks.setWebhookFetch((async (url: RequestInfo | URL) => {
    const u = String(url);
    if (u.includes("LG1")) return new Response(JSON.stringify({ field_data: [{ name: "full_name", values: ["Ilze"] }, { name: "phone_number", values: ["+37129990001"] }], campaign_name: "prc_meta_lead_riga_lv_intro_2611", ad_id: "1300001", adset_id: "1250001", campaign_id: "1200001", form_id: "9000001", created_time: "2026-11-18T08:00:00+0000" }), { status: 200 });
    return new Response(JSON.stringify({ error: { message: "nope" } }), { status: 400 });
  }) as typeof fetch);
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); await flags({ "tracking.sites": true }); });

const wa = (id: string, text: string, referral?: Record<string, unknown>, from = "37120000777") => ({
  object: "whatsapp_business_account",
  entry: [{ id: "WABA", changes: [{ field: "messages", value: { metadata: { phone_number_id: "PHONE_POLAR" }, contacts: [{ wa_id: from, profile: { name: "Jānis" } }], messages: [{ from, id, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: text }, ...(referral ? { referral } : {}) }] } }] }],
});

describe("codes", () => {
  it("parse [ref:…] and /start …; ambiguous characters are not in the alphabet", () => {
    const c = ref.newRefCode();
    expect(c).toMatch(/^[A-HJ-KMNP-Z2-9]{6}$/);
    expect(ref.refFromText(`Labdien! ${ref.waText("", c)}`)).toBe(c);
    expect(ref.refFromStart(`/start ${c}`)).toBe(c);
    expect(ref.refFromStart("/start")).toBeNull();
    expect(ref.refFromText("[ref:abc]")).toBeNull();
  });
});

describe("WhatsApp", () => {
  it("a site click → [ref:CODE] in the first message links the touch to the contact and makes the lead (by UTM)", async () => {
    const site = await mkSite();
    const r = await (await intent.POST(req("/api/t/intent", { k: site.siteKey, kind: "wa_click", consent: DENIED, q: { utm_source: "meta", utm_medium: "paid_social", utm_campaign: "prc_meta_msg_riga_lv_intro_2611", gp_c: "1200009" } }))).json();
    await hooks.handleMeta(wa("wamid.1", `Sveiki! [ref:${r.ref}]`) as never);
    const [t] = await dbm.db().select().from(dbm.schema.touchpoints).where(eq(dbm.schema.touchpoints.refCode, r.ref));
    expect(t.contactId).toBeTruthy();
    const [la] = await dbm.db().select().from(dbm.schema.leadAttribution);
    expect(la).toMatchObject({ leadKind: "wa", platform: "meta", campaignId: "1200009", method: "utm" });
  });
  it("Click-to-WhatsApp referral: deterministic touch with ctwa_clid and the ad id; headline / body are not stored; a repeat is no duplicate", async () => {
    const referral = { source_id: "1300077", source_type: "ad", source_url: "https://fb.me/x", ctwa_clid: "ARAkctwa_CLID", headline: "Сауна от боли в спине", body: "текст" };
    await hooks.handleMeta(wa("wamid.2", "Hello", referral) as never);
    await hooks.handleMeta(wa("wamid.2", "Hello", referral) as never);
    const ts = await dbm.db().select().from(dbm.schema.touchpoints);
    expect(ts.length).toBe(1);
    expect(ts[0]).toMatchObject({ kind: "ctwa", adId: "1300077", platform: "meta" });
    expect(ts[0].clickIds).toEqual({ ctwa_clid: "ARAkctwa_CLID" });
    expect(JSON.stringify(ts[0])).not.toContain("боли");
    const [la] = await dbm.db().select().from(dbm.schema.leadAttribution);
    expect(la).toMatchObject({ method: "ctwa_ad", confidence: "deterministic", adId: "1300077" });
    expect(await dbm.db().select().from(dbm.schema.leadAttribution)).toHaveLength(1);
  });
  it("an unknown code links nothing; a plain first message is an unknown-source lead", async () => {
    await hooks.handleMeta(wa("wamid.3", "Hi [ref:ZZZZZZ]") as never);
    const [la] = await dbm.db().select().from(dbm.schema.leadAttribution);
    expect(la).toMatchObject({ leadKind: "wa", method: "unknown", platform: "unknown" });
  });
});

describe("Instagram and Telegram", () => {
  it("Instagram referral.ad_id (source ADS) → ig_dm deterministic with ig_sid", async () => {
    await hooks.handleMeta({ object: "instagram", entry: [{ id: "IG_POLAR", messaging: [{ sender: { id: "IGSID55" }, recipient: { id: "IG_POLAR" }, timestamp: Date.now(), message: { mid: "m1", text: "Cena?", referral: { ad_id: "1300088", source: "ADS", type: "OPEN_THREAD", ads_context_data: { ad_title: "secret title" } } } }] }] } as never);
    const [t] = await dbm.db().select().from(dbm.schema.touchpoints);
    expect(t).toMatchObject({ kind: "ig_dm", adId: "1300088" });
    expect(t.clickIds).toEqual({ ig_sid: "IGSID55" });
    expect(JSON.stringify(t)).not.toContain("secret title");
    const [la] = await dbm.db().select().from(dbm.schema.leadAttribution);
    expect(la.method).toBe("ig_ctd_ad");
  });
  it("Telegram /start CODE links the site click", async () => {
    const site = await mkSite();
    const r = await (await intent.POST(req("/api/t/intent", { k: site.siteKey, kind: "tg_click", consent: DENIED, q: { utm_source: "google", utm_medium: "cpc", utm_campaign: "x" } }))).json();
    await hooks.handleTelegramClient("polar", { update_id: 1, message: { message_id: 1, date: Math.floor(Date.now() / 1000), chat: { id: 501 }, from: { id: 501, first_name: "Pēteris" }, text: `/start ${r.ref}` } });
    const [t] = await dbm.db().select().from(dbm.schema.touchpoints);
    expect(t.contactId).toBeTruthy();
    const [la] = await dbm.db().select().from(dbm.schema.leadAttribution);
    expect(la).toMatchObject({ leadKind: "tg", platform: "google" });
  });
});

describe("Lead Ads", () => {
  it("all ids saved in meta_leads (field names only), a deterministic touch and the lead", async () => {
    await hooks.handleMeta({ object: "page", entry: [{ id: "PAGE_POLAR", changes: [{ field: "leadgen", value: { leadgen_id: "LG1", page_id: "PAGE_POLAR", form_id: "9000001", ad_id: "1300001" } }] }] } as never);
    const [m] = await dbm.db().select().from(dbm.schema.metaLeads);
    expect(m).toMatchObject({ leadgenId: "LG1", business: "polar", adId: "1300001", adsetId: "1250001", campaignId: "1200001", formId: "9000001", status: "enriched" });
    expect(m.fieldNames).toEqual(["full_name", "phone_number"]);
    expect(JSON.stringify(m)).not.toContain("+37129990001");
    expect(m.contactId).toBeTruthy(); expect(m.dealId).toBeTruthy();
    const [la] = await dbm.db().select().from(dbm.schema.leadAttribution);
    expect(la).toMatchObject({ leadKind: "meta_lead", method: "leadgen", confidence: "deterministic", campaignId: "1200001", adId: "1300001" });
  });
  it("a lead of an unknown page: meta_leads row «unrouted», no contact in any business", async () => {
    await hooks.handleMeta({ object: "page", entry: [{ id: "PAGE_X", changes: [{ field: "leadgen", value: { leadgen_id: "LG1", page_id: "PAGE_X" } }] }] } as never);
    const [m] = await dbm.db().select().from(dbm.schema.metaLeads);
    expect(m.status).toBe("unrouted"); expect(m.business).toBeNull();
    expect(await dbm.db().select().from(dbm.schema.contacts)).toHaveLength(0);
  });
});
