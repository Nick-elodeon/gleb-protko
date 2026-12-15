/**
 * Supplier blinds with the database: logins stored encrypted and never returned (settings view, API answer), live price → cache
 * (12 h) → saved price → snapshot fallback with its source, an invalid size, the nightly watch (change recorded, ONE summary to the
 * owner per night) and the login-failure status with one notification. fetch is mocked: no supplier is ever called.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
const delivered: string[] = [];
vi.mock("@/lib/notify/telegram", () => ({ deliverTelegram: async (id: string) => { delivered.push(id); } }));
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: vi.fn(), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let acc: typeof import("@/lib/suppliers/accounts");
let price: typeof import("@/lib/suppliers/price");
let watch: typeof import("@/lib/suppliers/watch");
let imp: typeof import("@/lib/suppliers/import");
let http: typeof import("@/lib/suppliers/http");
const D = () => dbm.db();
const S = () => dbm.schema;
const PASSWORD = "Very-Secret-Pa55!";

const jwt = () => `h.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 86400 })).toString("base64url")}.s`;
const ok = (data: unknown) => new Response(JSON.stringify({ responseCode: 3000, responseData: data }), { status: 200 });

/** A fake dborders: `state.price` EUR (0 = size refused), `state.down` = no answer, `state.refuse` = login refused. */
const state = { price: 61.78, down: false, refuse: false, logins: 0, calcs: 0 };
function fakeDborders() {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toMatch(/^https:\/\/dborders\.com\/api\/(user|finishedGood)\//);
    if (state.down) throw new TypeError("fetch failed");
    if (url.endsWith("/api/user/login")) { state.logins++; return state.refuse ? new Response(JSON.stringify({ responseCode: 4010, message: "wrong" }), { status: 200 }) : ok({ token: jwt() }); }
    if (url.endsWith("/api/user/data")) return ok({ activeCompanyId: 12 });
    if (url.endsWith("/calculate")) { state.calcs++; const b = JSON.parse(String(init.body)); expect(b.companyId).toBe(12); return ok({ clientPrice: state.price, clientCurrency: "EUR" }); }
    if (url.endsWith("/configuration/rwg")) return ok({ configurationPositionFilterListItems: [] });
    return new Response("{}", { status: 404 });
  }));
}

const SNAP = {
  at: "2026-12-10T12:00:00Z",
  zaluzi: [{
    t: { rwg: { id: 1, text: "Рольшторы" }, swg: { id: 2, text: "Mini" }, type: { id: 3, text: "Стандарт" }, sub: { id: 4, text: "Цепочка" } }, cfgId: 77,
    fields: [
      { fieldId: 1, fieldName: "Ширина", type: "Text", visible: true }, { fieldId: 2, fieldName: "Высота", type: "Text", visible: true },
      { fieldId: 6, fieldName: "Цвет", type: "Color", visible: true, isRequired: true },
      { fieldId: 8, fieldName: "Управление", type: "Select", visible: true, isRequired: true, options: [{ id: 80, text: "Слева", isDefault: true }, { id: 81, text: "Справа" }] },
    ],
    colors: [{ id: 500, t: "50-0001", g: "1" }, { id: 501, t: "50-0002", g: "2" }],
    groups: { "1": { rep: 500, ws: [40, 50, 100, 110], hs: [100, 160], grid: [[10, 11, 50, 52], [13, 14, 61.78, 63]] }, "2": { rep: 501, ws: [40, 50, 100, 110], hs: [100, 160], grid: [[20, 21, 70, 72], [23, 24, 80, 82]] } },
    options: [{ f: 8, o: 81, d1: 2, d2: 2 }], ref: [100, 160],
  }],
};

beforeAll(async () => {
  dbm = await import("@/lib/db");
  acc = await import("@/lib/suppliers/accounts");
  price = await import("@/lib/suppliers/price");
  watch = await import("@/lib/suppliers/watch");
  imp = await import("@/lib/suppliers/import");
  http = await import("@/lib/suppliers/http");
  http.LIMITS.gapMs = 0; http.LIMITS.retries = 0;
});
beforeEach(async () => {
  await resetDb();
  vi.unstubAllGlobals();
  Object.assign(state, { price: 61.78, down: false, refuse: false, logins: 0, calcs: 0 });
  delivered.length = 0;
  acc.resetClients();
});

async function connect() {
  fakeDborders();
  await acc.saveAccount("zaluzi", { company: "HomeStory", login: "gleb", password: PASSWORD }, null);
  return acc.checkLogin("zaluzi");
}

