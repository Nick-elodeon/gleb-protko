/**
 * M6-4: Meta CAPI — hashing, white list, health data never (`blocked_sensitive`), no consent / withdrawn (`skipped_consent`), duplicates,
 * request_key, `unknown` without automatic retry, the outbound pause, flags and destination mode. All through a fake fetch.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { flags, attributedLead, destination, recorder, ok, GRANTED, DENIED } from "./m6-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db"); let S: typeof import("@/lib/conversions/serialize"); let E: typeof import("@/lib/conversions/enqueue");
let M: typeof import("@/lib/conversions/meta"); let http: typeof import("@/lib/integrations/http"); let settings: typeof import("@/lib/settings");
beforeAll(async () => {
  dbm = await import("@/lib/db"); S = await import("@/lib/conversions/serialize"); E = await import("@/lib/conversions/enqueue"); M = await import("@/lib/conversions/meta");
  http = await import("@/lib/integrations/http"); settings = await import("@/lib/settings");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); settings.clearSettingsCache(); await flags({ "conversions.meta": true, "conversions.google": false }); });
afterEach(() => { http.setMetaFetch(null); });

const deliveries = () => dbm.db().select().from(dbm.schema.conversionDeliveries);
const fb = () => { const r = recorder(() => ok({ events_received: 1, fbtrace_id: "TRACE1" })); http.setMetaFetch(r.fetch); return r; };
const enqueueLead = async (l: Awaited<ReturnType<typeof attributedLead>>) => E.enqueueConversion({ business: "polar", kind: "lead", sourceRef: `lead:${l.lead.id}`, contactId: l.contact.id, occurredAt: l.lead.leadAt, lead: l.lead });
const later = () => new Date(Date.now() + 2 * 3_600_000); // after the anti-spam hold

describe("serializer (pure)", () => {
  it("SHA-256 of normalized e-mail / phone; ip, ua, fbc, fbp, lead_id, ctwa_clid are NOT hashed", () => {
    const e = S.buildMetaEvent({ eventName: "Lead", actionSource: "website", eventTime: new Date("2026-11-18T10:00:00Z"), eventId: "ev1", eventSourceUrl: "https://polar-recovery-club.com/lv?gclid=1&email=a@b.lv",
      email: "  Anna@Example.COM ", phone: "20 000 001", ip: "203.0.113.7", userAgent: "UA", fbc: "fb.1.1.abc", fbp: "fb.1.1.123", leadId: "123456789012345", ctwaClid: "CT1", withUserData: true });
    const ud = e.user_data as Record<string, unknown>;
    expect(ud.em).toEqual([S.sha256("anna@example.com")]);
    expect(ud.ph).toEqual([S.sha256("37120000001")]);
    expect(ud).toMatchObject({ client_ip_address: "203.0.113.7", client_user_agent: "UA", fbc: "fb.1.1.abc", fbp: "fb.1.1.123", lead_id: "123456789012345", ctwa_clid: "CT1" });
    expect(e.event_source_url).toBe("https://polar-recovery-club.com/lv"); // query dropped
    expect(e.event_time).toBe(Math.floor(Date.parse("2026-11-18T10:00:00Z") / 1000));
  });
  it("white list: unknown input fields never reach the payload; an extra key fails the check; event names only from the list", () => {
    const input = { eventName: "Purchase", actionSource: "physical_store", eventTime: new Date(), eventId: "x", valueCents: 2500, withUserData: false, health: "asthma", service: "криосауна" } as never;
    const e = S.buildMetaEvent(input);
    expect(JSON.stringify(e)).not.toContain("asthma"); expect(JSON.stringify(e)).not.toContain("криосауна");
    expect(e.custom_data).toEqual({ value: 25, currency: "EUR" });
    expect(() => S.assertWhitelisted({ ...e, custom_data: { value: 1, content_name: "x" } }, "meta")).toThrow(/белого списка/);
    expect(() => S.assertWhitelisted({ ...e, user_data: { em: ["h"], db: ["1990"] } }, "meta")).toThrow(/белого списка/);
    expect(() => S.buildMetaEvent({ eventName: "AnxietyLead" as never, actionSource: "website", eventTime: new Date(), eventId: "x", withUserData: false })).toThrow();
  });
  it("sensitivity: health keys, a state word in the campaign / UTM / landing path → blocked", () => {
    expect(S.sensitiveReason({ extra: { waiver_answers: "x" } })).toMatch(/здоров/);
    expect(S.sensitiveReason({ utmCampaign: "prc_meta_book_riga_ru_depression_2611" })).toBeTruthy();
    expect(S.sensitiveReason({ landingPath: "/ru/stress-relief/sāpes" })).toBeTruthy();
    expect(S.sensitiveReason({ utmCampaign: "prc_meta_book_riga_lv_intro_2611", landingPath: "/lv/session" })).toBeNull();
  });
});

describe("enqueue", () => {
  it("nothing is queued while the destination is off or the flag is off", async () => {
    const l = await attributedLead({ consent: GRANTED });
    await destination({ platform: "meta", mode: "test" });
    await dbm.db().update(dbm.schema.conversionDestinations).set({ mode: "off" });
    expect((await enqueueLead(l)).deliveries).toHaveLength(0);
    await dbm.db().update(dbm.schema.conversionDestinations).set({ mode: "test" });
    await flags({ "conversions.meta": false });
    const l2 = await attributedLead({ consent: GRANTED });
    expect((await enqueueLead(l2)).deliveries).toHaveLength(0);
  });
  it("no consent → skipped_consent (and it is never sent)", async () => {
    const l = await attributedLead({ consent: DENIED });
    await destination({ platform: "meta" });
    const r = await enqueueLead(l);
    expect(r.deliveries[0]).toMatchObject({ status: "skipped_consent" });
    const f = fb();
    await M.deliverMeta(later());
    expect(f.calls).toHaveLength(0);
  });
  it("health / state word in the campaign → blocked_sensitive, never sent", async () => {
    const l = await attributedLead({ consent: GRANTED, utmCampaign: "prc_meta_book_riga_ru_backpain sāpes_2611" });
    await destination({ platform: "meta" });
    expect((await enqueueLead(l)).deliveries[0]).toMatchObject({ status: "blocked_sensitive" });
  });
  it("the same stage twice → one event, one delivery (duplicate)", async () => {
    const l = await attributedLead({ consent: GRANTED });
    await destination({ platform: "meta" });
    const a = await enqueueLead(l), b = await enqueueLead(l);
    expect(a.created).toBe(true); expect(b.created).toBe(false);
    expect(await deliveries()).toHaveLength(1);
  });
  it("a Lead Ads lead is not sent as Lead (Meta has it); a lead of Google is not sent to Meta", async () => {
    await destination({ platform: "meta" });
    const la = await attributedLead({ consent: GRANTED, leadKind: "meta_lead" });
    expect((await enqueueLead(la)).deliveries).toHaveLength(0);
    const lg = await attributedLead({ consent: GRANTED, platform: "google" });
    expect((await enqueueLead(lg)).deliveries).toHaveLength(0);
  });
});

describe("deliver", () => {
  it("sends after the hold with test_event_code in test mode; request_key set; hashed data only", async () => {
    const l = await attributedLead({ consent: GRANTED, email: "Lead@Example.com" });
    await destination({ platform: "meta", mode: "test" });
    await enqueueLead(l);
    const f = fb();
    expect((await M.deliverMeta(new Date())).sent).toBe(0); // the anti-spam hold
    const rep = await M.deliverMeta(later());
    expect(rep.sent).toBe(1);
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].url).toContain("/123456789/events");
    const body = new URLSearchParams(f.calls[0].body);
    expect(body.get("test_event_code")).toBe("TEST123");
    const data = JSON.parse(body.get("data")!);
    expect(data[0]).toMatchObject({ event_name: "Lead", action_source: "website", event_id: l.lead.leadEventId });
    expect(f.calls[0].body).not.toContain("lead@example.com");
    expect(data[0].user_data.em[0]).toBe(S.sha256("lead@example.com"));
    const [d] = await deliveries();
    expect(d).toMatchObject({ status: "sent", requestId: "TRACE1" });
    expect(d.requestKey).toMatch(/^[0-9a-f]{40}$/);
  });
  it("consent withdrawn between enqueue and send → skipped_consent at send time", async () => {
    const l = await attributedLead({ consent: GRANTED });
    await destination({ platform: "meta" });
    await enqueueLead(l);
    await dbm.db().insert(dbm.schema.consentRecords).values({ contactId: l.contact.id, purpose: "ad_matching", status: "withdrawn", source: "chat" });
    const f = fb();
    const rep = await M.deliverMeta(later());
    expect(rep.skipped).toBe(1); expect(f.calls).toHaveLength(0);
    expect((await deliveries())[0].status).toBe("skipped_consent");
  });
  it("network gives no answer → unknown, and the next run does NOT retry it", async () => {
    const l = await attributedLead({ consent: GRANTED });
    await destination({ platform: "meta" });
    await enqueueLead(l);
    const r = recorder(() => { throw new Error("socket hang up access_token=EAAsecret123456789"); });
    http.setMetaFetch(r.fetch);
    expect((await M.deliverMeta(later())).unknown).toBe(1);
    const [d] = await deliveries();
    expect(d.status).toBe("unknown"); expect(d.error).not.toContain("EAAsecret");
    await M.deliverMeta(new Date(Date.now() + 5 * 3_600_000));
    expect(r.calls).toHaveLength(1);
  });
  it("an error answer (4xx) → rejected with a scrubbed message; 5xx → back to the queue with backoff", async () => {
    const l = await attributedLead({ consent: GRANTED });
    await destination({ platform: "meta" });
    await enqueueLead(l);
    http.setMetaFetch(recorder(() => ok({ error: { message: "Invalid parameter", code: 100, is_transient: false } }, 400)).fetch);
    expect((await M.deliverMeta(later())).rejected).toBe(1);
    const l2 = await attributedLead({ consent: GRANTED });
    await enqueueLead(l2);
    http.setMetaFetch(recorder(() => ok({ error: { message: "Service unavailable", code: 2, is_transient: true } }, 503)).fetch);
    expect((await M.deliverMeta(later())).retry).toBe(1);
    const d2 = (await deliveries()).find((d) => d.status === "queued");
    expect(d2!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
  });
  it("the outbound pause: nothing leaves, nothing is lost", async () => {
    const l = await attributedLead({ consent: GRANTED });
    await destination({ platform: "meta" });
    await enqueueLead(l);
    await settings.setSetting("tracking", { ...(await settings.getSetting("tracking")), conversionsPaused: true });
    const f = fb();
    expect((await M.deliverMeta(later())).paused).toBe(true);
    expect(f.calls).toHaveLength(0);
    expect((await deliveries())[0].status).toBe("queued");
  });
  it("Polar visit → Purchase physical_store with value; messaging lead → LeadSubmitted business_messaging with ctwa_clid", async () => {
    const d = await destination({ platform: "meta", mode: "live" });
    await dbm.db().update(dbm.schema.conversionDestinations).set({ config: { waba_id: "555000111" } }).where(eq(dbm.schema.conversionDestinations.id, d.id));
    const l = await attributedLead({ consent: GRANTED, at: new Date(Date.now() - 2 * 3_600_000) });
    await E.enqueueConversion({ business: "polar", kind: "attended", sourceRef: "booking:b1", contactId: l.contact.id, occurredAt: new Date(Date.now() - 3_600_000), valueCents: 3500 });
    const m = await attributedLead({ consent: GRANTED, leadKind: "wa", clickIds: { ctwa_clid: "CTWA1" } });
    await enqueueLead(m);
    const f = fb();
    await M.deliverMeta(later());
    const data = JSON.parse(new URLSearchParams(f.calls[0].body).get("data")!) as Record<string, unknown>[];
    const purchase = data.find((x) => x.event_name === "Purchase")!;
    expect(purchase).toMatchObject({ action_source: "physical_store", custom_data: { value: 35, currency: "EUR" } });
    const msg = data.find((x) => x.event_name === "LeadSubmitted")!;
    expect(msg).toMatchObject({ action_source: "business_messaging", messaging_channel: "whatsapp", user_data: expect.objectContaining({ ctwa_clid: "CTWA1", whatsapp_business_account_id: "555000111" }) });
    expect(new URLSearchParams(f.calls[0].body).get("test_event_code")).toBeNull(); // live
  });
});
