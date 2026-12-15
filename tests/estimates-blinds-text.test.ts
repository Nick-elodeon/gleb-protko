/**
 * Blinds said in a description (owner 15.12, смета №433: «там был запрос на расчет жалюзи. ты не понял, что жалюзи плиссе это от
 * поставщика жалюзи лв»): one blind per window carrying the fabric / colour, looked up in the supplier catalogs (the 14.12 crawl,
 * trimmed), priced with the colour through the (mocked) supplier price, the same line the dialog «Цена от поставщика» makes, and
 * the questions about the fabric / system — never a curtain, a tape, a pair of panels or a cornice.
 */
import { describe, expect, it } from "vitest";
import FIX from "./fixtures/suppliers/blinds-catalog.json";
import { applyBlindRequests, blindRequestsOf } from "@/lib/estimates/blinds";
import { buildSmartDoc, roughParse, smartInputOf, type EstimateParseOutput } from "@/lib/estimates/parse";
import { applyChoice, refillPosition, smartPositionOf } from "@/lib/estimates/fill";
import { SMART_CATALOG_SEED, type BlindItem } from "@/lib/estimates/smart";
import type { CatalogItem, EstimateRules } from "@/lib/estimates/types";
import { DEFAULT_RULES } from "@/lib/estimates/rules";
import { dexteraRow, zaluziRow } from "@/lib/suppliers/import";
import { matchBlind, type CatalogRow } from "@/lib/suppliers/match";
import { resolveBlinds, type PriceFn } from "@/lib/suppliers/blinds";
import { blindKindOfProduct } from "@/lib/suppliers/line";

const CATALOG = SMART_CATALOG_SEED.map((x) => ({ ...x, id: x.code })) as CatalogItem[];
const RULES = DEFAULT_RULES as EstimateRules;
const ROWS: CatalogRow[] = [
  ...(FIX.zaluzi as Record<string, unknown>[]).map((p) => zaluziRow(p, FIX.at)!.row),
  ...(FIX.dextera as Record<string, unknown>[]).map((p) => dexteraRow(p, FIX.at)!.row),
] as CatalogRow[];

/** The supplier's price calculator, mocked: 41.18 € (Vegas PV1, SIMPLE group at 100×150) for anything with a colour. */
const asked: { s: string; key: string; choices: Record<string, string>; w: number; h: number }[] = [];
const PRICE: PriceFn = async (s, key, choices, w, h) => {
  asked.push({ s, key, choices, w, h });
  return { purchase: key === "16-34-62-0" ? 6178 : 4118, list: null, allowed: true, source: "live", at: "2026-12-15T10:00:00.000Z", choices };
};

// №433 (doc.notes) and its two windows
const T433 = "Жалюзи плиссе, ткань simple charcoal. Уточнить комнату и тип ткани.\n0.708×1.828\n0.81×1.93";
/** What the model answered for №433: per window a curtain «simple charcoal» AND a blind without a price. */
const AI433: EstimateParseOutput = {
  clientName: "", clientPhone: "", clientAddress: "", place: "", delivery: null, montage: null, discountPercent: null, notes: "Уточнить комнату и тип ткани.",
  positions: [[0.708, 1.828], [0.81, 1.93]].map(([w, h]) => ({
    room: "", productType: "curtains" as const, windows: 1, widthM: w, heightM: h, corniceM: null, cornice: true, note: "", toCheck: ["сборка"], romanTape: null,
    blocks: [{ kind: "curtain" as const, fabric: "simple charcoal", fold: null, priceEur: null, rollWidthM: null }],
    extras: [{ name: "Жалюзи плиссе", variant: "", qty: 1, priceEur: null }],
  })),
};

async function fill(out: EstimateParseOutput) {
  asked.length = 0;
  const input = smartInputOf(out);
  await resolveBlinds(input.positions, { rules: RULES, rows: ROWS, priceFn: PRICE });
  return { input, ...buildSmartDoc(out, RULES, CATALOG, undefined, input) };
}

const CURTAIN_ASKS = ["ratio", "panels", "cut", "brackets", "montage_curtains", "no_size"];