describe("supplier logins", () => {
  it("password and session are stored encrypted and never returned", async () => {
    const v = await connect();
    expect(v.status).toBe("ok");
    expect(v.hasPassword).toBe(true);
    expect(v.fields).toEqual({ login: "gleb" });
    const [row] = await D().select().from(S().supplierAccounts).where(eq(S().supplierAccounts.supplier, "zaluzi"));
    expect(row.secretCipher).toBeTruthy();
    expect(row.secretCipher).not.toContain(PASSWORD);
    expect(row.tokenCipher).toBeTruthy();
    const views = JSON.stringify(await acc.accountViews());
    expect(views).not.toContain(PASSWORD);
    expect(views).not.toContain(row.secretCipher!);
    expect(views).not.toContain(row.tokenCipher!);
    expect(views).not.toMatch(/secret|token|cipher/i);
    // an empty password keeps the stored one
    await acc.saveAccount("zaluzi", { company: "HomeStory", login: "gleb", password: "" }, null);
    const [again] = await D().select().from(S().supplierAccounts);
    expect(again.secretCipher).toBe(row.secretCipher);
  });
  it("a refused login → «ошибка входа»; the night tells the owner once", async () => {
    await connect();
    const [u] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner" }).returning();
    state.refuse = true;
    acc.resetClients();
    await D().update(S().supplierAccounts).set({ tokenCipher: null, tokenExp: null });
    const v = await acc.checkLogin("zaluzi");
    expect(v.status).toBe("error");
    await watch.runNightly(new Date("2026-12-15T01:20:00Z"), { anwis: false });
    await watch.runNightly(new Date("2026-12-16T01:20:00Z"), { anwis: false });
    const notes = await D().select().from(S().notifications).where(eq(S().notifications.userId, u.id));
    expect(notes.filter((n) => n.kind === "ops_alert")).toHaveLength(1);
    expect(notes[0].title).toContain("ZALUZI.LV");
  });
});

describe("live price, cache and snapshot", () => {
  it("live → 12 h cache → saved price when the supplier does not answer → snapshot without any cache", async () => {
    await connect();
    await imp.importSnapshot(SNAP as never);
    const t0 = new Date("2026-12-14T08:00:00Z");
    const a = await price.price("zaluzi", "1-2-3-4", { "6": "500" }, 1, 1.6, { now: t0 });
    expect(a).toMatchObject({ purchase: 6178, allowed: true, source: "live" });
    expect(a.choices).toEqual({ "6": "500", "8": "80" });
    const calcs = state.calcs;
    // the same request within 12 h: no new call
    const b = await price.price("zaluzi", "1-2-3-4", { "6": "500", "8": "80" }, 1, 1.6, { now: new Date(t0.getTime() + 3600_000) });
    expect(b.source).toBe("live"); expect(state.calcs).toBe(calcs);
    // 13 h later the supplier is down: the saved price with its time and a note
    state.down = true;
    const c = await price.price("zaluzi", "1-2-3-4", { "6": "500" }, 1, 1.6, { now: new Date(t0.getTime() + 13 * 3600_000) });
    expect(c).toMatchObject({ purchase: 6178, source: "cache", at: t0.toISOString(), note: "noanswer" });
    // never asked size: the snapshot grid, rounded UP (0.95 × 1.2 → 100 × 160), + the option surcharge
    const d = await price.price("zaluzi", "1-2-3-4", { "6": "501", "8": "81" }, 0.95, 1.2, { now: t0 });
    expect(d).toMatchObject({ purchase: 8000 + 200, source: "snapshot", at: "2026-12-10T12:00:00.000Z" });
  });
  it("a size the supplier refuses is not allowed", async () => {
    await connect();
    await imp.importSnapshot(SNAP as never);
    state.price = 0;
    const a = await price.price("zaluzi", "1-2-3-4", {}, 9, 9);
    expect(a).toMatchObject({ allowed: false, purchase: null, source: "live" });
  });
});

describe("estimates: the purchase price is a cost", () => {
  it("stripped for roles without the cost right and put back on save", async () => {
    const svc = await import("@/lib/estimates/service");
    const { newDoc, newExtra, newPosition } = await import("@/lib/estimates/blank");
    const { supplierFx } = await import("@/lib/suppliers/formula");
    const doc = newDoc();
    const link = { supplier: "zaluzi" as const, product: "1-2-3-4", title: "x", choices: {}, choiceText: "", w: 1, h: 1.6, purchase: 6178, list: null, source: "live" as const, at: "2026-12-14T09:14:00.000Z", fx: supplierFx(6178) };
    doc.positions = [newPosition({ blocks: [], extras: [newExtra({ name: "Žalūzija", qty: 1, price: 14951, cost: 6178, supplier: link })] })];
    const stripped = svc.stripCostDoc(doc);
    expect(stripped.positions[0].extras[0].supplier).toMatchObject({ purchase: null, fx: null });
    expect(JSON.stringify(stripped)).not.toContain("61.78");
    svc.restoreCost(stripped, doc);
    expect(stripped.positions[0].extras[0].supplier).toMatchObject({ purchase: 6178 });
    expect(stripped.positions[0].extras[0].cost).toBe(6178);
  });
});

