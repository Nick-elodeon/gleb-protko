/**
 * Smart estimate model (src/lib/estimates/smart): spoken / typed facts per window → the lines of Tame.xlsx with the same numbers.
 * Reference: sheet «Tāme (424)» (07.12.2026), group «Guļamistaba» rows 64–107; other rules from office/smety/F-model.md.
 * Pure: no DB.
 */
import { describe, it, expect } from "vitest";
import { suggestLines, romanMechanism, zoneOf, blindHint, ceilStep, familyOf, lookup, priceBook, DEFAULT_SMART_RULES, SmartRules, SMART_CATALOG_SEED, smartRulesOf, type SmartInput } from "@/lib/estimates/smart";
import { calcEstimate } from "@/lib/estimates/calc";
import { DEFAULT_RULES } from "@/lib/estimates/rules";
import { newDoc } from "@/lib/estimates/blank";
import seed from "@/lib/estimates/seed-catalog.json";
import type { CatalogItem } from "@/lib/estimates/types";

const CATALOG: CatalogItem[] = (seed as { items: Omit<CatalogItem, "id">[] }).items.map((x, i) => ({ id: String(i), ...x }) as CatalogItem);

/** «спальня, окно 3.38 × 2.49, тюль Yildiz 102 одним полотном, Blek 24 col 12 пара 1:1.5, двойной карниз KS белый (7 кронштейнов), две плиссе 123 и 111 €, монтаж +50» */
const sheet424 = (): SmartInput => ({
  positions: [{
    title: "Guļamistaba", windows: 2, multiply: false,
    openings: [{ width: 3.38, height: 2.49 }, { width: 0.81, height: 1.93 }, { width: 0.71, height: 1.83 }],
    items: [
      { type: "curtain", fabric: "Yildiz 102", ratio: 2, panels: 1, openings: [0], workFrom: "fabric" },
      { type: "curtain", fabric: "Blek 24 col 12", ratio: 1.5, panels: 2, openings: [0], workFrom: "fabric" },
      { type: "cornice", profile: "KS balts", openings: [0], brackets: { qty: 7 } },
      { type: "blind", blind: "plise", veids: "Sona Bo graphite", openings: [1], price: 12300 },
      { type: "blind", blind: "plise", veids: "Sona Bo graphite", openings: [2], price: 11100 },
    ],
    montage: { price: 15816 },
  }],
});

describe("smart estimate: sheet 424", () => {
  it("reproduces every line of «Guļamistaba» and the group total K65 = 1121.644 €", () => {
    const r = suggestLines(sheet424(), CATALOG);
    const p = r.positions[0];
    const rows = p.lines.map((l) => [l.name, l.veids, l.qty, l.price, l.sum]);
    expect(rows).toEqual([
      ["Audums", "Yildiz 102", 7, 1600, 11200], // H73 =D83*2+0.24
      ["Darbs", "", 18.98, 300, 5694], // H74 =(D84*2)+(H73*2)
      ["Lenta", "1:2", 7.1, 250, 1775], // H75 =H73+0.1
      ["Furnitūra", "", 50.7, 6, 304], // H76 =D83*15
      ["Audums", "Blek 24 col 12", 5.4, 5200, 28080], // H81 =D83*1.5+0.33
      ["Darbs", "", 26.16, 350, 9156], // H82 =(D84*4)+(H81*3)
      ["Lenta", "1:1.5", 5.5, 250, 1375],
      ["Furnitūra", "", 50.7, 6, 304],
      ["Sliedes", "KS, balts", 6.76, 2000, 13520], // H90 =D83*2
      ["Kronšteini", "10cm, balts", 7, 220, 1540],
      ["Plisētas žalūzijas", "Sona Bo graphite", 1, 12300, 12300],
      ["Plisētas žalūzijas", "Sona Bo graphite", 1, 11100, 11100],
    ]);
    expect(p.total).toBe(112164); // K65 1121.644 → 1121.64
    expect(r.positions[0].lines[0].why).toContain("7 м");
  });

  it("montage from the rule: rails 6.76 m × 16 € + blinds × 30 € (sheet wrote +50 = 2 × 25: the 25 € option)", () => {
    const inp = sheet424();
    delete inp.positions[0].montage;
    expect(suggestLines(inp, CATALOG).positions[0].montage?.sum).toBe(10816 + 6000);
    inp.positions[0].montage = { perBlindEur: 25 };
    expect(suggestLines(inp, CATALOG).positions[0].montage?.sum).toBe(15816); // H107 =H90*16+50
  });

  it("the editor document reproduces the same sums through calcEstimate", () => {
    const r = suggestLines(sheet424(), CATALOG);
    const doc = newDoc();
    doc.positions = r.doc.positions;
    doc.delivery = { mode: "client", zone: "riga", price: null, place: "" };
    const c = calcEstimate(doc, DEFAULT_RULES, CATALOG);
    expect(c.positions[0].total).toBe(r.positions[0].total);
    expect(Object.keys(r.doc.why).length).toBeGreaterThan(8);
  });
});

