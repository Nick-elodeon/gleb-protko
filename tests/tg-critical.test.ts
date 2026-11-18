/**
 * M4-6 / M4-8 Telegram types: 2 «Тревога», 3 «Автопауза» and 7 «Аварийный стоп» bypass quiet hours; 1 «Внимание» is ONE silent message
 * per business and day (held back at night); type 7 of a manager's stop reaches the owner and the delegate; dangerous buttons open the panel.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { setupProtect, NOW } from "./protect-setup";
import { approver, OWNER_ID, MGR_HS } from "./ads-actions-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { adsSyncMeta: "ads-sync-meta" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));

let dbm: typeof import("@/lib/db"), TG: typeof import("@/lib/notify/telegram"), N: typeof import("@/lib/ads/protect/notify"), T: typeof import("@/lib/marketing/notify/templates"), http: typeof import("@/lib/integrations/http"), F: typeof import("@/lib/auth/flags");
const D = () => dbm.db();
const night = new Date("2026-11-17T23:30:00Z"); // 01:30 Riga
const quiet = { notifyMode: "instant", quietHours: { from: "22:00", to: "08:00" } };

beforeAll(async () => {
  dbm = await import("@/lib/db"); TG = await import("@/lib/notify/telegram"); N = await import("@/lib/ads/protect/notify"); T = await import("@/lib/marketing/notify/templates");
  http = await import("@/lib/integrations/http"); F = await import("@/lib/auth/flags");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); F.clearFeatureFlagCache(); });
afterEach(() => { http.setMetaFetch(null); });

describe("quiet hours", () => {
  it("types 2, 3, 7 are sent at night; type 1 waits", () => {
    expect(TG.deliveryDecision(quiet, T.protectAlarm("polar", { platform: "google", campaign: "c", spendWindow: "10 €", hours: 6, signs: ["x"], loss: null }).kind, night)).toBe("send");
    expect(TG.deliveryDecision(quiet, T.protectAutopause("polar", { platform: "meta", campaign: "c", until: "18:00", reason: "r" }).kind, night)).toBe("send");
    expect(TG.deliveryDecision(quiet, T.emergencyStop("polar", { by: "Глеб", reason: "атака", paused: 3, unknown: 0, pauseAll: true }).kind, night)).toBe("send");
    expect(TG.deliveryDecision(quiet, T.protectAttention("polar", ["a"]).kind, night)).toBe("defer");
  });
  it("a «quiet» alarm (calibration / bypass off) is type 1 and waits", () => {
    expect(T.protectAlarm("polar", { platform: "google", campaign: "c", spendWindow: "1 €", hours: 6, signs: [], loss: null, quiet: true }).kind).toBe("mkt_attention");
  });
  it("money buttons open the panel; safe ones stay", () => {
    const a = T.protectAlarm("polar", { platform: "google", campaign: "c", spendWindow: "1 €", hours: 6, signs: [], loss: null });
    expect(a.actions.map((x) => x.key)).toEqual(["open", T.PR_IGNORE, T.PR_FALSE]);
    const p = T.protectAutopause("polar", { platform: "meta", campaign: "c", until: "18:00", reason: "r" });
    expect(p.actions.map((x) => x.key)).toEqual(["open", T.PR_KEEP, T.PR_TRUE]);
  });
});

describe("type 1 once a day", () => {
  it("several attention lines of one day → one message per user; the next day → a new one", async () => {
    await setupProtect({ attack: false });
    const A = dbm.schema.adsAlerts;
    const mk = (k: string, at: Date) => D().insert(A).values({ business: "polar", platform: "meta", objectExternalId: k, objectName: k, level: "attention", windowFrom: at, windowTo: at, dedupeKey: `${k}:${at.toISOString()}`, evidence: { reasons: [`причина ${k}`] }, createdAt: at });
    await mk("c1", NOW); await mk("c9", NOW);
    await N.sendAttentionDigest("polar", NOW);
    await N.sendAttentionDigest("polar", new Date(NOW.getTime() + 3_600_000));
    const owner = await D().select().from(dbm.schema.notifications).where(and(eq(dbm.schema.notifications.userId, OWNER_ID), eq(dbm.schema.notifications.kind, "mkt_attention")));
    expect(owner).toHaveLength(1);
    expect(owner[0].body).toContain("причина c1");
    expect(owner[0].body).toContain("причина c9");
    const next = new Date(NOW.getTime() + 86_400_000);
    await mk("c1", next);
    await N.sendAttentionDigest("polar", next);
    expect(await D().select().from(dbm.schema.notifications).where(and(eq(dbm.schema.notifications.userId, OWNER_ID), eq(dbm.schema.notifications.kind, "mkt_attention")))).toHaveLength(2);
  });
});

describe("type 7", () => {
  it("a manager's stop reaches the owner and the delegate even outside the business", async () => {
    await setupProtect({ attack: false });
    const { setApprovalPolicy } = await import("@/lib/approvals/policy");
    await setApprovalPolicy({ delegate: { user_id: MGR_HS, until: null, max_cents: null, kinds: [] } });
    const KS = await import("@/lib/ads/killswitch");
    await KS.emergencyStop(approver(), { scopes: ["polar"], reason: "странные клики" }, NOW);
    const n = await D().select().from(dbm.schema.notifications).where(eq(dbm.schema.notifications.kind, "mkt_killswitch"));
    expect(n.some((x) => x.userId === OWNER_ID)).toBe(true);
    expect(n.some((x) => x.userId === MGR_HS)).toBe(true); // the delegate (HomeStory manager) is told about a Polar stop
  });
});