describe("catalog sync", () => {
  it("walks the tree, stores the configuration with colours, the dialog view; a product gone from a complete sync is removed", async () => {
    await connect();
    await imp.importSnapshot(SNAP as never); // 1-2-3-4 from the snapshot
    const list = (items: { id: number; text: string }[]) => ok({ configurationPositionFilterListItems: items });
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      const b = JSON.parse(String(init.body));
      if (url.endsWith("/login")) return ok({ token: jwt() });
      if (url.endsWith("/user/data")) return ok({ activeCompanyId: 12 });
      if (url.endsWith("/configuration/rwg")) return list([{ id: 1, text: "Рольшторы" }]);
      if (url.endsWith("/configuration/swg")) return list([{ id: 2, text: "Mini" }]);
      if (url.endsWith("/configuration/types")) return list([{ id: 3, text: "Стандарт" }]);
      if (url.endsWith("/configuration/subtypes")) return list([{ id: 9, text: "Пружина" }]);
      if (url.endsWith("/finishedGood/configuration")) { expect(b).toMatchObject({ rwgId: 1, swgId: 2, typeId: 3, subtypeId: 9, companyId: 12 }); return ok({ configurationId: 88, configurationFields: [
        { fieldId: 1, fieldName: "Ширина", type: "Text", visible: true }, { fieldId: 2, fieldName: "Высота", type: "Text", visible: true },
        { fieldId: 5, fieldName: "Ткань", type: "Fulfillment", visible: true, isRequired: true, options: [{ id: 51, text: "Blackout", kpId: 7, isDefault: true }] },
        { fieldId: 6, fieldName: "Цвет", type: "Color", visible: true, isRequired: true },
        { fieldId: 8, fieldName: "Управление", type: "Select", visible: true, options: [{ id: 80, text: "Слева" }] },
      ] }); }
      if (url.endsWith("/finishedGood/color")) { expect(b).toMatchObject({ fulfillmentId: 51, kpId: 7, languageId: 2 }); return ok({ colors: [{ id: 700, text: "70-0001" }] }); }
      return new Response("{}", { status: 404 });
    }));
    const cat = await import("@/lib/suppliers/catalog");
    const r = await cat.syncZaluzi();
    expect(r).toMatchObject({ seen: 1, added: 1, removed: 1, complete: true });
    const row = await cat.productRow("zaluzi", "1-2-3-9");
    const v = cat.productView(row!);
    expect(v.unit).toBe("cm");
    expect(v.fields.map((f) => [f.id, f.kind, f.price])).toEqual([["5", "select", true], ["6", "colour", true], ["8", "select", false]]);
    expect(v.fields[1].byParent?.["51"]?.[0]).toMatchObject({ id: "700", text: "70-0001" });
    expect((await cat.productRow("zaluzi", "1-2-3-4"))?.removedAt).toBeTruthy();
    expect((await cat.listProducts("zaluzi")).map((p) => p.key)).toEqual(["1-2-3-9"]);
  });
});

describe("nightly price watch", () => {
  it("a changed price is recorded and the owner gets ONE short summary per night", async () => {
    await connect();
    const [u] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner" }).returning();
    const r0 = await imp.importSnapshot(SNAP as never);
    expect(r0[0]).toMatchObject({ supplier: "zaluzi", products: 1, watch: 2 });
    const night = new Date("2026-12-15T01:20:00Z");
    state.price = 61.78; // group 1 unchanged (61.78 at 100 × 160); group 2 was 80 → 61.78
    const r1 = await watch.runNightly(night, { sync: false, anwis: false });
    expect(r1.checked).toBe(2);
    expect(r1.changes).toHaveLength(1);
    expect(r1.changes[0]).toMatchObject({ old: 8000, new: 6178 });
    expect(r1.notified).toBe(true);
    state.price = 65;
    const r2 = await watch.runNightly(new Date(night.getTime() + 3600_000), { sync: false, anwis: false }); // same night again: recorded, not told twice
    expect(r2.changes).toHaveLength(2);
    const notes = await D().select().from(S().notifications).where(eq(S().notifications.userId, u.id));
    expect(notes.filter((n) => n.kind === "digest")).toHaveLength(1);
    expect(notes[0].body).toContain("61,78");
    expect(await D().select().from(S().supplierPriceChanges)).toHaveLength(3);
    const cache = await D().select().from(S().supplierPriceCache);
    expect(cache.some((c) => c.purchaseCents === 6500)).toBe(true);
  });
});