describe("smart estimate: rules", () => {
  it("tulle width cut: ceil to 0.1 of W×k + 0.18 per window; tape +0.1 per window; hooks W×15", () => {
    const r = suggestLines({ positions: [{ openings: [{ width: 2.4, height: 2.6 }], items: [{ type: "curtain", fabric: "Yildiz 102", panels: 1 }] }] }, CATALOG);
    const [a, w, t, h] = r.positions[0].lines;
    expect(a.qty).toBe(5); // 4.8 + 0.18 = 4.98 → 5.0
    expect(t.qty).toBe(5.1);
    expect(w.qty).toBe(15.4); // 2.6×2 + 5.1×2
    expect(h.qty).toBe(36);
  });

  it("several windows in one line: allowance and tape add per window", () => {
    const r = suggestLines({ positions: [{ openings: [{ width: 1.5, height: 2.5 }, { width: 1.2, height: 2.5 }], items: [{ type: "curtain", fabric: "Peri Tull", panels: 1 }] }] }, CATALOG);
    const [a, , t] = r.positions[0].lines;
    expect(a.qty).toBe(5.8); // (1.5+1.2)×2 + 0.36 = 5.76 → 5.8
    expect(t.qty).toBe(6);
    expect(a.discountPct).toBe(50); // Peri Tull 15 € with the steady 50 %
    expect(a.price).toBe(1500);
  });

  it("dense heavy fabric: allowance 0.26 (Blek 3.38×1.5 → 5.4), pair = 4 edges, 3 passes", () => {
    const r = suggestLines({ positions: [{ openings: [{ width: 3.38, height: 2.49 }], items: [{ type: "curtain", fabric: "Blek 24", ratio: 1.5, panels: 2 }] }] }, CATALOG);
    expect(r.positions[0].lines.map((l) => l.qty)).toEqual([5.4, 26.46, 5.5, 50.7]);
  });

  it("velvet MV is cut in drops of 1.40: (H + 0.2) × n, tape n × 1.4, sewing H × 4⌈n/2⌉ + tape × 3", () => {
    const r = suggestLines({ positions: [{ openings: [{ width: 2.69, height: 2.69 }], items: [{ type: "curtain", fabric: "MV 2200", ratio: 2, panels: 2 }] }] }, CATALOG);
    const [a, w, t] = r.positions[0].lines;
    expect(a.qty).toBe(11.56); // Tāme (418) H36 =(D42+0.2)*4
    expect(t.qty).toBe(5.6);
    expect(w.qty).toBe(rqf(2.69 * 8 + 5.6 * 3));
  });

  it("a curtain taller than the roll is cut in drops (Blek above 2.9 m)", () => {
    const r = suggestLines({ positions: [{ openings: [{ width: 2.5, height: 3.0 }], items: [{ type: "curtain", fabric: "Blek 43", ratio: 2, panels: 2 }] }] }, CATALOG);
    expect(r.positions[0].lines[0].why).toMatch(/полотнами/);
    expect(r.positions[0].lines[0].qty).toBe(6.4); // (3.0 + 0.2) × 2
  });

  it("roman blind: fabric ceil0.05(W + 0.33), sewing W×H m² per blind, mechanism ceil(Tkalns cell × 2.42)", () => {
    const r = suggestLines({ positions: [{ openings: [{ width: 0.93, height: 1.55 }, { width: 1.78, height: 1.55 }], items: [{ type: "roman", fabric: "Blek 43 col 04", sewingRate: 2850 }] }] }, CATALOG);
    const l = r.positions[0].lines;
    expect(l[0].qty).toBe(3.4); // 0.93+1.78+0.66 = 3.37 → 3.40
    expect(l.filter((x) => x.kind === "roman_work").map((x) => x.qty)).toEqual([1.4415, 2.759]);
    expect(l.filter((x) => x.kind === "mechanism").map((x) => x.price)).toEqual([6800, 9900]); // Tāme (415) F45 68, F47 99
    expect(r.positions[0].montage?.sum).toBe(6000); // 2 × 30
  });

  it("roman mechanism matrix lookups", () => {
    expect(romanMechanism(1.64, 2.25)?.price).toBe(10400); // Tāme (355) F47
    expect(romanMechanism(2.41, 2.34)?.price).toBe(12900); // 2.41 billed as 240
    expect(romanMechanism(3.2, 2.0)).toBeNull();
  });

  it("blinds without a price: €/m² hint marked «needs price»; with a price: as typed", () => {
    const h = blindHint("kasete", 0.7, 1.24);
    expect(h.price).toBe(5000); // minimum 50 €
    const r = suggestLines({ positions: [{ openings: [{ width: 0.7, height: 1.24 }], items: [{ type: "blind", blind: "kasete" }] }] }, CATALOG);
    expect(r.positions[0].lines[0].needs).toBe("price");
    expect(r.positions[0].montage?.sum).toBe(3000);
  });

  it("delivery zones: Rīga 20, Jūrmala / Mārupe / Pierīga / Ikšķile / Piņķi 30, other manual", () => {
    expect(zoneOf("Stelpes iela 2, Rīga")).toBe("riga");
    expect(zoneOf("Юрмала")).toBe("near");
    expect(zoneOf("Pierīga")).toBe("near");
    expect(zoneOf("Piņķi")).toBe("near");
    expect(zoneOf("Sigulda")).toBe("manual");
    const r = suggestLines({ positions: [], delivery: { place: "Jūrmala" } }, CATALOG);
    expect(r.delivery?.sum).toBe(3000);
    const m = suggestLines({ positions: [], delivery: { place: "Aizkraukle" } }, CATALOG);
    expect(m.delivery?.needs).toBe("price");
  });

  it("totals: windows multiply, order discount, VAT inside 21/121", () => {
    const r = suggestLines({
      positions: [{ windows: 3, openings: [{ width: 1, height: 1 }], items: [{ type: "extra", name: "X", qty: 1, price: 10000 }] }],
      delivery: { zone: "riga" }, orderDiscountPct: 10,
    }, CATALOG);
    expect(r.totals.positions).toBe(30000);
    expect(r.totals.gross).toBe(32000);
    expect(r.totals.orderDiscount).toBe(3200);
    expect(r.totals.total).toBe(28800);
    expect(r.totals.vat).toBe(Math.round((28800 * 21) / 121));
  });

  it("human choices not said become assumptions with options", () => {
    const r = suggestLines({ positions: [{ openings: [{ width: 2.4, height: 2.6 }], items: [{ type: "curtain", fabric: "Blek 24" }] }] }, CATALOG);
    const keys = r.assumptions.map((a) => a.key);
    expect(keys).toContain("ratio");
    expect(keys).toContain("panels");
    expect(keys).toContain("montage_curtains");
  });

  it("helpers", () => {
    expect(ceilStep(6.76 + 0.18, 0.1)).toBe(7);
    expect(ceilStep(7.0000000001, 0.1)).toBe(7);
    expect(familyOf("Blek 24 col 12")?.key).toBe("blek");
    expect(familyOf("MV 2283")?.role).toBe("velvet");
    expect(lookup(CATALOG, ["fabric"], "Blek 24 col 12")?.item.name).toBe("Blek 24");
  });
});

