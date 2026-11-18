/** M6-2: Altegio `record` webhook — key + Bearer, X-Hook-Id dedupe, out-of-order events, a foreign company id, extended `bookings.raw`. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
process.env.WEBHOOK_KEY = "hookkey-0123456789";
process.env.ALTEGIO_WEBHOOK_TOKEN = "altegio-bearer-token";
process.env.ALTEGIO_COMPANY_ID = "1359921";
const enqueue = vi.fn(async () => "job");
vi.mock("@/lib/queue", () => ({ Q: { syncBookings: "sync-bookings" }, enqueue: (...a: unknown[]) => enqueue(...(a as [])), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db"); let route: typeof import("@/app/api/webhooks/altegio/route");
beforeAll(async () => { dbm = await import("@/lib/db"); route = await import("@/app/api/webhooks/altegio/route"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); enqueue.mockClear(); });

const rec = (o: Record<string, unknown> = {}) => ({ id: 777, datetime: "2026-11-20T10:00:00+02:00", create_date: "2026-11-18T09:00:00+02:00", last_change_date: "2026-11-18T09:00:00+02:00", attendance: 0, services: [{ title: "Сауна", cost: 25 }], client: { id: 5, name: "Liene", phone: "+37120001111", success_visits_count: 0 }, from_url: "https://polar-recovery-club.com/lv?utm_source=meta&utm_medium=paid_social&utm_campaign=prc_meta_book_riga_lv_intro_2611&fbclid=XYZ", comment: "", ...o });
const hook = (data: Record<string, unknown>, o: { id?: string; bearer?: string | null; key?: string; company?: string | number; status?: string } = {}) => new Request(`https://panel.example/api/webhooks/altegio?key=${o.key ?? "hookkey-0123456789"}`, {
  method: "POST",
  headers: { "content-type": "application/json", ...(o.id ? { "x-hook-id": o.id } : {}), ...(o.bearer === null ? {} : { authorization: `Bearer ${o.bearer ?? "altegio-bearer-token"}` }) },
  body: JSON.stringify({ company_id: o.company ?? 1359921, resource: "record", resource_id: data.id, status: o.status ?? "update", data }),
});
const bookings = () => dbm.db().select().from(dbm.schema.bookings);

describe("auth", () => {
  it("wrong key or missing / wrong Bearer → 401, nothing stored", async () => {
    expect((await route.POST(hook(rec(), { key: "wrong-key-0000000" }))).status).toBe(401);
    expect((await route.POST(hook(rec(), { bearer: null }))).status).toBe(401);
    expect((await route.POST(hook(rec(), { bearer: "other" }))).status).toBe(401);
    expect(await bookings()).toHaveLength(0);
  });
});

describe("processing", () => {
  it("stores the record with the extended raw (from_url, create / last change) and the contact; the sync is queued as insurance", async () => {
    expect((await route.POST(hook(rec(), { id: "11111111-1111-1111-1111-111111111111" }))).status).toBe(200);
    const [b] = await bookings();
    expect(b.id).toBe("777"); expect(b.contactId).toBeTruthy(); expect(b.isFirstVisit).toBe(true);
    expect(b.raw).toMatchObject({ from_url: expect.stringContaining("utm_campaign"), last_change_date: "2026-11-18T09:00:00+02:00", create_date: "2026-11-18T09:00:00+02:00" });
    expect(enqueue).toHaveBeenCalled();
    // from_url gives a UTM-only touch (no click id: no consent on Altegio's page)
    const [t] = await dbm.db().select().from(dbm.schema.touchpoints);
    expect(t).toMatchObject({ kind: "booking_click", platform: "meta" });
    expect(t.clickIds).toEqual({});
  });
  it("the same X-Hook-Id twice is processed once", async () => {
    const id = "22222222-2222-2222-2222-222222222222";
    await route.POST(hook(rec(), { id }));
    const second = await route.POST(hook(rec({ attendance: 1 }), { id }));
    expect(await second.json()).toMatchObject({ duplicate: true });
    const [b] = await bookings();
    expect(b.status).toBe("booked"); // the duplicate did not apply
  });
  it("events out of order: an older last_change_date never overwrites a newer state", async () => {
    await route.POST(hook(rec({ attendance: 1, last_change_date: "2026-11-20T12:00:00+02:00" }), { id: "33333333-3333-3333-3333-333333333333" }));
    await route.POST(hook(rec({ attendance: 0, last_change_date: "2026-11-18T09:30:00+02:00" }), { id: "44444444-4444-4444-4444-444444444444" }));
    const [b] = await bookings();
    expect(b.status).toBe("attended");
  });
  it("a deletion marks the booking cancelled", async () => {
    await route.POST(hook(rec(), { id: "55555555-5555-5555-5555-555555555555" }));
    await route.POST(hook(rec({ last_change_date: "2026-11-19T09:00:00+02:00" }), { id: "66666666-6666-6666-6666-666666666666", status: "delete" }));
    const [b] = await bookings();
    expect(b.status).toBe("cancelled");
  });
  it("a record of another company id is ignored (stored as an event, no booking)", async () => {
    const r = await route.POST(hook(rec(), { id: "77777777-7777-7777-7777-777777777777", company: 42 }));
    expect(await r.json()).toMatchObject({ ignored: true });
    expect(await bookings()).toHaveLength(0);
  });
});
