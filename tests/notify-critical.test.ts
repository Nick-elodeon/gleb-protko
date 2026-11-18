/**
 * M4-6: the alarm bypasses quiet hours only when `notify.critical_bypass` says so (default on for alarm and autopause), never during
 * calibration; Telegram buttons of the protection do only safe things and answer «Уже сделано» on a closed alert; an unassigned
 * campaign's alert goes to the owner only.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { setupProtect, NOW } from "./protect-setup";
import { owner, OWNER_ID, MGR_APPROVER } from "./ads-actions-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { adsSyncMeta: "ads-sync-meta" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));

let dbm: typeof import("@/lib/db"), SW: typeof import("@/lib/ads/protect/sweep"), ST: typeof import("@/lib/ads/protect/settings"), SEND: typeof import("@/lib/marketing/notify/send"), http: typeof import("@/lib/integrations/http"), F: typeof import("@/lib/auth/flags");
const D = () => dbm.db();
const kinds = async () => (await D().select().from(dbm.schema.notifications)).map((n) => n.kind);

beforeAll(async () => {
  dbm = await import("@/lib/db"); SW = await import("@/lib/ads/protect/sweep"); ST = await import("@/lib/ads/protect/settings"); SEND = await import("@/lib/marketing/notify/send");
  http = await import("@/lib/integrations/http"); F = await import("@/lib/auth/flags");
  await import("@/lib/ads/protect/notify");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); F.clearFeatureFlagCache(); });
afterEach(() => { http.setMetaFetch(null); });

describe("critical bypass", () => {
  it("default: the alarm is `mkt_alarm` (critical)", async () => {
    await setupProtect({ attack: true });
    await SW.runProtectSweep(NOW, ["polar"]);
    expect(await kinds()).toContain("mkt_alarm");
  });
  it("the owner switches the bypass off (step-up): the alarm becomes a silent line", async () => {
    await setupProtect({ attack: true });
    await expect(ST.setBypass(owner(), { mkt_alarm: false, mkt_autopause: true })).rejects.toThrow(/владелец/);
    await ST.setBypass({ ...owner(), stepUpUntil: Date.now() + 60_000 }, { mkt_alarm: false, mkt_autopause: true });
    await SW.runProtectSweep(NOW, ["polar"]);
    const k = await kinds();
    expect(k).not.toContain("mkt_alarm");
    expect(k).toContain("mkt_attention");
  });
  it("calibration: no bypass whatever the setting", async () => {
    await setupProtect({ attack: true, calibrating: true });
    await SW.runProtectSweep(NOW, ["polar"]);
    expect(await kinds()).not.toContain("mkt_alarm");
  });
});

describe("Telegram buttons", () => {
  it("«Игнор 24 ч» from Telegram ignores the alert; pressing again → «Уже сделано»", async () => {
    await setupProtect({ attack: true });
    await SW.runProtectSweep(NOW, ["polar"]);
    const [n] = await D().select().from(dbm.schema.notifications).where(eq(dbm.schema.notifications.userId, MGR_APPROVER));
    expect(n.kind).toBe("mkt_alarm");
    const [u] = await D().select().from(dbm.schema.users).where(eq(dbm.schema.users.id, MGR_APPROVER));
    const r = await SEND.runMktAction(u, n.id, "mk_pr_ignore");
    expect(r.text).toMatch(/Игнорируем/);
    const [a] = (await D().select().from(dbm.schema.adsAlerts)).filter((x) => x.kind !== "pacing");
    expect(a.status).toBe("ignored");
    const again = await SEND.runMktAction(u, n.id, "mk_pr_ignore");
    expect(again.text).toMatch(/Уже сделано/);
  });
  it("«Пауза» from Telegram is refused: it opens the panel", async () => {
    await setupProtect({ attack: true });
    await SW.runProtectSweep(NOW, ["polar"]);
    const [n] = await D().select().from(dbm.schema.notifications).where(eq(dbm.schema.notifications.userId, OWNER_ID));
    const [u] = await D().select().from(dbm.schema.users).where(eq(dbm.schema.users.id, OWNER_ID));
    expect((await SEND.runMktAction(u, n.id, "pause")).text).toMatch(/в панели/);
  });
  it("an unassigned campaign's alarm goes to the owner only", async () => {
    await setupProtect({ attack: false });
    const N = await import("@/lib/ads/protect/notify");
    const [a] = await D().insert(dbm.schema.adsAlerts).values({ business: null, platform: "meta", objectExternalId: "x9", objectName: "Без бизнеса", level: "alarm", windowFrom: NOW, windowTo: NOW, dedupeKey: "u1", evidence: { spend6hCents: 900 } }).returning();
    await N.notifyAlert(a, NOW);
    const rows = await D().select().from(dbm.schema.notifications).where(eq(dbm.schema.notifications.kind, "mkt_alarm"));
    expect(rows.length).toBe(1);
    expect(rows[0].userId).toBe(OWNER_ID);
    expect(rows[0].title).toMatch(/Не распределено/);
  });
});
