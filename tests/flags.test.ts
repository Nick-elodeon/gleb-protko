/** П9 (§7.4, запрос П7): флаги ИИ-контура и потолки перед включением действий в рекламе. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";
import { setupActions } from "./ads-actions-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { adsSyncMeta: "ads-sync-meta" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));

let dbm: typeof import("@/lib/db"), F: typeof import("@/lib/auth/flags");
beforeAll(async () => { dbm = await import("@/lib/db"); F = await import("@/lib/auth/flags"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); F.clearFeatureFlagCache(); });

describe("флаги ИИ-контура", () => {
  it("ai.loop включён по умолчанию (тень и запись предложений), ai.autonomy выключен", async () => {
    expect(F.FEATURE_DEFAULTS["ai.loop"]).toBe(true);
    expect(F.FEATURE_DEFAULTS["ai.autonomy"]).toBe(false);
    const f = await F.loadFeatureFlags();
    expect(f["ai.loop"]).toBe(true);
    expect(f["ai.autonomy"]).toBe(false);
  });
  it("переключаются и запоминаются; остальные флаги не трогаются", async () => {
    await F.setFeatureFlag("ai.autonomy", true);
    await F.setFeatureFlag("ai.loop", false);
    F.clearFeatureFlagCache();
    const f = await F.loadFeatureFlags();
    expect(f["ai.autonomy"]).toBe(true);
    expect(f["ai.loop"]).toBe(false);
    expect(f["ui.owner_v2"]).toBe(F.FEATURE_DEFAULTS["ui.owner_v2"]);
    await F.setFeatureFlag("ai.autonomy", false);
    F.clearFeatureFlagCache();
    expect((await F.loadFeatureFlags())["ai.autonomy"]).toBe(false);
  });
  it("ни один новый ИИ-флаг не включает действия в рекламе", () => {
    expect(F.FEATURE_DEFAULTS["ads.actions"]).toBe(false);
    expect(F.FEATURE_DEFAULTS["ads.actions.google"]).toBe(false);
  });
});

describe("потолки перед ads.actions (запрос П7, S5)", () => {
  it("без потолков включить нельзя: понятная ошибка, флаг остаётся выключенным (и Google тоже)", async () => {
    await setupActions({ flags: false, ceilingCents: null, mode: "off" });
    for (const key of ["ads.actions", "ads.actions.google"]) {
      const err = await F.setFeatureFlag(key, true).catch((e) => e as Error & { httpStatus?: number });
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toMatch(/Чтобы разрешить панели менять рекламу/);
      expect((err as Error).message).toMatch(/Без этого включить нельзя/);
      expect((err as { httpStatus?: number }).httpStatus).toBe(409);
    }
    F.clearFeatureFlagCache();
    const f = await F.loadFeatureFlags();
    expect(f["ads.actions"]).toBe(false);
    expect(f["ads.actions.google"]).toBe(false);
  });
  it("с потолками включается и выключается; выключить можно всегда", async () => {
    await setupActions({ flags: false, mode: "off" });
    await F.setFeatureFlag("ads.actions", true);
    await F.setFeatureFlag("ads.actions.google", true);
    F.clearFeatureFlagCache();
    expect(await F.loadFeatureFlags()).toMatchObject({ "ads.actions": true, "ads.actions.google": true });
    await F.setFeatureFlag("ads.actions", false);
    F.clearFeatureFlagCache();
    expect((await F.loadFeatureFlags())["ads.actions"]).toBe(false);
  });
  it("выключить можно и без потолков", async () => {
    await setupActions({ flags: false, ceilingCents: null, mode: "off" });
    await expect(F.setFeatureFlag("ads.actions", false)).resolves.toBeUndefined();
  });
  it("прочие флаги потолков не требуют", async () => {
    await setupActions({ flags: false, ceilingCents: null, mode: "off" });
    await expect(F.setFeatureFlag("ads.protection", true)).resolves.toBeUndefined();
  });
});
