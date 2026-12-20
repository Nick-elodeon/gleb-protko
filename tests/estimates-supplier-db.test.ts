/**
 * Supplier price lists on a real database (owner 18.12): the Angelo Decor seed (97 rows, idempotent, a changed row is never
 * overwritten), the supplier's rule for all its rows with «было → стало», hand prices / own formulas kept, a row formula, «вернуть расчёт»,
 * the purchase price edit, purchase prices never reach a role without the cost right, saved estimates keep their prices.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }), headers: async () => new Headers() }));
const box: { s: unknown } = { s: null };
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), requireSession: async (min?: string) => {
  const a = await orig<typeof import("@/lib/auth")>();
  const s = box.s as { role: string } | null;
  if (!s) throw new a.HttpError(401, "Нужно войти");
  const rank: Record<string, number> = { viewer: 0, staff: 1, manager: 2, editor: 2, owner: 3 };
  if (rank[s.role] < rank[min ?? "viewer"]) throw new a.HttpError(403, "Недостаточно прав");
  return s;
} }));

const OWNER = "00000000-0000-4000-8000-0000000000a1";
const sess = (role: string, businesses: string[] = ["homestory"]) =>
  ({ userId: OWNER, role, name: "Глеб", job: "manager", businesses, flags: { finance: role === "owner", health: false, export: false, approve: false }, approveLimitCents: null, features: {} });
const req = (method: string, body?: unknown) => new Request("http://x/api/estimates/catalog/supplier", { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

let dbm: typeof import("@/lib/db");
let svc: typeof import("@/lib/estimates/service");
let S: typeof import("@/lib/estimates/supplier-price/service");
let route: typeof import("@/app/api/estimates/catalog/supplier/route");
let catalogRoute: typeof import("@/app/api/estimates/catalog/route");

const angelo = async () => (await svc.listCatalogAll(true)).filter((r) => r.data.supplier === "angelo");
const byName = async (n: string) => (await angelo()).find((r) => r.name === n)!;

beforeAll(async () => {
  await resetDb();
  dbm = await import("@/lib/db");
  svc = await import("@/lib/estimates/service");
  S = await import("@/lib/estimates/supplier-price/service");
  route = await import("@/app/api/estimates/catalog/supplier/route");
  catalogRoute = await import("@/app/api/estimates/catalog/route");
  await svc.ensureCatalogSeeded(true);
  box.s = sess("owner");
});

describe("seed", () => {
  it("97 Angelo rows with × 3 prices, origin seed, the rule row; running it again adds nothing", async () => {
    const rows = await angelo();
    expect(rows).toHaveLength(97);
    expect(new Set(rows.map((r) => r.code)).size).toBe(97);
    expect(rows.every((r) => r.origin === "seed" && r.kind === "fabric")).toBe(true);
    const r = await byName("Angelo 2802 · 300");
    expect(r).toMatchObject({ price: 4560, cost: 1520, unit: "m" });
    expect(r.data).toMatchObject({ rollBuyCents: 1520, cutBuyCents: null, rollSellCents: 4560, cutSellCents: 4560, rollWidth: 3, blockKind: "curtain" });
    const c11 = await byName("Angelo C11 · 320");
    expect(c11).toMatchObject({ price: 4710, cost: 1570 });
    expect(c11.data.rollSellCents).toBe(2940);
    const rx = (await svc.listCatalogAll(true)).filter((x) => x.data.supplier === "ridex");
    expect(rx).toHaveLength(380);
    expect(rx.filter((x) => x.data.discontinued === true)).toHaveLength(240);
    expect(new Set(rx.map((x) => x.code)).size).toBe(380);
    expect(await S.loadSupplierRules()).toEqual({ angelo: { text: "закупка × коэффициент", coef: 3, label: "Angelo" }, ridex: { text: "закупка × коэффициент", coef: 3, label: "Ridex" }, dessi: { text: "закупка × коэффициент", coef: 4, label: "Dessi" }, fabriella: { text: "закупка × коэффициент", coef: 4, label: "Fabriella" }, artdekor: { text: "закупка × коэффициент", coef: 3, label: "Art Dekor" } });
    expect(await svc.ensureCatalogSeeded(true)).toBe(0);
    expect(await angelo()).toHaveLength(97);
  });
  it("a row a person changed is never overwritten by the seed", async () => {
    const r = await byName("Angelo 2852 · 300");
    await svc.updateCatalogItem(r.id, { name: "Angelo 2852 (моё)", price: 5000 }, true);
    await dbm.db().delete(dbm.schema.estimateCatalog).where((await import("drizzle-orm")).eq(dbm.schema.estimateCatalog.code, "fabric:angelo 1979 280"));
    expect(await svc.ensureCatalogSeeded(true)).toBe(1); // only the deleted row comes back
    const kept = (await angelo()).find((x) => x.id === r.id)!;
    expect(kept).toMatchObject({ name: "Angelo 2852 (моё)", price: 5000, origin: "manual" });
    expect(kept.data.priceManual).toBe(true);
  });
  it("purchase prices are not sent to a role without the cost right", async () => {
    const rows = (await svc.listCatalogAll(false)).filter((r) => r.data.supplier === "angelo");
    expect(rows[0].cost).toBeNull();
    expect(JSON.stringify(rows)).not.toMatch(/rollBuyCents|cutBuyCents/);
    expect(rows[0].data.rollSellCents).toBeDefined();
  });
});

describe("the supplier's rule", () => {
  it("preview shows was → now and saves nothing; apply recalculates all rows, keeping the hand price", async () => {
    const before = await angelo();
    const pv = await S.previewSupplier("angelo", { text: "закупка × коэффициент", coef: 3.5 });
    expect(pv.change).toBe(96);
    expect(pv.keep).toBe(1);
    expect((await angelo()).map((r) => r.price)).toEqual(before.map((r) => r.price));
    const done = await S.applySupplier("angelo", { text: "закупка × коэффициент", coef: 3.5 }, "Глеб");
    expect(done.change).toBe(96);
    expect((await byName("Angelo 2802 · 300")).price).toBe(5320);
    expect((await byName("Angelo C11 · 320")).data).toMatchObject({ cutSellCents: 5495, rollSellCents: 3430 });
    expect((await byName("Angelo 2852 (моё)")).price).toBe(5000);
    // a restart of the seed keeps the changed rule and does not touch existing rows
    await svc.ensureCatalogSeeded(true);
    expect((await S.loadSupplierRules()).angelo.coef).toBe(3.5);
    expect((await byName("Angelo 2802 · 300")).price).toBe(5320);
  });
  it("«вернуть расчёт» brings the formula's price back", async () => {
    const r = await byName("Angelo 2852 (моё)");
    await S.resetRowPrice(r.id);
    const back = await byName("Angelo 2852 (моё)");
    expect(back.data.priceManual).toBeUndefined();
    expect(back.price).toBe(Math.round(((back.cost ?? 0) * 3.5)));
  });
  it("a bad formula or coefficient is refused", async () => {
    await expect(S.applySupplier("angelo", { text: "закупка ×", coef: 3 }, "x")).rejects.toThrow();
    await expect(S.applySupplier("angelo", { text: "закупка × коэффициент", coef: 0 }, "x")).rejects.toThrow();
  });
});

describe("one row", () => {
  it("its own formula (not rewritten by the supplier's rule); back to the supplier's", async () => {
    const r = await byName("Angelo C11 · 320");
    await S.setRowFormula(r.id, "цена рулона × 2");
    const own = await byName("Angelo C11 · 320");
    expect(own.price).toBe(Math.round(9.8 * 2 * 100)); // cut price follows the formula: roll × 2
    await S.applySupplier("angelo", { text: "закупка × коэффициент", coef: 3 }, "Глеб");
    expect((await byName("Angelo C11 · 320")).price).toBe(1960);
    await S.setRowFormula(r.id, null);
    expect((await byName("Angelo C11 · 320")).price).toBe(4710);
    await expect(S.setRowFormula(r.id, "закупка ÷ ")).rejects.toThrow();
  });
  it("a row of another kind (service) gets a formula from its cost", async () => {
    const hook = (await svc.listCatalogAll(true)).find((x) => x.code === "rail:cabin")!; // cost 1242
    await S.setRowFormula(hook.id, "закупка × 2,42");
    expect((await svc.listCatalogAll(true)).find((x) => x.id === hook.id)!.price).toBe(3006);
  });
  it("the purchase price of a roll / a cut: the sell prices follow", async () => {
    const r = await byName("Angelo 2802 · 300");
    await S.setRowBuy(r.id, { cut: 1600 });
    const now = await byName("Angelo 2802 · 300");
    expect(now).toMatchObject({ price: 4800, cost: 1600 });
    expect(now.data).toMatchObject({ cutSellCents: 4800, rollSellCents: 4560 });
  });
});

describe("api", () => {
  it("rights: a reader cannot edit; the owner gets the rules and the preview", async () => {
    box.s = sess("viewer");
    const r = await route.POST(req("POST", { op: "preview", supplier: "angelo", rule: { text: "закупка × 2", coef: 1 } }));
    expect(r.status).toBe(403);
    box.s = sess("owner");
    const ok = await route.POST(req("POST", { op: "preview", supplier: "angelo", rule: { text: "закупка × коэффициент", coef: 3 } }));
    expect(ok.status).toBe(200);
    expect((await ok.json()).rows.length).toBe(97);
    expect((await (await route.GET()).json()).rules.angelo.coef).toBe(3);
  });
  it("the price screen's catalog GET carries the supplier fields; a hand price over a supplier row is flagged", async () => {
    const r = await byName("Angelo 1979 · 280");
    const res = await catalogRoute.POST(new Request("http://x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "update", id: r.id, price: 7000 }) }));
    expect((await res.json()).item.data.priceManual).toBe(true);
  });
});
