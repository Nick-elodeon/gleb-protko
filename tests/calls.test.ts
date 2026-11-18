/** M6-3: calls — «Откуда узнали?» mandatory, caller only hashed, static numbers by source, business scope, no recording. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";
import { seedUsers } from "./helpers/seed";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db"); let calls: typeof import("@/lib/tracking/calls"); let settings: typeof import("@/lib/settings");
let u: Awaited<ReturnType<typeof seedUsers>>;
beforeAll(async () => { dbm = await import("@/lib/db"); calls = await import("@/lib/tracking/calls"); settings = await import("@/lib/settings"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); settings.clearSettingsCache(); u = await seedUsers(); });

describe("calls", () => {
  it("without «Откуда узнали?» (or with a chip of the other business) the call is refused", async () => {
    await expect(calls.recordCall(u.mgrHs, { business: "homestory", startedAt: new Date(), callerPhone: "+37120001234", sourceManual: "" })).rejects.toMatchObject({ status: 422 });
    await expect(calls.recordCall(u.mgrHs, { business: "homestory", startedAt: new Date(), callerPhone: "+37120001234", sourceManual: "club_member" })).rejects.toMatchObject({ status: 422 });
    expect(await dbm.db().select().from(dbm.schema.callEvents)).toHaveLength(0);
  });
  it("another business → 403; SMM → 403", async () => {
    await expect(calls.recordCall(u.mgrPolar, { business: "homestory", startedAt: new Date(), callerPhone: "+37120001234", sourceManual: "google" })).rejects.toMatchObject({ status: 403 });
    await expect(calls.recordCall(u.smm, { business: "polar", startedAt: new Date(), callerPhone: "+37120001234", sourceManual: "google" })).rejects.toMatchObject({ status: 403 });
  });
  it("the call is stored with a hashed caller, a self-reported lead, never recorded", async () => {
    const r = await calls.recordCall(u.mgrHs, { business: "homestory", startedAt: new Date(), callerPhone: "20001234", sourceManual: "designer", durationSec: 120 });
    const [c] = await dbm.db().select().from(dbm.schema.callEvents);
    expect(c.callerHash).toMatch(/^[0-9a-f]{32}$/); expect(JSON.stringify(c)).not.toContain("20001234"); expect(c.recording).toBe("none");
    const [la] = await dbm.db().select().from(dbm.schema.leadAttribution);
    expect(la).toMatchObject({ id: r.leadId, leadKind: "call", method: "self_reported", selfReportedSource: "designer" });
  });
  it("a static number of a paid source gives a touch of that platform", async () => {
    await settings.setSetting("tracking", { ...(await settings.getSetting("tracking")), callNumbers: [{ label: "google_ads", source: "google_ads", business: "homestory" }] });
    await calls.recordCall(u.owner, { business: "homestory", startedAt: new Date(), callerPhone: "+37120001235", sourceManual: "google", numberLabel: "google_ads" });
    const [t] = await dbm.db().select().from(dbm.schema.touchpoints);
    expect(t).toMatchObject({ kind: "call", platform: "google" });
    const [la] = await dbm.db().select().from(dbm.schema.leadAttribution);
    expect(la).toMatchObject({ platform: "google", method: "utm" });
  });
});
