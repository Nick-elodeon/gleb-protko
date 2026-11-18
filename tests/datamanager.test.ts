/**
 * M6-5: Google Data Manager `events:ingest` through a fake fetch — scope `datamanager`, ≤ 2 000, transactionId, gclid → wbraid → gbraid,
 * ECL (hashed e-mail / phone) only with consent and ≤ 63 days, click ≤ 90 days, corrections by the same transactionId ≤ 55 days,
 * consent in the request, `validateOnly` in test mode, «клик не обработан» → again in 6 h, network → unknown (no retry).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";
import { flags, attributedLead, destination, recorder, ok, GRANTED, DENIED } from "./m6-setup";
import { ACCESS_TOKEN } from "./fixtures/google/fake";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db"); let E: typeof import("@/lib/conversions/enqueue"); let G: typeof import("@/lib/conversions/google"); let S: typeof import("@/lib/conversions/serialize");
let http: typeof import("@/lib/integrations/http"); let auth: typeof import("@/lib/integrations/google/auth");
beforeAll(async () => { dbm = await import("@/lib/db"); E = await import("@/lib/conversions/enqueue"); G = await import("@/lib/conversions/google"); S = await import("@/lib/conversions/serialize"); http = await import("@/lib/integrations/http"); auth = await import("@/lib/integrations/google/auth"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); auth.clearTokenCache(); await flags({ "conversions.google": true, "conversions.meta": false }); });
afterEach(() => http.setIntegrationFetch(null));

type Ingest = { destinations: { productDestinationId: string; operatingAccount: { accountId: string }; reference: string }[]; events: Record<string, any>[]; validateOnly: boolean; encoding: string };
function fakeDM(answer: (body: Ingest) => Response = () => ok({ requestId: "REQ-1" })) {
  const r = recorder((url, body) => {
    if (url.includes("oauth2.googleapis.com/token")) return ok({ access_token: ACCESS_TOKEN, expires_in: 3600 });
    if (url === G.INGEST_URL) return answer(JSON.parse(body));
    return ok({ error: "unexpected" }, 404);
  });
  http.setIntegrationFetch(r.fetch);
  return { ...r, ingests: () => r.calls.filter((c) => c.url === G.INGEST_URL).map((c) => JSON.parse(c.body) as Ingest) };
}
const booked = (l: Awaited<ReturnType<typeof attributedLead>>, ref: string, at = new Date()) =>
  E.enqueueConversion({ business: "polar", kind: "booked", sourceRef: ref, contactId: l.contact.id, occurredAt: at });

describe("payload (pure)", () => {
  it("one click id in the order gclid → wbraid → gbraid; user data only with consent; consent flags", () => {
    const e = S.buildGoogleEvent({ transactionId: "t1", eventTime: new Date("2026-11-18T13:07:01Z"), gclid: "G", wbraid: "W", gbraid: "B", email: "A.B@gmail.com", phone: "20000001", withUserData: true, valueCents: 2500, destinationRef: "booked", adUserData: true, adPersonalization: false });
    expect(e.adIdentifiers).toEqual({ gclid: "G" });
    expect(e.eventTimestamp).toBe("2026-11-18T15:07:01+02:00");
    expect(e.userData).toEqual({ userIdentifiers: [{ emailAddress: S.sha256("ab@gmail.com") }, { phoneNumber: S.sha256("+37120000001") }] });
    expect(e.consent).toEqual({ adUserData: "CONSENT_GRANTED", adPersonalization: "CONSENT_DENIED" });
    const w = S.buildGoogleEvent({ transactionId: "t2", eventTime: new Date(), wbraid: "W", gbraid: "B", withUserData: true, email: "x@y.lv", destinationRef: "booked", adUserData: false, adPersonalization: false });
    expect(w.adIdentifiers).toEqual({ wbraid: "W" }); expect(w.userData).toBeUndefined();
  });
});

describe("deliver", () => {
  it("test mode: validateOnly, scope datamanager, transactionId = event id, the action of the stage; no raw e-mail in the request", async () => {
    const l = await attributedLead({ platform: "google", consent: GRANTED, email: "Client@Example.com", at: new Date(Date.now() - 2 * 3_600_000) });
    await destination({ platform: "google", mode: "test" });
    const r = await booked(l, "booking:g1");
    expect(r.deliveries[0]).toMatchObject({ destination: "google_dm", status: "queued" });
    const f = fakeDM();
    const rep = await G.deliverGoogle();
    expect(rep.sent).toBe(1);
    const tokenCall = f.calls.find((c) => c.url.includes("oauth2"))!;
    const jwt = new URLSearchParams(tokenCall.body).get("assertion")!;
    expect(JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString()).scope).toBe(auth.DATAMANAGER_SCOPE);
    const [body] = f.ingests();
    expect(body.validateOnly).toBe(true); expect(body.encoding).toBe("HEX");
    expect(body.destinations[0]).toMatchObject({ productDestinationId: "222", operatingAccount: { accountId: "1234567890", accountType: "GOOGLE_ADS" }, reference: "booked" });
    expect(body.events[0].transactionId).toBe(E.stableEventId("booked", "booking:g1"));
    expect(body.events[0].adIdentifiers).toEqual({ gclid: "Gclid_ABC" });
    expect(JSON.stringify(body)).not.toContain("client@example.com");
    expect(body.events[0].userData.userIdentifiers[0].emailAddress).toBe(S.sha256("client@example.com"));
    const [d] = await dbm.db().select().from(dbm.schema.conversionDeliveries);
    expect(d).toMatchObject({ status: "sent", validateOnly: true, requestId: "REQ-1" });
  });
  it("a lead without any Google click id is not a Google delivery at all; no consent → skipped_consent", async () => {
    await destination({ platform: "google" });
    const meta = await attributedLead({ platform: "meta", consent: GRANTED, at: new Date(Date.now() - 3_600_000) });
    expect((await booked(meta, "booking:m1")).deliveries).toHaveLength(0);
    const g = await attributedLead({ platform: "google", consent: DENIED, at: new Date(Date.now() - 3_600_000) });
    expect((await booked(g, "booking:g2")).deliveries[0]).toMatchObject({ status: "skipped_consent" });
  });
  it("click older than 90 days → expired; 63–90 days → sent without user data", async () => {
    await destination({ platform: "google" });
    const old = await attributedLead({ platform: "google", consent: GRANTED, at: new Date(Date.now() - 95 * 86_400_000) });
    await dbm.db().update(dbm.schema.leadAttribution).set({ leadAt: new Date(Date.now() - 95 * 86_400_000) });
    expect((await E.enqueueConversion({ business: "polar", kind: "booked", sourceRef: "booking:old", contactId: old.contact.id, occurredAt: new Date(), lead: old.lead })).deliveries[0]).toMatchObject({ status: "expired" });
    await resetDb(); await flags({ "conversions.google": true });
    await destination({ platform: "google" });
    const mid = await attributedLead({ platform: "google", consent: GRANTED, at: new Date(Date.now() - 70 * 86_400_000) });
    await E.enqueueConversion({ business: "polar", kind: "booked", sourceRef: "booking:mid", contactId: mid.contact.id, occurredAt: new Date(), lead: mid.lead });
    const f = fakeDM();
    await G.deliverGoogle();
    const [body] = f.ingests();
    expect(body.events[0].adIdentifiers).toEqual({ gclid: "Gclid_ABC" });
    expect(body.events[0].userData).toBeUndefined();
  });
  it("a correction keeps the transactionId; after 55 days no correction", async () => {
    const l = await attributedLead({ platform: "google", consent: GRANTED, at: new Date(Date.now() - 3_600_000) });
    await destination({ platform: "google", mode: "live" });
    const r = await E.enqueueConversion({ business: "polar", kind: "attended", sourceRef: "booking:c1", contactId: l.contact.id, occurredAt: new Date(), valueCents: 2500 });
    const f = fakeDM();
    await G.deliverGoogle();
    expect(await E.enqueueCorrection(r.event!.id, 3000)).toBe(true);
    await G.deliverGoogle();
    const [first, second] = f.ingests();
    expect(second.events[0].transactionId).toBe(first.events[0].transactionId);
    expect(first.events[0].conversionValue).toBe(25); expect(second.events[0].conversionValue).toBe(30);
    expect(first.validateOnly).toBe(false);
    await dbm.db().update(dbm.schema.conversionDeliveries).set({ sentAt: new Date(Date.now() - 56 * 86_400_000) });
    expect(await E.enqueueCorrection(r.event!.id, 3500)).toBe(false);
  });
  it("«click not processed» → again in 6 hours; network failure → unknown and not retried", async () => {
    const l = await attributedLead({ platform: "google", consent: GRANTED, at: new Date(Date.now() - 3_600_000) });
    await destination({ platform: "google" });
    await booked(l, "booking:np");
    fakeDM(() => ok({ error: { message: "The click was not yet processed (EXPIRED_EVENT_TOO_RECENT)" } }, 400));
    expect((await G.deliverGoogle()).retry).toBe(1);
    const [d] = await dbm.db().select().from(dbm.schema.conversionDeliveries);
    expect(d.status).toBe("queued");
    expect(d.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 5.5 * 3_600_000);
    const r = recorder((url) => { if (url.includes("oauth2")) return ok({ access_token: ACCESS_TOKEN, expires_in: 3600 }); throw new Error("ECONNRESET"); });
    http.setIntegrationFetch(r.fetch);
    expect((await G.deliverGoogle(new Date(Date.now() + 7 * 3_600_000))).unknown).toBe(1);
    await G.deliverGoogle(new Date(Date.now() + 20 * 3_600_000));
    expect(r.calls.filter((c) => c.url === G.INGEST_URL)).toHaveLength(1);
  });
  it("batches never exceed 2 000 events", () => {
    expect(G.GOOGLE_BATCH).toBe(2000);
  });
});