describe("blind requests in the text (RU / LV / EN)", () => {
  it.each([
    ["Жалюзи плиссе, ткань simple charcoal. Уточнить комнату и тип ткани.", "plise", "simple charcoal"],
    ["рулонные жалюзи Munchen BO grey на кухню", "rullo", "Munchen BO grey"],
    ["рулонные шторы, цвет Munchen 0301 grey", "rullo", "Munchen 0301 grey"],
    ["жалюзи день-ночь Ikaria concrete, 2 окна", "zebra", "Ikaria concrete"],
    ["Zebra skyros coffee", "zebra", "skyros coffee"],
    ["plisē žalūzijas, audums Eris 101", "plise", "Eris 101"],
    ["Rullo žalūzija Munchen grey", "rullo", "Munchen grey"],
    ["кассетные жалюзи 250MC5401", "kasete", "250MC5401"],
    ["pleated blinds, fabric Simple 151 white", "plise", "Simple 151 white"],
    ["жалюзи плиссе", "plise", ""],
  ])("%s", (text, kind, fabric) => {
    const r = blindRequestsOf(text);
    expect(r.length).toBe(1);
    expect(r[0]).toMatchObject({ kind, fabric });
  });

  it("a roman blind is never a blind request; a system named before the labelled fabric is the system", () => {
    expect(blindRequestsOf("римские жалюзи, ткань Blek 24")).toEqual([]);
    expect(blindRequestsOf("romiešu žalūzijas Velvet 3")).toEqual([]);
    expect(blindRequestsOf("плиссе Vegas PV2, ткань Eris 101")[0]).toMatchObject({ kind: "plise", fabric: "Eris 101", system: "Vegas PV2" });
  });
});

describe("смета №433: the model's curtain «simple charcoal» is the pleated blind's fabric", () => {
  it("one blind per window, no curtain block, no extras, no cornice", () => {
    const o = applyBlindRequests(T433, AI433);
    expect(o.positions.length).toBe(2);
    for (const p of o.positions) {
      expect(p.blocks).toEqual([]);
      expect(p.extras).toEqual([]);
      expect(p.blind).toEqual({ kind: "plise", fabric: "simple charcoal", system: "" });
      expect(p.productType).toBe("blinds");
      expect(p.cornice).toBe(false);
      expect(p.toCheck).toEqual([]);
    }
    // idempotent
    expect(applyBlindRequests(T433, o)).toEqual(o);
  });

  it("the simple parser (no model): the request line goes to both measured windows", () => {
    const o = roughParse(T433);
    expect(o.positions.map((p) => [p.widthM, p.heightM])).toEqual([[0.708, 1.828], [0.81, 1.93]]);
    for (const p of o.positions) expect(p).toMatchObject({ productType: "blinds", blocks: [], extras: [], blind: { kind: "plise", fabric: "simple charcoal" } });
  });

  it("curtains said separately stay curtains; only the blind's fabric moves", () => {
    const text = "спальня 2.0×2.5, тюль Yildiz 102 на ленте 1:2, карниз; плиссе Eris 101";
    const out: EstimateParseOutput = { ...AI433, notes: "", positions: [{ ...AI433.positions[0], widthM: 2, heightM: 2.5, toCheck: [], cornice: true,
      blocks: [{ kind: "tulle", fabric: "Yildiz 102", fold: 2, priceEur: null, rollWidthM: null }, { kind: "curtain", fabric: "Eris 101", fold: null, priceEur: null, rollWidthM: null }], extras: [] }] };
    const o = applyBlindRequests(text, out);
    expect(o.positions[0].blocks.map((b) => b.fabric)).toEqual(["Yildiz 102"]);
    expect(o.positions[0].blind).toMatchObject({ kind: "plise", fabric: "Eris 101" });
    expect(o.positions[0].cornice).toBe(true);
  });
});

