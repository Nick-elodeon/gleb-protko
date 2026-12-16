/**
 * Per-supplier formulas (owner 15.12): ZALUZI.LV and Dextera each have their own rules (PVN ×, markup ×, transport € per estimate),
 * initialised from the old shared `suppliers.*` rules. The price API, the blinds understood from text and the formula keys use the
 * supplier's own rule; transport is ONE fee line per supplier per estimate (0 → no line). Pure: no network, no DB.
 */
import { describe, it, expect, vi } from "vitest";
import FIX from "./fixtures/suppliers/blinds-catalog.json";
import { DEFAULT_RULES, mergeRules } from "@/lib/estimates/rules";
import { RulesInput, type EstimateRules } from "@/lib/estimates/types";
import { renderFx } from "@/lib/estimates/formula";
import { smartInputOf, type EstimateParseOutput } from "@/lib/estimates/parse";
import { sellCents, supplierFx, supplierRulesFor } from "@/lib/suppliers/formula";
import { dexteraRow, zaluziRow } from "@/lib/suppliers/import";
import { resolveBlinds, supplierSell, type PriceFn } from "@/lib/suppliers/blinds";
import type { CatalogRow } from "@/lib/suppliers/match";
import { feeName, syncSupplierTransports, transportOf, TRANSPORT_FEE_NAME } from "@/lib/suppliers/transport";

vi.mock("@/lib/estimates/service", () => ({ estimatesSession: async () => ({}), canSeeCost: () => true }));
vi.mock("@/lib/suppliers/price", () => ({ price: async () => ({ purchase: 6178, list: null, allowed: true, source: "live", at: "2026-12-15T10:00:00.000Z", choices: {} }) }));

const OWN = mergeRules({ zaluzi: { vat: 1.21, markup: 2.5, transport: 2500 }, dextera: { vat: 1.1, markup: 1.8, transport: 3000 } } as never) as EstimateRules;

describe("rules: own per supplier, fallback to the shared suppliers.*", () => {
  it("defaults are 1.21 / 2 / 0 for both", () => {
    expect(DEFAULT_RULES.zaluzi).toEqual({ vat: 1.21, markup: 2, transport: 0 });
    expect(DEFAULT_RULES.dextera).toEqual({ vat: 1.21, markup: 2, transport: 0 });
  });
  it("a stored shared value initialises both suppliers (nothing saved is lost); an own value wins", () => {
    const m = mergeRules({ suppliers: { vat: 1.21, markup: 2.2, transport: 0 } } as never);
    expect(m.zaluzi!).toEqual({ vat: 1.21, markup: 2.2, transport: 0 });
    expect(m.dextera!).toEqual({ vat: 1.21, markup: 2.2, transport: 0 });
    const o = mergeRules({ suppliers: { vat: 1.21, markup: 2.2, transport: 0 }, dextera: { markup: 3 } } as never);
    expect(o.zaluzi!.markup).toBe(2.2);
    expect(o.dextera!).toEqual({ vat: 1.21, markup: 3, transport: 0 });
  });
  it("an old estimate snapshot without zaluzi / dextera falls back to its shared rule", () => {
    expect(supplierRulesFor({ suppliers: { vat: 1.21, markup: 2.4, transport: 0 } }, "dextera").markup).toBe(2.4);
    expect(supplierRulesFor({ suppliers: { vat: 1.21, markup: 2.4, transport: 0 }, zaluzi: { markup: 2.1 } }, "zaluzi").markup).toBe(2.1);
    expect(supplierRulesFor(undefined, "zaluzi")).toEqual({ vat: 1.21, markup: 2, transport: 0 });
  });
  it("saved rule bounds (same as Anwis: markup 0.1–20, transport ≥ 0) are validated", () => {
    const ok = (z: unknown) => RulesInput.safeParse({ ...(DEFAULT_RULES as object), zaluzi: z }).success;
    expect(ok({ vat: 1.21, markup: 2, transport: 0 })).toBe(true);
    expect(ok({ vat: 0.9, markup: 2, transport: 0 })).toBe(false);
    expect(ok({ vat: 1.21, markup: 25, transport: 0 })).toBe(false);
    expect(ok({ vat: 1.21, markup: 2, transport: -1 })).toBe(false);
  });
});

