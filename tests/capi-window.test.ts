/** M6-4: one event older than 7 days does not fail the batch — it is marked `expired` before sending and never joins the request. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { flags, attributedLead, destination, recorder, ok, GRANTED } from "./m6-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db"); let E: typeof import("@/lib/conversions/enqueue"); let M: typeof import("@/lib/conversions/meta"); let http: typeof import("@/lib/integrations/http");
beforeAll(async () => { dbm = await import("@/lib/db"); E = await import("@/lib/conversions/enqueue"); M = await import("@/lib/conversions/meta"); http = await import("@/lib/integrations/http"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); await flags({ "conversions.meta": true }); });
afterEach(() => http.setMetaFetch(null));

describe("7-day window", () => {
  it("an old event at enqueue → expired at once", async () => {
    const old = await attributedLead({ consent: GRANTED, at: new Date(Date.now() - 8 * 86_400_000) });
    await destination({ platform: "meta" });
    const r = await E.enqueueConversion({ business: "polar", kind: "lead", sourceRef: `lead:${old.lead.id}`, contactId: old.contact.id, occurredAt: old.lead.leadAt, lead: old.lead });
    expect(r.deliveries[0]).toMatchObject({ status: "expired" });
  });
  it("an event that became older than 7 days while queued is filtered out; the fresh one is sent alone", async () => {
    await destination({ platform: "meta" });
    const a = await attributedLead({ consent: GRANTED, at: new Date(Date.now() - 6.9 * 86_400_000) });
    const b = await attributedLead({ consent: GRANTED, at: new Date(Date.now() - 3_600_000 * 3) });
    for (const l of [a, b]) await E.enqueueConversion({ business: "polar", kind: "lead", sourceRef: `lead:${l.lead.id}`, contactId: l.contact.id, occurredAt: l.lead.leadAt, lead: l.lead });
    const f = recorder(() => ok({ events_received: 1 }));
    http.setMetaFetch(f.fetch);
    const rep = await M.deliverMeta(new Date(Date.now() + 3 * 3_600_000)); // the first is now older than 7 days
    expect(rep).toMatchObject({ sent: 1, expired: 1 });
    const data = JSON.parse(new URLSearchParams(f.calls[0].body).get("data")!);
    expect(data).toHaveLength(1);
    expect(data[0].event_id).toBe(b.lead.leadEventId);
    const ds = await dbm.db().select().from(dbm.schema.conversionDeliveries);
    const ev = await dbm.db().select().from(dbm.schema.conversionEvents).where(eq(dbm.schema.conversionEvents.eventId, a.lead.leadEventId));
    expect(ds.find((d) => d.conversionEventId === ev[0].id)!.status).toBe("expired");
  });
  it("batches never exceed 1 000 events", () => {
    expect(M.META_BATCH).toBe(1000);
  });
});