describe("the supplier catalogs: kind + fabric → products", () => {
  it("kinds by the catalog path; fabric by the metre, rails and panel blinds are not blinds", () => {
    const k = Object.fromEntries(ROWS.map((r) => [`${r.supplier}:${r.key}`, blindKindOfProduct(r)]));
    expect(k["zaluzi:16-34-61-0"]).toBe("plise");
    expect(k["zaluzi:16-55-160-0"]).toBeNull();
    expect(k["zaluzi:15-31-18-0"]).toBeNull();
    expect(k["zaluzi:7-26-88-10"]).toBe("zebra");
    expect(k["zaluzi:8-6-136-0"]).toBe("kasete");
    expect(k["dextera:t31036"]).toBe("plise");
  });

  it("«simple charcoal» → SIMPLE 162 charcoal on ZALUZI.LV Vegas PV1 (the usual system); SIMPLE PEARL 262 charcoal and other systems offered", () => {
    const m = matchBlind(ROWS, "plise", "simple charcoal", { w: 0.708, h: 1.828 });
    expect(m.status).toBe("ok");
    expect(m.chosen).toMatchObject({ supplier: "zaluzi", key: "16-34-61-0", title: "Vegas · PV1" });
    expect(m.chosen!.colour.text).toMatch(/^SIMPLE 162 charcoal/);
    expect(m.colours.map((c) => c.text)).toEqual(["SIMPLE 162 charcoal", "SIMPLE PEARL 262 charcoal"]);
    expect(m.systems.map((s) => s.title)).toEqual(expect.arrayContaining(["Vegas · PV1", "Vegas · PV2", "Cosiflor C3 · VS2", "Rippo · R4"]));
    expect(m.systems.some((s) => s.key === "16-55-160-0")).toBe(false);
  });

  it("numbers optional, case free; a named system wins; a code in brackets is found (Dextera)", () => {
    expect(matchBlind(ROWS, "plise", "SIMPLE 162 CHARCOAL").colours.map((c) => c.text)).toEqual(["SIMPLE 162 charcoal"]);
    expect(matchBlind(ROWS, "plise", "simple charcoal Vegas PV2").chosen).toMatchObject({ key: "16-34-62-0" });
    const d = matchBlind(ROWS, "rullo", "250MC5401");
    expect(d.chosen?.supplier).toBe("dextera");
    expect(matchBlind(ROWS, "zebra", "Ikaria concrete").chosen).toMatchObject({ supplier: "dextera" });
  });

  it("an unknown fabric → not found; no fabric → asked", () => {
    expect(matchBlind(ROWS, "plise", "Zzyzx 999").status).toBe("not_found");
    expect(matchBlind(ROWS, "plise", "").status).toBe("no_fabric");
  });
});

describe("смета №433 end to end (pure): a priced supplier blind line per window", () => {
  it("per window exactly one ZALUZI.LV «Штора плиссе» line, colour SIMPLE 162 charcoal, priced × 1.21 × 2, montage per blind", async () => {
    const { doc, input } = await fill(applyBlindRequests(T433, AI433));
    expect(asked.map((a) => [a.key, a.w, a.h])).toEqual([["16-34-61-0", 0.708, 1.828], ["16-34-61-0", 0.81, 1.93]]);
    // never priced without the colour
    for (const a of asked) expect(Object.values(a.choices)).toContain("1568");
    expect(doc.positions.length).toBe(2);
    for (const p of doc.positions) {
      expect(p.blocks).toEqual([]);
      expect(p.extras.length).toBe(1);
      const e = p.extras[0];
      expect(e.name).toBe("Plisētas žalūzijas");
      expect(e.variant).toBe("Vegas · PV1, SIMPLE 162 charcoal");
      expect(e.price).toBe(9966); // 41.18 × 1.21 × 2 = 99.66
      expect(e.cost).toBe(4118);
      expect(e.supplier).toMatchObject({ supplier: "zaluzi", product: "16-34-61-0", title: "Штора плиссе · Vegas · PV1", source: "live", purchase: 4118, choiceText: "SIMPLE 162 charcoal" });
      expect(e.supplier!.fx).toMatchObject({ t: "{p} × {v} × {m}", v: { p: 41.18, v: 1.21, m: 2 } });
      expect(e.rail).toBe(false);
      expect(p.productType).toBe("Žalūzijas");
      expect(p.montage).toMatchObject({ kind: "blinds", price: 3000 });
      const keys = p.smart!.assumptions.map((a) => a.key);
      expect(keys).toEqual(expect.arrayContaining(["blind_colour", "blind_system"]));
      for (const k of CURTAIN_ASKS) expect(keys).not.toContain(k);
      const colour = p.smart!.assumptions.find((a) => a.key === "blind_colour")!;
      expect(colour.text).toContain("SIMPLE PEARL 262 charcoal");
      expect(colour.options!.map((o) => o.label)).toEqual(["SIMPLE 162 charcoal", "SIMPLE PEARL 262 charcoal"]);
      const sys = p.smart!.assumptions.find((a) => a.key === "blind_system")!;
      expect(sys.text).toMatch(/^Система: взята ZALUZI\.LV Vegas · PV1\. Или /);
    }
    expect((input.positions[0].items[0] as BlindItem).match?.status).toBe("ok");
  });

  it("the same from the simple parser", async () => {
    const { doc } = await fill(roughParse(T433));
    expect(doc.positions.map((p) => p.extras.map((e) => [e.supplier?.product, e.price]))).toEqual([[["16-34-61-0", 9966]], [["16-34-61-0", 9966]]]);
  });

  it("«Подобрать строки» keeps the supplier line; a system chip re-prices it on that system with the same colour", async () => {
    const { doc } = await fill(applyBlindRequests(T433, AI433));
    const p = doc.positions[0];
    const same = refillPosition(p, smartPositionOf(p), RULES, CATALOG, true).position;
    expect(same.extras.map((e) => [e.supplier?.product, e.price, e.variant])).toEqual([["16-34-61-0", 9966, "Vegas · PV1, SIMPLE 162 charcoal"]]);
    expect(same.blocks).toEqual([]);
    // the chip «Vegas PV2»
    const input = applyChoice(smartPositionOf(p), { key: "blind_system", item: 0 }, "zaluzi:16-34-62-0");
    await resolveBlinds([input], { rules: RULES, rows: ROWS, priceFn: PRICE });
    const np = refillPosition(p, input, RULES, CATALOG, true).position;
    expect(np.extras.map((e) => [e.supplier?.product, e.price, e.supplier?.choiceText])).toEqual([["16-34-62-0", 14951, "SIMPLE 162 charcoal"]]);
    // the colour chip «SIMPLE PEARL 262 charcoal» keeps the system
    const c = p.smart!.assumptions.find((a) => a.key === "blind_colour")!.options![1];
    const input2 = applyChoice(smartPositionOf(np), { key: "blind_colour", item: 0 }, c.value);
    await resolveBlinds([input2], { rules: RULES, rows: ROWS, priceFn: PRICE });
    const np2 = refillPosition(np, input2, RULES, CATALOG, true).position;
    expect(np2.extras.map((e) => [e.supplier?.product, e.supplier?.choiceText])).toEqual([["16-34-62-0", "SIMPLE PEARL 262 charcoal"]]);
    expect(np2.smart!.assumptions.map((a) => a.key)).not.toContain("blind_colour");
  });

  it("a blind changed by hand in the dialog is what a refill keeps", async () => {
    const { doc } = await fill(applyBlindRequests(T433, AI433));
    const p = structuredClone(doc.positions[0]);
    p.extras[0].supplier = { ...p.extras[0].supplier!, product: "16-187-24-0", title: "Штора плиссе · Cosiflor C3 · VS2" };
    p.extras[0].price = 20000;
    const np = refillPosition(p, smartPositionOf(p), RULES, CATALOG, true).position;
    expect(np.extras.map((e) => [e.supplier?.product, e.price])).toEqual([["16-187-24-0", 20000]]);
    expect(np.smart!.assumptions.map((a) => a.key)).not.toContain("blind_system");
  });
});

