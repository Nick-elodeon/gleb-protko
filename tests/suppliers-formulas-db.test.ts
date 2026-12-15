/**
 * Per-supplier formulas in the stored rules (owner 15.12): «Сохранить для новых смет» on a supplier card = saveDefault of
 * `rules:zaluzi.*` / `rules:dextera.*`; bounds like Anwis; the old shared `suppliers.*` row initialises both and nothing is lost.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/notify/telegram", () => ({ deliverTelegram: async () => undefined }));
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: vi.fn(), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let svc: typeof import("@/lib/estimates/service");
let dbm: typeof import("@/lib/db");
beforeAll(async () => { svc = await import("@/lib/estimates/service"); dbm = await import("@/lib/db"); });
beforeEach(async () => { await resetDb(); });

describe("saveDefault of a supplier's formula", () => {
  it("each supplier saves its own PVN / markup / transport (transport in cents), the other is untouched", async () => {
    await svc.saveDefault("rules:zaluzi.markup", 2.4, "t");
    await svc.saveDefault("rules:zaluzi.vat", 1.2, "t");
    await svc.saveDefault("rules:zaluzi.transport", 25, "t");
    await svc.saveDefault("rules:dextera.markup", 2.1, "t");
    const r = await svc.loadRules();
    expect(r.zaluzi!).toEqual({ vat: 1.2, markup: 2.4, transport: 2500 });
    expect(r.dextera!).toEqual({ vat: 1.21, markup: 2.1, transport: 0 });
  });
  it("same bounds as Anwis: markup above 20, PVN below 1, a negative transport are refused (the 10 000 € cap is the card check, as for Anwis)", async () => {
    await expect(svc.saveDefault("rules:dextera.markup", 25, "t")).rejects.toThrow();
    await expect(svc.saveDefault("rules:dextera.vat", 0.5, "t")).rejects.toThrow();
    await expect(svc.saveDefault("rules:zaluzi.transport", -1, "t")).rejects.toThrow();
    expect((await svc.loadRules()).zaluzi).toEqual({ vat: 1.21, markup: 2, transport: 0 });
  });
  it("the previously saved shared suppliers.* values initialise both suppliers and survive the first per-supplier save", async () => {
    await dbm.db().insert(dbm.schema.estimateRules).values({ key: svc.RULES_KEY, rules: { suppliers: { vat: 1.21, markup: 2.2, transport: 0 } }, note: "legacy" });
    const before = await svc.loadRules();
    expect(before.zaluzi!.markup).toBe(2.2);
    expect(before.dextera!.markup).toBe(2.2);
    await svc.saveDefault("rules:zaluzi.transport", 30, "t");
    const after = await svc.loadRules();
    expect(after.zaluzi!).toEqual({ vat: 1.21, markup: 2.2, transport: 3000 });
    expect(after.dextera!).toEqual({ vat: 1.21, markup: 2.2, transport: 0 });
  });
  it("an existing estimate keeps its frozen rules (rules_snap without per-supplier rules → the shared ones)", async () => {
    const snap = { suppliers: { vat: 1.21, markup: 2, transport: 0 } };
    const rules = await svc.rulesFor({ rulesSnap: snap } as never);
    await svc.saveDefault("rules:zaluzi.markup", 3, "t");
    expect(rules.zaluzi!.markup).toBe(2);
    expect((await svc.rulesFor({ rulesSnap: snap } as never)).zaluzi!.markup).toBe(2);
    expect((await svc.loadRules()).zaluzi!.markup).toBe(3);
  });
});
