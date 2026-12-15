/**
 * Supplier blinds (owner 14.12): the price formula, the dborders calculate body, the Dextera combination, the connectors' sessions
 * (dborders JWT refresh on 401; Odoo CSRF login and session expiry) with a mocked fetch, snapshot grids, and the estimate side
 * (price formula cell, smart blind, refill keeps the link, purchase stripped for roles without the cost right). No network.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { sellCents, supplierFx, supplierRulesOf } from "@/lib/suppliers/formula";
import { renderFx, evalFormula } from "@/lib/estimates/formula";
import { calculatePositions, missingRequired, jwtExp, ZaluziClient, assertSafePath as zSafe } from "@/lib/suppliers/zaluzi";
import { combinationParams, DexteraClient, fabricGroup, parseOptionSelects, parseProductPage, sizeRefused, assertSafePath as dSafe } from "@/lib/suppliers/dextera";
import { LIMITS, SupplierError } from "@/lib/suppliers/http";
import { groupPrice, normalizeZaluzi, snapshotPrice } from "@/lib/suppliers/snapshot";
import type { SessionStore, ZConfig } from "@/lib/suppliers/types";
import { calcEstimate } from "@/lib/estimates/calc";
import { newDoc, newExtra, newPosition } from "@/lib/estimates/blank";
import { DEFAULT_RULES, mergeRules } from "@/lib/estimates/rules";
import { suggestLines } from "@/lib/estimates/smart";
import { mergeHandEdits, positionsFromSmart, smartPositionOf } from "@/lib/estimates/fill";
import type { SupplierLink } from "@/lib/estimates/types";

LIMITS.gapMs = 0;
LIMITS.retries = 0;

const memStore = (creds = { company: "HS", login: "gleb", password: "Secret-123" }) => {
  let tok: { token: string; exp: Date | null } | null = null;
  const s: SessionStore & { saved: number } = {
    saved: 0,
    creds: async () => creds,
    loadToken: async () => tok,
    saveToken: async (t, exp) => { s.saved++; tok = t ? { token: t, exp } : null; },
  };
  return s;
};
const jwt = (expSec: number) => `h.${Buffer.from(JSON.stringify({ exp: expSec })).toString("base64url")}.s`;
const ok = (data: unknown) => new Response(JSON.stringify({ responseCode: 3000, message: null, responseData: data }), { status: 200, headers: { "content-type": "application/json" } });

describe("price formula", () => {
  it("61.78 → 61.78 × 1.21 × 2 = 149.51 (cents like the estimates)", () => {
    expect(sellCents(6178)).toBe(14951);
    const fx = supplierFx(6178);
    expect(renderFx(fx)).toBe("61.78 × 1.21 × 2");
    expect(Math.round(evalFormula(renderFx(fx)) * 100)).toBe(14951);
    expect(fx.k).toEqual({ v: "rules:zaluzi.vat", m: "rules:zaluzi.markup" });
    expect(supplierFx(6178, undefined, "dextera").k).toEqual({ v: "rules:dextera.vat", m: "rules:dextera.markup" });
  });
  it("transport is a rule field, 0 by default; it is a fee line per estimate, never part of the line price (15.12)", () => {
    expect(DEFAULT_RULES.suppliers).toEqual({ vat: 1.21, markup: 2, transport: 0 });
    expect(renderFx(supplierFx(6178, supplierRulesOf({ transport: 2500 })))).toBe("61.78 × 1.21 × 2");
    expect(sellCents(6178, supplierRulesOf({ transport: 2500 }))).toBe(14951);
    expect(mergeRules({ suppliers: { markup: 2.5 } } as never).suppliers).toEqual({ vat: 1.21, markup: 2.5, transport: 0 });
  });
});

const CFG: Pick<ZConfig, "fields" | "colors" | "configurationId"> = {
  configurationId: 77,
  fields: [
    { fieldId: 1, fieldName: "Ширина [см]", type: "Text", visible: true, isRequired: true },
    { fieldId: 2, fieldName: "Высота [см]", type: "Text", visible: true, isRequired: true },
    { fieldId: 5, fieldName: "Исполнение", type: "Fulfillment", visible: true, isRequired: true, options: [{ id: 50, text: "Ткань A", kpId: 9 }, { id: 51, text: "Ткань B", kpId: 10, isDefault: true }] },
    { fieldId: 6, fieldName: "Цвет", type: "Color", visible: true, isRequired: true },
    { fieldId: 7, fieldName: "Скрытое", type: "Select", visible: false, options: [{ id: 70, text: "x" }] },
    { fieldId: 8, fieldName: "Управление", type: "Select", visible: true, isRequired: true, options: [{ id: 80, text: "Слева" }, { id: 81, text: "Справа", isDefault: true }] },
    { fieldId: 9, fieldName: "Мотор", type: "Select", visible: true, isRequired: false, options: [{ id: 90, text: "Somfy" }] },
    { fieldId: 10, fieldName: "Комментарий", type: "Text", visible: true },
  ],
  colors: { "51": [{ id: 500, text: "50-0001 [19 200 m]" }, { id: 501, text: "50-0002" }] },
};

describe("dborders calculate body", () => {
  it("every visible field in order: sizes in cm, defaults, chosen colour of the fulfillment, empty as null", () => {
    expect(calculatePositions(CFG, { "6": "501" }, 100.2, 160)).toEqual([
      { fieldId: 1, valueId: null, value: "100" },
      { fieldId: 2, valueId: null, value: "160" },
      { fieldId: 5, valueId: 51, value: "Ткань B" },
      { fieldId: 6, valueId: 501, value: "50-0002" },
      { fieldId: 8, valueId: 81, value: "Справа" },
      { fieldId: 9, valueId: null, value: null },
      { fieldId: 10, valueId: null, value: null },
    ]);
    const chosen = calculatePositions(CFG, { "5": "50", "8": "80", "9": "90" }, 50, 50);
    expect(chosen.find((p) => p.fieldId === 9)).toEqual({ fieldId: 9, valueId: 90, value: "Somfy" });
    expect(chosen.find((p) => p.fieldId === 6)).toEqual({ fieldId: 6, valueId: null, value: null });
  });
  it("a required colour that is not chosen / not found is missing: no price is asked (the portal would answer a cheaper wrong one)", async () => {
    expect(missingRequired(CFG, { "6": "501" })).toEqual([]);
    expect(missingRequired(CFG, {})).toEqual(["Цвет"]);
    expect(missingRequired(CFG, { "6": "999" })).toEqual(["Цвет"]); // not in the colour list of the chosen «выполнение»
    expect(missingRequired(CFG, { "6": "501", "8": "" })).toEqual(["Управление"]); // a required select explicitly emptied
    expect(missingRequired({ ...CFG, colors: {} }, {})).toEqual([]); // the product has no colours at all
    let calls = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith("/calculate")) calls++;
      return new Response(JSON.stringify({ responseCode: 3000, responseData: { token: "h.e30.s", activeCompanyId: 1, clientPrice: 44.3 } }), { status: 200 });
    }));
    const c = new ZaluziClient(memStore(), "https://dborders.test", `t-${Math.random()}`);
    await expect(c.calculate(CFG, {}, 100, 150)).rejects.toMatchObject({ code: "choice", message: expect.stringContaining("Цвет") });
    expect(calls).toBe(0);
  });
  it("never reaches the cart / order / claim / settlement endpoints", () => {
    for (const p of ["/api/cart/add", "/api/order/create", "/api/claim/list", "/api/settlement/x"]) expect(() => zSafe(p)).toThrow(SupplierError);
    expect(() => zSafe("/api/finishedGood/configuration/calculate")).not.toThrow();
    for (const p of ["/shop/cart/update_json", "/shop/change_pricelist/5", "/en/shop/checkout"]) expect(() => dSafe(p)).toThrow(SupplierError);
    expect(() => dSafe("/sale/get_combination_info_website")).not.toThrow();
  });
});

describe("dborders session", () => {
  beforeEach(() => { vi.unstubAllGlobals(); });
  it("logs in, sends Bearer + App-Name, re-logs in on 401 and repeats the call", async () => {
    const store = memStore();
    let logins = 0;
    const calls: { url: string; auth: string | null; body: unknown }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      const h = new Headers(init.headers);
      const body = JSON.parse(String(init.body));
      calls.push({ url, auth: h.get("authorization"), body });
      if (url.endsWith("/api/user/login")) { logins++; expect(body).toEqual({ appName: "zaluzi", company: "HS", username: "gleb", password: "Secret-123" }); return ok({ token: jwt(Math.floor(Date.now() / 1000) + 86400 + logins) }); }
      expect(h.get("app-name")).toBe("zaluzi");
      if (url.endsWith("/api/user/data")) return ok({ activeCompanyId: null });
      if (url.endsWith("/calculate")) {
        if (logins === 1 && calls.filter((c) => c.url.endsWith("/calculate")).length === 1) return new Response("", { status: 401 });
        return ok({ clientPrice: 61.78, clientCurrency: "EUR" });
      }
      return new Response("{}", { status: 404 });
    }));
    const c = new ZaluziClient(store, "https://dborders.test", `t-${Math.random()}`);
    const r = await c.calculate(CFG, { "6": "500" }, 100, 160);
    expect(r.purchase).toBe(6178);
    expect(logins).toBe(2);
    const calc = calls.filter((x) => x.url.endsWith("/calculate"));
    expect(calc).toHaveLength(2);
    expect(calc[1].auth).toMatch(/^Bearer h\./);
    expect((calc[1].body as { companyId: unknown; configurationId: number }).companyId).toBeNull();
    expect((calc[1].body as { configurationId: number }).configurationId).toBe(77);
  });
  it("a token close to its end is renewed before the call; a refused login is «auth»", async () => {
    expect(jwtExp(jwt(1_900_000_000))?.getTime()).toBe(1_900_000_000_000);
    const store = memStore();
    await store.saveToken(jwt(Math.floor(Date.now() / 1000) + 60), new Date(Date.now() + 60_000));
    let logins = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith("/login")) { logins++; return ok({ token: jwt(Math.floor(Date.now() / 1000) + 86400) }); }
      return ok({ activeCompanyId: 5, configurationPositionFilterListItems: [{ id: 1, text: "Рольшторы" }] });
    }));
    await new ZaluziClient(store, "https://dborders.test", `t-${Math.random()}`).rwg();
    expect(logins).toBe(1);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ responseCode: 4001, message: "bad" }), { status: 200 })));
    await expect(new ZaluziClient(memStore(), "https://dborders.test", `t-${Math.random()}`).login()).rejects.toMatchObject({ code: "auth" });
  });
  it("clientPrice ≤ 0 → the size is not allowed", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => (url.endsWith("/login") ? ok({ token: jwt(Math.floor(Date.now() / 1000) + 86400) }) : url.endsWith("/data") ? ok({ activeCompanyId: 1 }) : ok({ clientPrice: 0, errorProdParam: "w" }))));
    const r = await new ZaluziClient(memStore(), "https://dborders.test", `t-${Math.random()}`).calculate(CFG, { "6": "500" }, 900, 900);
    expect(r.purchase).toBeNull();
  });
});

const LOGIN_PAGE = `<html><form class="oe_login_form"><input type="hidden" name="csrf_token" value="csrf-abc"/><input name="login"/></form></html>`;
const PRODUCT_PAGE = `<h1>Roller blind DN 32</h1><input type="hidden" name="product_template_id" value="321"/><input type="hidden" name="product_id" value="654"/>
<select name="measure_a1" data-attribute_id="11"><option value="1001" data-value_name="gam_plotis">w</option></select>
<select name="measure_a2" data-attribute_id="12"><option value="1002" data-value_name="audinio_plotis">fw</option></select>
<select name="measure_b1" data-attribute_id="13"><option value="1003" data-value_name="gam_aukstis">h</option></select>`;
const OPTIONS_HTML = `<select name="ptal-1" data-attribute_id="21"><option value="" data-attribute_name="Material">...Choose a fabric...</option><option value="2001" data-attribute_name="Material">FRANK WHITE 0100 2.4m [84] (250FR0100)</option><option value="2002" data-attribute_name="Material">LUX GREY [CONTRACT 90]</option><option value="2003">No Fabric</option></select>
<select name="ptal-2" data-attribute_id="22"><option value="3001" data-attribute_name="Control side">Left</option><option value="3002" selected="selected" data-attribute_name="Control side">Right</option></select>`;

describe("Dextera (Odoo)", () => {
  beforeEach(() => { vi.unstubAllGlobals(); });
  it("reads the product page, the option selects, fabric groups, and builds the price params", () => {
    const p = parseProductPage(PRODUCT_PAGE);
    expect(p).toMatchObject({ title: "Roller blind DN 32", tmpl: 321, pid: 654 });
    expect(p.measures.map((m) => [m.name, m.id, m.variable, m.attributeId])).toEqual([["measure_a1", "1001", "gam_plotis", "11"], ["measure_a2", "1002", "audinio_plotis", "12"], ["measure_b1", "1003", "gam_aukstis", "13"]]);
    const sels = parseOptionSelects(OPTIONS_HTML);
    expect(sels[0].label).toBe("Material");
    expect(sels[0].options.map((o) => o.id)).toEqual(["2001", "2002"]);
    expect(sels[0].options.map((o) => fabricGroup(o.text))).toEqual(["84", "CONTRACT 90"]);
    const params = combinationParams({ tmpl: 321, pid: 654, measures: p.measures, selects: sels }, { "ptal-1": "2002" }, 1.5, 1.2);
    expect(params.combination).toEqual([1001, 1002, 1003, 2002, 3002]);
    expect(params).toMatchObject({ a1: "1.5", b1: "1.2", a2: null, b2: null, pricelist_id: false, add_qty: 1 });
    expect(params.product_custom_attribute_values).toEqual([
      { custom_product_template_attribute_value_id: 1001, custom_value: "1.5", variable_name: "gam_plotis", attribute_id: 11 },
      { custom_product_template_attribute_value_id: 1003, custom_value: "1.2", variable_name: "gam_aukstis", attribute_id: 13 },
    ]);
    expect(sizeRefused({ warnings: ["Not manufacturable: audinio_plotis"] })).toBe(false);
    expect(sizeRefused({ warnings: ["Not manufacturable: gam_plotis > 3.0"] })).toBe(true);
  });
  it("CSRF login keeps the session cookie; a login page again = refused; «Session expired» → one re-login", async () => {
    const store = memStore({ login: "g@hs.lv", password: "Pw-1" } as never);
    let logins = 0, rpc = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      const h = new Headers(init.headers);
      if (url.endsWith("/web/login") && init.method === "GET") return new Response(LOGIN_PAGE, { status: 200, headers: { "set-cookie": "session_id=anon1; Path=/; HttpOnly" } });
      if (url.endsWith("/web/login")) {
        logins++;
        const f = new URLSearchParams(String(init.body));
        expect(f.get("csrf_token")).toBe("csrf-abc"); expect(f.get("login")).toBe("g@hs.lv"); expect(f.get("redirect")).toBe("/");
        expect(h.get("cookie")).toBe("session_id=anon1");
        return new Response("", { status: 303, headers: { location: "/", "set-cookie": `session_id=user${logins}; Path=/` } });
      }
      if (url.endsWith("/sale/get_combination_info_website")) {
        rpc++;
        if (rpc === 1) return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: 100, message: "Odoo Session Expired", data: { name: "odoo.http.SessionExpiredException" } } }), { status: 200 });
        expect(h.get("cookie")).toBe("session_id=user2");
        return new Response(JSON.stringify({ jsonrpc: "2.0", result: { price: 25.62, list_price: 85.2, warnings: [] } }), { status: 200 });
      }
      return new Response("", { status: 404 });
    }));
    const c = new DexteraClient(store, "https://dextera.test", `d-${Math.random()}`);
    const info = await c.price({ tmpl: 321, pid: 654, measures: parseProductPage(PRODUCT_PAGE).measures, selects: parseOptionSelects(OPTIONS_HTML) }, {}, 1, 1);
    expect(info.price).toBe(25.62);
    expect(logins).toBe(2);

    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => (init.method === "GET" ? new Response(LOGIN_PAGE, { status: 200, headers: { "set-cookie": "session_id=a; Path=/" } }) : new Response(LOGIN_PAGE, { status: 200 }))));
    await expect(new DexteraClient(memStore(), "https://dextera.test", `d-${Math.random()}`).login()).rejects.toMatchObject({ code: "auth" });
  });
});

describe("snapshot grids", () => {
  it("rounds the size UP to the next grid step; outside → unknown; option surcharges added", () => {
    const n = normalizeZaluzi({
      t: { rwg: { id: 1, text: "Рольшторы" }, swg: { id: 2, text: "Mini" }, type: { id: 3, text: "Стандарт" }, sub: { id: 4, text: "—" } }, cfgId: 77, fields: [],
      colors: [{ id: 500, t: "50-0001", g: "1" }, { id: 501, t: "50-0002", g: "2" }],
      groups: { "1": { colors: [500], rep: 500, ws: [40, 50, 60], hs: [100, 150], grid: [[10, 11, 12], [13, 14, 15]] }, "2": { rep: 501, ws: [40, 50, 60], hs: [100, 150], grid: [[20, 21, 22], [23, 24, 25]] } },
      options: [{ f: 8, o: 80, d1: 3.5, d2: 3.5 }, { f: 8, o: 81, d1: 0, d2: 0 }],
    }, "2026-12-14T10:00:00Z");
    expect(n.key).toBe("1-2-3-4");
    expect(n.priceFields).toEqual([8]);
    expect(groupPrice(n.snapshot.groups["1"], 410, 1000).purchase).toBe(1100); // 41 cm → the 50 cm column
    expect(groupPrice(n.snapshot.groups["1"], 600, 1010).purchase).toBe(1500);
    expect(groupPrice(n.snapshot.groups["1"], 610, 1000).purchase).toBeNull();
    expect(snapshotPrice(n.snapshot, { "6": "501", "8": "80" }, 450, 1200).purchase).toBe(2400 + 350);
  });
});

describe("estimates: a blind priced from a supplier", () => {
  const link = (over: Partial<SupplierLink> = {}): SupplierLink => ({ supplier: "zaluzi", product: "1-2-3-4", title: "Рольшторы · Mini", choices: { "6": "500" }, choiceText: "50-0001", w: 1, h: 1.6, purchase: 6178, list: null, source: "live", at: "2026-12-14T09:14:00.000Z", fx: supplierFx(6178), ...over });
  it("the price cell carries the formula «61.78 × 1.21 × 2» (edited by hand → no formula)", () => {
    const doc = newDoc();
    const p = newPosition({ blocks: [], extras: [newExtra({ name: "Rullo žalūzija", qty: 1, price: 14951, supplier: link() })] });
    doc.positions = [p];
    const r = calcEstimate(doc, DEFAULT_RULES, []);
    expect(r.positions[0].extras[0].priceF).toMatchObject({ text: "61.78 × 1.21 × 2", hand: false });
    expect(r.positions[0].extras[0].total).toBe(14951);
    doc.positions[0].extras[0].price = 15000;
    expect(calcEstimate(doc, DEFAULT_RULES, []).positions[0].extras[0].priceF).toBeNull();
  });
  it("the smart fill keeps the supplier price and link; a refill keeps the linked line", () => {
    const res = suggestLines({ positions: [{ openings: [{ width: 1, height: 1.6 }], items: [{ type: "blind", blind: "rullo", price: 14951, supplier: link() }] }] }, [], {});
    const l = res.positions[0].lines.find((x) => x.kind === "blind")!;
    expect(l.price).toBe(14951);
    expect(l.why).toContain("61.78");
    expect(res.doc.positions[0].extras[0].supplier?.product).toBe("1-2-3-4");
    // a smart position whose blind line was linked in the editor: «Подобрать строки» keeps the link and the price
    const base = suggestLines({ positions: [{ openings: [{ width: 1, height: 1.6 }], items: [{ type: "blind", blind: "rullo" }] }] }, [], {});
    const [pos] = positionsFromSmart(base, { positions: [{ openings: [{ width: 1, height: 1.6 }], items: [{ type: "blind", blind: "rullo" }] }] });
    pos.extras[0].price = 14951; pos.extras[0].supplier = link();
    const merged = mergeHandEdits(pos, pos);
    expect(merged.extras[0].supplier?.purchase).toBe(6178);
    expect(merged.extras[0].price).toBe(14951);
    // a hand-typed position with a linked line → the smart input carries the link
    const hand = newPosition({ smart: null, blocks: [], width: 1, height: 1.6, extras: [newExtra({ name: "Žalūzija", qty: 1, price: 14951, supplier: link() })] });
    expect(smartPositionOf(hand).items[0]).toMatchObject({ type: "blind", price: 14951, supplier: { product: "1-2-3-4" } });
  });
});