describe("more phrasings, RU / LV", () => {
  const out = (text: string, w = 1.2, h = 1.6): EstimateParseOutput => {
    const o = roughParse(`${text}\n${w}×${h}`);
    return o;
  };
  it("«рулонные жалюзи Munchen 0301 grey» → a cassette / roller line from the catalog with that colour", async () => {
    const { doc } = await fill(out("рулонные жалюзи Munchen 0301 grey"));
    const e = doc.positions[0].extras[0];
    expect(e.supplier?.choiceText).toBe("MUNCHEN 0301 grey");
    expect(e.price).toBeGreaterThan(0);
    expect(doc.positions[0].blocks).toEqual([]);
  });
  it("«plisē žalūzijas, audums Eris 101» → ZALUZI.LV Vegas PV1, Eris 101 vanilla", async () => {
    const { doc } = await fill(out("plisē žalūzijas, audums Eris 101"));
    expect(doc.positions[0].extras[0].supplier).toMatchObject({ product: "16-34-61-0", choiceText: "Eris 101 vanilla" });
  });
  it("«жалюзи день-ночь Ikaria concrete» → a D/N line", async () => {
    const { doc } = await fill(out("жалюзи день-ночь Ikaria concrete"));
    const e = doc.positions[0].extras[0];
    expect(e.name).toBe("D/N žalūzija");
    expect(e.supplier?.choiceText).toMatch(/IKARIA CONCRETE/i);
  });
  it("a blind with an unknown fabric → a question, the line «needs price», never a curtain", async () => {
    const { doc } = await fill(out("жалюзи плиссе, ткань Zzyzx 999"));
    const p = doc.positions[0];
    expect(p.blocks).toEqual([]);
    expect(p.extras.length).toBe(1);
    expect(p.extras[0].supplier ?? null).toBeNull();
    expect(p.extras[0].needs).toBe("price");
    const a = p.smart!.assumptions.find((x) => x.key === "blind_fabric")!;
    expect(a.text).toContain("Zzyzx 999");
    for (const k of CURTAIN_ASKS) expect(p.smart!.assumptions.map((x) => x.key)).not.toContain(k);
  });
  it("a blind without a fabric → asked which; never priced without a colour", async () => {
    const { doc } = await fill(out("жалюзи плиссе"));
    expect(asked).toEqual([]);
    expect(doc.positions[0].smart!.assumptions.map((a) => a.key)).toContain("blind_fabric");
  });
});