describe("smart estimate: prices from the catalog, coefficients from rules.smart", () => {
  const one = (): SmartInput => ({ positions: [{ openings: [{ width: 3.38, height: 2.49 }], items: [
    { type: "curtain", fabric: "Blek 24", ratio: 1.5, panels: 2 },
    { type: "cornice", profile: "KS balts", brackets: { qty: 7 } },
  ] }], delivery: { place: "Jūrmala" } });
  const withPrice = (code: string, price: number): CatalogItem[] => [...CATALOG.filter((c) => c.code !== code), { id: code, kind: "service", code, name: code, unit: "m", price, cost: null, data: {} }];

  it("the owner's price editor changes the suggestion: sewing rate, rail, montage, delivery, fabric", () => {
    const base = suggestLines(one(), CATALOG);
    expect(base.positions[0].lines.find((l) => l.kind === "work")?.price).toBe(350);
    expect(base.delivery?.sum).toBe(3000);
    const r = suggestLines(one(), withPrice("work:dense", 360));
    expect(r.positions[0].lines.find((l) => l.kind === "work")?.price).toBe(360);
    expect(suggestLines(one(), withPrice("rail:ks_white", 2100)).positions[0].lines.find((l) => l.kind === "rail")?.price).toBe(2100);
    expect(suggestLines(one(), withPrice("montage:rail_m", 1800)).positions[0].montage?.sum).toBe(Math.round(3.38 * 1800)); // one curtain → one rail
    expect(suggestLines(one(), withPrice("delivery:near", 3500)).delivery?.sum).toBe(3500);
    const fab = CATALOG.map((c) => (c.name === "Blek 24" ? { ...c, price: 5400 } : c));
    expect(suggestLines(one(), fab).positions[0].lines[0].price).toBe(5400);
  });

  it("host rules are the fallback when the catalog lacks a code; unknown fabric → needs price", () => {
    const r = suggestLines(one(), [], { kinds: { blackout: { workPrice: 333 } }, delivery: [{ key: "near", price: 2900 }] });
    expect(r.positions[0].lines.find((l) => l.kind === "work")?.price).toBe(333);
    expect(r.delivery?.sum).toBe(2900);
    expect(r.positions[0].lines[0].needs).toBe("price"); // no fabric in an empty catalog
  });

  it("roman mechanism matrix is read from the catalog item roman_mech (purchase × tkalnsMarkup)", () => {
    const book = priceBook(CATALOG, { tkalnsMarkup: 2.42 });
    expect(book.roman.widths[0]).toBe(80);
    expect(romanMechanism(0.93, 1.55, null, book)?.price).toBe(6800);
    expect(romanMechanism(0.93, 1.55, null, priceBook(CATALOG, { tkalnsMarkup: 2.541 }))?.price).toBe(7100); // the «+5 %» period
  });

  it("rules.smart: stored coefficients replace the defaults, invalid parts fall back", () => {
    expect(SmartRules.safeParse(DEFAULT_SMART_RULES).success).toBe(true);
    expect(SmartRules.safeParse(JSON.parse(JSON.stringify(DEFAULT_SMART_RULES))).success).toBe(true);
    const r = suggestLines(one(), CATALOG, { smart: { allowance: { light: 0.18, dense: 0.4 } } });
    expect(r.positions[0].lines[0].qty).toBe(5.5); // 5.07 + 0.4 = 5.47 → 5.5
    expect(smartRulesOf({ allowance: "x", hooksPerM: 12 }).hooksPerM).toBe(12);
    expect(smartRulesOf({ allowance: "x" }).allowance).toEqual(DEFAULT_SMART_RULES.allowance);
  });

  it("owner decisions: dense 1:2 when not said, tulle one panel, Peri −50 % as a line discount", () => {
    const r = suggestLines({ positions: [{ openings: [{ width: 2, height: 2.5 }], items: [{ type: "curtain", fabric: "Blek 24" }, { type: "curtain", fabric: "Peri Tull" }] }] }, CATALOG);
    const [blek, , blekTape, , peri, periWork] = r.positions[0].lines;
    expect(blek.qty).toBe(4.3); // 2 × 2 + 0.26 = 4.26 → 4.3
    expect(blekTape.veids).toBe("1:2");
    expect(peri.discountPct).toBe(50);
    expect(periWork.qty).toBe(rqf(2.5 * 2 + 4.3 * 2)); // one panel: 2 edges; Peri 4.2 m + 0.1 tape
  });

  it("seed of smart catalog codes is unique", () => {
    expect(new Set(SMART_CATALOG_SEED.map((x) => x.code)).size).toBe(SMART_CATALOG_SEED.length);
  });
});

function rqf(x: number) { return Math.round(x * 1e6) / 1e6; }
