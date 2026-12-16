/** «Прайс изменился — обновить?» (UX item 20) on a real database: false for a fresh estimate, true once the price list moves, false again after the refresh. */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }), headers: async () => new Headers() }));

const OWNER = "00000000-0000-4000-8000-0000000000a1";
let dbm: typeof import("@/lib/db");
let svc: typeof import("@/lib/estimates/service");
let fill: typeof import("@/lib/estimates/fill");
const WINDOW = { positions: [{ title: "Virtuve", openings: [{ width: 3.38, height: 2.6 }], items: [{ type: "curtain" as const, fabric: "Blek 24", panels: 2 as const, ratio: 2 }, { type: "cornice" as const, profile: "KS balts" }] }], montage: true };

beforeAll(async () => {
  await resetDb();
  dbm = await import("@/lib/db");
  svc = await import("@/lib/estimates/service");
  fill = await import("@/lib/estimates/fill");
  await svc.ensureCatalogSeeded(true);
  await dbm.db().insert(dbm.schema.users).values({ id: OWNER, email: "owner@hs.lv", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" } as never);
});

describe("pricesChanged", () => {
  it("a fresh estimate: no note; the price list moves: the note; after «Обновить цены»: no note again; the saved estimate itself is never touched by the check", async () => {
    const { rules, catalog } = await svc.calcContext();
    const { newDoc } = await import("@/lib/estimates/blank");
    const blank = newDoc({}, rules); blank.positions = [];
    const { doc } = fill.fillDoc(structuredClone(WINDOW), rules, catalog, blank);
    const e = await svc.createEstimate({ doc, source: "text" }, { id: OWNER });
    expect(await svc.pricesChanged(e)).toBe(false);

    const rows = await svc.listCatalogAll(true);
    const fabric = rows.find((r) => r.kind === "fabric" && /blek 24/i.test(r.name))!;
    expect(fabric.price).toBeTruthy();
    await svc.updateCatalogItem(fabric.id, { price: Math.round((fabric.price ?? 1000) * 1.5) }, true);
    expect(await svc.pricesChanged(e)).toBe(true);
    const stored = await svc.getEstimate(e.id);
    expect(stored.rev).toBe(e.rev);
    expect(stored.totalCents).toBe(e.totalCents);

    const r = await svc.refreshPrices(e.id, e.rev);
    expect(r.estimate.totalCents).toBeGreaterThan(e.totalCents);
    expect(await svc.pricesChanged(r.estimate)).toBe(false);
  });
});