describe("the formula of a supplier", () => {
  it("sell and ƒ use the supplier's own rule; the keys point to it", () => {
    const z = supplierSell("zaluzi", 6178, OWN), d = supplierSell("dextera", 6178, OWN);
    expect(z.sell).toBe(sellCents(6178, { vat: 1.21, markup: 2.5, transport: 0 })); // 61.78 × 1.21 × 2.5 = 186.88
    expect(z.sell).toBe(18688);
    expect(d.sell).toBe(12232); // 61.78 × 1.1 × 1.8
    expect(renderFx(d.fx)).toBe("61.78 × 1.1 × 1.8");
    expect(z.fx.k).toEqual({ v: "rules:zaluzi.vat", m: "rules:zaluzi.markup" });
    expect(d.fx.k).toEqual({ v: "rules:dextera.vat", m: "rules:dextera.markup" });
    expect(supplierFx(6178, undefined, "dextera").k?.m).toBe("rules:dextera.markup"); // transport never inside the line price
  });
  it("blinds understood from text are priced by the chosen supplier's own rule", async () => {
    const rows: CatalogRow[] = [
      ...(FIX.zaluzi as Record<string, unknown>[]).map((p) => zaluziRow(p, FIX.at)!.row),
      ...(FIX.dextera as Record<string, unknown>[]).map((p) => dexteraRow(p, FIX.at)!.row),
    ] as CatalogRow[];
    const asked: string[] = [];
    const priceFn: PriceFn = async (s, _k, choices) => { asked.push(s); return { purchase: 4118, list: null, allowed: true, source: "live", at: "2026-12-15T10:00:00.000Z", choices }; };
    const out: EstimateParseOutput = {
      clientName: "", clientPhone: "", clientAddress: "", place: "", delivery: null, montage: null, discountPercent: null, notes: "",
      positions: [{ room: "", productType: "curtains", windows: 1, widthM: 0.708, heightM: 1.828, corniceM: null, cornice: true, note: "", toCheck: [], romanTape: null, blocks: [], extras: [{ name: "Жалюзи плиссе", variant: "simple charcoal", qty: 1, priceEur: null }] }],
    };
    const input = smartInputOf(out);
    // an item the text understood: fabric named, no supplier yet
    input.positions[0].items.push({ type: "blind", blind: "plise", fabric: "simple charcoal" } as never);
    await resolveBlinds(input.positions, { rules: OWN, rows, priceFn });
    const it = input.positions[0].items.find((i) => i.type === "blind" && i.supplier);
    expect(asked.length).toBeGreaterThan(0);
    if (!it || it.type !== "blind" || !it.supplier) throw new Error("blind not priced");
    const s = it.supplier.supplier;
    expect(it.price).toBe(sellCents(4118, supplierRulesFor(OWN, s)));
    expect(it.supplier.fx?.k?.m).toBe(`rules:${s}.markup`);
  });
});

describe("price API", () => {
  const call = async (supplier: "zaluzi" | "dextera", rules: unknown) => {
    const { POST } = await import("@/app/api/suppliers/price/route");
    const res = await POST(new Request("http://x/api/suppliers/price", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ supplier, product: "1-2-3-4", choices: {}, w: 1, h: 1.6, rules }) }));
    return (await res.json()) as { sell: number; fx: { k: Record<string, string>; v: Record<string, number> } };
  };
  it("sell and ƒ of the request's supplier rules, keys of that supplier", async () => {
    const z = await call("zaluzi", OWN.zaluzi);
    expect(z.sell).toBe(18688);
    expect(z.fx.k).toEqual({ v: "rules:zaluzi.vat", m: "rules:zaluzi.markup" });
    const d = await call("dextera", OWN.dextera);
    expect(d.sell).toBe(12232);
    expect(d.fx.k).toEqual({ v: "rules:dextera.vat", m: "rules:dextera.markup" });
  });
});

