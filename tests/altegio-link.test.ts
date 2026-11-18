/** M6-2: a Polar booking is tied to the lead THROUGH THE CONTACT (same phone) within the lookback; a new client without a lead is «источник неизвестен». */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { flags, mkSite, req, leadBody, GRANTED } from "./m6-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db"); let alt: typeof import("@/lib/tracking/altegio"); let lead: typeof import("@/app/api/t/lead/route"); let funnel: typeof import("@/lib/tracking/funnel");
beforeAll(async () => { dbm = await import("@/lib/db"); alt = await import("@/lib/tracking/altegio"); lead = await import("@/app/api/t/lead/route"); funnel = await import("@/lib/tracking/funnel"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); await flags({ "tracking.sites": true }); });

const record = (id: number, phone: string, o: Record<string, unknown> = {}) => ({
  id, datetime: new Date(Date.now() + 86_400_000).toISOString(), create_date: new Date().toISOString(), last_change_date: new Date().toISOString(),
  attendance: 0, services: [{ title: "Сауна", cost: 25 }], client: { id, name: "C", phone, success_visits_count: 0 }, ...o,
});

describe("link by contact", () => {
  it("form lead (Meta, click id) → Altegio booking with the same phone: the booking inherits the lead; the funnel shows the step with a price", async () => {
    const site = await mkSite();
    await lead.POST(req("/api/t/lead", leadBody(site, { phone: "+37120000999", consent: GRANTED, q: { utm_source: "meta", utm_medium: "paid_social", fbclid: "F1", gp_c: "1200001" } })));
    await alt.handleAltegioHook({ company_id: undefined, resource: "record", data: record(901, "+37120000999") as never });
    const [la] = await dbm.db().select().from(dbm.schema.leadAttribution);
    expect(la.bookingId).toBe("901");
    expect(await dbm.db().select().from(dbm.schema.leadAttribution)).toHaveLength(1); // no second lead for the booking
    const today = new Date().toISOString().slice(0, 10);
    const f = await funnel.loadFunnel("polar", new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10), today);
    expect(f.steps[0]).toMatchObject({ count: 1, attributed: 1 });
    expect(f.steps[1]).toMatchObject({ key: "step2", count: 1, attributed: 1 });
  });
  it("a new client's booking without any lead → its own lead «unknown»; a regular client's booking makes no lead", async () => {
    await alt.handleAltegioHook({ resource: "record", data: record(902, "+37120000555") as never });
    const [la] = await dbm.db().select().from(dbm.schema.leadAttribution);
    expect(la).toMatchObject({ leadKind: "altegio", method: "unknown", bookingId: "902" });
    await alt.handleAltegioHook({ resource: "record", data: record(903, "+37120000556", { client: { id: 903, name: "Old", phone: "+37120000556", success_visits_count: 12 } }) as never });
    expect(await dbm.db().select().from(dbm.schema.leadAttribution)).toHaveLength(1);
  });
  it("«Откуда узнали?» of the booking fills the self-reported source of that lead", async () => {
    await alt.handleAltegioHook({ resource: "record", data: record(904, "+37120000557") as never });
    const [c] = await dbm.db().select().from(dbm.schema.bookings).where(eq(dbm.schema.bookings.id, "904"));
    await dbm.db().delete(dbm.schema.leadAttribution);
    await dbm.db().insert(dbm.schema.leadHowFound).values({ business: "polar", entityType: "booking", entityId: c.id, source: "friends" });
    await alt.linkAltegioBookings({ ids: ["904"] });
    const [la] = await dbm.db().select().from(dbm.schema.leadAttribution);
    expect(la).toMatchObject({ method: "self_reported", selfReportedSource: "friends", platform: "organic" });
  });
});