describe("transport: one fee line per supplier per estimate", () => {
  type D = { positions: { extras: { supplier: { supplier: string } | null }[] }[]; fees: { name: string; price: number; supplier?: "anwis" | "zaluzi" | "dextera" }[] };
  const line = (s: string) => ({ supplier: { supplier: s } });
  const empty = (): D => ({ positions: [{ extras: [] }, { extras: [] }], fees: [] });
  const rules = { zaluzi: 2500, dextera: 3000, anwis: 1500 };
  it("added with the first line of that supplier, once, removed with the last, a hand-edited amount stays", () => {
    const a = empty(); const b = structuredClone(a); b.positions[0].extras.push(line("zaluzi"));
    syncSupplierTransports(a, b, rules);
    // audit 16.12: the name is just «Transports», the supplier is kept inside the fee
    expect(b.fees).toEqual([{ name: "Transports", price: 2500, supplier: "zaluzi" }]);
    const c = structuredClone(b); c.positions[1].extras.push(line("zaluzi"), line("dextera"));
    syncSupplierTransports(b, c, rules);
    expect(c.fees).toEqual([{ name: "Transports", price: 2500, supplier: "zaluzi" }, { name: "Transports", price: 3000, supplier: "dextera" }]);
    const e = structuredClone(c); e.fees[0].price = 2800; e.positions[0].extras = [];
    syncSupplierTransports(c, e, rules);
    expect(e.fees[0]).toEqual({ name: "Transports", price: 2800, supplier: "zaluzi" }); // still one zaluzi line left
    const f = structuredClone(e); f.positions[1].extras = [line("dextera")];
    syncSupplierTransports(e, f, rules);
    expect(f.fees).toEqual([{ name: "Transports", price: 3000, supplier: "dextera" }]);
  });
  it("a renamed transport row keeps its link: removed with the blinds, never doubled", () => {
    const a = empty(); const b = structuredClone(a); b.positions[0].extras.push(line("anwis"));
    syncSupplierTransports(a, b, rules);
    const c = structuredClone(b); c.fees[0].name = "Piegāde no noliktavas";
    syncSupplierTransports(b, c, rules);
    const d = structuredClone(c); d.positions[1].extras.push(line("anwis"));
    syncSupplierTransports(c, d, rules);
    expect(d.fees).toHaveLength(1);
    const e = structuredClone(d); e.positions[0].extras = []; e.positions[1].extras = [];
    syncSupplierTransports(d, e, rules);
    expect(e.fees).toEqual([]);
  });
  it("an old estimate's «Transports (ZALUZI.LV)» is still found by its old name (removed with the blinds) and prints as «Transports»", () => {
    const a: D = { positions: [{ extras: [line("zaluzi")] }], fees: [{ name: TRANSPORT_FEE_NAME.zaluzi, price: 2500 }] };
    expect(transportOf(a.fees[0])).toBe("zaluzi");
    expect(feeName(a.fees[0])).toBe("Transports");
    expect(feeName({ name: "Uzmērīšana", price: 1000 })).toBe("Uzmērīšana");
    const b = structuredClone(a); b.positions[0].extras = [];
    syncSupplierTransports(a, b, rules);
    expect(b.fees).toEqual([]);
  });
  it("transport 0 (the default) → no line at all", () => {
    const a = empty(); const b = structuredClone(a); b.positions[0].extras.push(line("zaluzi"), line("dextera"));
    syncSupplierTransports(a, b, { zaluzi: 0, dextera: 0 });
    expect(b.fees).toEqual([]);
  });
});
