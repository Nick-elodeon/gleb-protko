/**
 * Smart estimate model (src/lib/estimates/smart): spoken / typed facts per window → the lines of Tame.xlsx with the same numbers.
 * Reference: sheet «Tāme (424)» (07.12.2026), group «Guļamistaba» rows 64–107; other rules from office/smety/F-model.md.
 * Pure: no DB.
 */
import { describe, it, expect } from "vitest";
import { suggestLines, romanMechanism, zoneOf, blindHint, ceilStep, familyOf, lookup, priceBook, DEFAULT_SMART_RULES, SmartRules, SMART_CATALOG_SEED, smartRulesOf, type SmartInput } from "@/lib/estimates/smart";
import { calcEstimate } from "@/lib/estimates/calc";
import { evalFormula, renderFx } from "@/lib/estimates/formula";
import { DEFAULT_RULES } from "@/lib/estimates/rules";
import { newDoc } from "@/lib/estimates/blank";
import seed from "@/lib/estimates/seed-catalog.json";
import type { CatalogItem } from "@/lib/estimates/types";
import { applyChoice } from "@/lib/estimates/fill";
import type { SmartPosition } from "@/lib/estimates/smart";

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
      ["Furnitūra", "", 51, 6, 306], // H76 =D83*15 = 50.7 → whole hooks (owner 15.12: «как ты поставишь 0.7 крючка?»)
      ["Audums", "Blek 24 col 12", 5.4, 5200, 28080], // H81 =D83*1.5+0.33
      ["Darbs", "", 26.16, 350, 9156], // H82 =(D84*4)+(H81*3)
      ["Lenta", "1:1.5", 5.5, 250, 1375],
      ["Furnitūra", "", 52, 6, 312], // a pair: 2 × ⌈1.69 × 15⌉ = 2 × 26
      ["Sliedes", "KS, balts", 6.76, 2000, 13520], // H90 =D83*2
      ["Kronšteini", "10cm, balts", 7, 220, 1540],
      ["Plisētas žalūzijas", "Sona Bo graphite", 1, 12300, 12300],
      ["Plisētas žalūzijas", "Sona Bo graphite", 1, 11100, 11100],
    ]);
    expect(p.total).toBe(112164 + 2 + 8); // K65 1121.644 + whole hooks (51 and 2 × 26 instead of 50.7 twice)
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
    expect(r.positions[0].lines.map((l) => l.qty)).toEqual([5.4, 26.46, 5.5, 52]); // hooks: 2 × ⌈1.69 × 15⌉
  });

  it("velvet MV is cut in drops of 1.40: (H + 0.2) × n, tape n × 1.4, sewing H × 4⌈n/2⌉ + tape × 3", () => {
    const r = suggestLines({ positions: [{ openings: [{ width: 2.69, height: 2.69 }], items: [{ type: "curtain", fabric: "MV 2200", ratio: 2, panels: 2 }] }] }, CATALOG);
    const [a, w, t] = r.positions[0].lines;
    expect(a.qty).toBe(11.56); // Tāme (418) H36 =(D42+0.2)*4
    expect(t.qty).toBe(5.6);
    expect(w.qty).toBe(rqf(2.69 * 8 + 5.6 * 3));
  });

  it("MV pair on the narrow roll: whole drops per panel — sheet Tāme (427): 3.79 × 1.7 → 6 drops, 2.98 × 1.7 → 4, 10 in all, edges 20", () => {
    const pos = (w: number) => suggestLines({ positions: [{ openings: [{ width: w, height: 2.79 }], items: [{ type: "curtain", fabric: "MV 2282", ratio: 1.7, panels: 2 }] }] }, CATALOG).positions[0].lines;
    const a = pos(3.79), b = pos(2.98);
    expect(a[0].fx!.v.n).toBe(6); expect(b[0].fx!.v.n).toBe(4);
    expect(a[2].qty / 1.4 + b[2].qty / 1.4).toBeCloseTo(10, 5); // tape = drops × 1.4
    expect(a[1].fx!.v.e + b[1].fx!.v.e).toBe(20); // sewing edges: 4 × ⌈n/2⌉
    // one panel: whole count as before; a pair on a wide roll is unchanged
    expect(suggestLines({ positions: [{ openings: [{ width: 3.79, height: 2.79 }], items: [{ type: "curtain", fabric: "MV 2282", ratio: 1.7, panels: 1 }] }] }, CATALOG).positions[0].lines[0].fx!.v.n).toBe(Math.ceil(3.79 * 1.7 / 1.4 - 0.2 - 1e-9));
  });

  it("a curtain taller than the roll is cut in drops (Blek above 2.9 m)", () => {
    const r = suggestLines({ positions: [{ openings: [{ width: 2.5, height: 3.0 }], items: [{ type: "curtain", fabric: "Blek 43", ratio: 2, panels: 2 }] }] }, CATALOG);
    expect(r.positions[0].lines[0].why).toMatch(/полотнами/);
    expect(r.positions[0].lines[0].qty).toBe(6.4); // (3.0 + 0.2) × 2
  });

  it("roman blind: fabric ceil0.05(W + 0.32), sewing W×H m² per blind, mechanism ceil(Tkalns cell × 2.42)", () => {
    const r = suggestLines({ positions: [{ openings: [{ width: 0.93, height: 1.55 }, { width: 1.78, height: 1.55 }], items: [{ type: "roman", fabric: "Blek 43 col 04", sewingRate: 2850 }] }] }, CATALOG);
    const l = r.positions[0].lines;
    expect(l[0].qty).toBe(3.35); // 0.93+1.78+0.64 = 3.35 (Tāme (415) H28 uses +0.32 too)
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

// ------------------------------------------------------------------ property: suggestion == saved document (H2)

/** Small deterministic PRNG (mulberry32). */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const FABRICS = ["Yildiz 102", "Peri Tull", "Vual ekru", "Blek 24 col 12", "Blek 43 col 04", "Deko BO", "MV 2283", "Gerster 11746 23", "Dessi 12", "Nezināms audums", "klienta"];
function randomInput(r: () => number): SmartInput {
  const pick = <T,>(a: readonly T[]) => a[Math.floor(r() * a.length)];
  const size = (lo: number, hi: number) => Math.round((lo + r() * (hi - lo)) * 100) / 100;
  const positions: SmartInput["positions"] = [];
  for (let p = 0, np = 1 + Math.floor(r() * 3); p < np; p++) {
    const openings = Array.from({ length: 1 + Math.floor(r() * 3) }, () => ({ width: size(0.5, 4.6), height: size(1.2, 3.5) }));
    const idx = () => { const all = openings.map((_, i) => i); return r() < 0.5 ? undefined : all.filter(() => r() < 0.6).concat(r() < 0.2 ? [0, 0] : []); };
    const items: SmartInput["positions"][number]["items"] = [];
    for (let i = 0, ni = 1 + Math.floor(r() * 5); i < ni; i++) {
      const t = r();
      if (t < 0.4) items.push({ type: "curtain", fabric: pick(FABRICS), ratio: r() < 0.5 ? pick([1.5, 1.85, 2, 2.5]) : undefined, panels: r() < 0.7 ? pick([1, 2] as const) : undefined, openings: idx(), lining: r() < 0.15 ? (r() < 0.5 ? true : "Angelo A60") : undefined, discountPct: r() < 0.1 ? pick([10, 15]) : undefined });
      else if (t < 0.6) items.push({ type: "roman", fabric: pick(FABRICS), openings: idx(), lining: r() < 0.2 ? true : undefined, chain: r() < 0.1 ? "gold" : null });
      else if (t < 0.75) items.push({ type: "cornice", profile: pick(["KS balts", "KS melns", "CRS 28", "Cabin", "U"]), rows: r() < 0.5 ? undefined : pick([1, 2] as const), openings: idx(), runners: r() < 0.3, bends: r() < 0.2 ? 2 : undefined });
      else if (t < 0.9) items.push({ type: "blind", blind: pick(["koka", "plise", "kasete", "rullo"] as const), openings: idx(), price: r() < 0.5 ? Math.round(r() * 30000) : undefined, discountPct: r() < 0.2 ? 10 : undefined });
      else items.push({ type: "extra", name: "Atsējs", qty: 1 + Math.floor(r() * 3), price: Math.round(r() * 5000) });
    }
    positions.push({ windows: 1 + Math.floor(r() * 3), multiply: r() < 0.7, openings, items, montage: r() < 0.2 ? { addEur: 25 } : r() < 0.1 ? { existingCornice: true } : undefined });
  }
  return { positions, montage: r() < 0.85 };
}

describe("property: suggestLines == calcEstimate(toDoc(...)) on random inputs", () => {
  it("4000 random estimates: every position total and every line sum agree to the cent", () => {
    const r = rng(20261208);
    let romansTwoPlus = 0;
    for (let n = 0; n < 4000; n++) {
      const input = randomInput(r);
      const s = suggestLines(input, CATALOG);
      const doc = newDoc();
      doc.positions = s.doc.positions;
      doc.delivery = { mode: "client", zone: "riga", price: null, place: "" };
      const c = calcEstimate(doc, DEFAULT_RULES, CATALOG);
      s.positions.forEach((p, i) => {
        const linesSum = p.lines.reduce((a, l) => a + l.sum, 0) + (p.montage?.sum ?? 0);
        expect(p.subtotal).toBe(linesSum);
        if (c.positions[i].total !== p.total) throw new Error(`case ${n} position ${i}: suggestion ${p.total} vs document ${c.positions[i].total}\n${JSON.stringify(input.positions[i])}`);
        if (p.lines.filter((l) => l.kind === "roman_work").length >= 2) romansTwoPlus++;
      });
      expect(c.positionsTotal).toBe(s.totals.positions);
    }
    expect(romansTwoPlus).toBeGreaterThan(100); // the H2 case is really exercised
  });

  it("every suggested formula evaluates to its number (4000 random estimates, all line kinds)", () => {
    const r = rng(20261209);
    const kinds = new Set<string>();
    for (let n = 0; n < 4000; n++) {
      // every other one with «Кронштейны отдельной строкой: да» («Правила»), so the brackets row is exercised too
      const s = suggestLines(randomInput(r), CATALOG, n % 2 ? { smart: { ...DEFAULT_SMART_RULES, bracketsLine: true } } : {});
      for (const p of s.positions) {
        for (const l of [...p.lines, ...(p.montage ? [p.montage] : [])]) {
          if (!l.fx) continue;
          kinds.add(l.kind);
          const got = evalFormula(renderFx(l.fx));
          const want = l.fx.unit === "eur" ? l.price / 100 : l.qty;
          if (Math.abs(got - want) > 1e-6) throw new Error(`case ${n} ${l.kind}: ${renderFx(l.fx)} = ${got}, line has ${want}`);
        }
      }
    }
    for (const k of ["fabric", "tape", "work", "hooks", "roman_fabric", "roman_work", "rail", "bracket", "montage"]) expect(kinds.has(k), k).toBe(true);
  });

  it("two roman blinds of one fabric keep both sewing lines in the document (review H2)", () => {
    const s = suggestLines({ positions: [{ openings: [{ width: 2.0, height: 2.6 }, { width: 0.9, height: 1.4 }], items: [{ type: "roman", fabric: "Dessi 12", sewingRate: 3000 }] }] }, CATALOG);
    const doc = newDoc();
    doc.positions = s.doc.positions;
    doc.delivery = { mode: "client", zone: "riga", price: null, place: "" };
    expect(calcEstimate(doc, DEFAULT_RULES, CATALOG).positions[0].total).toBe(s.positions[0].total);
    expect(s.positions[0].lines.filter((l) => l.kind === "roman_work").map((l) => l.qty)).toEqual([5.2, 1.26]);
  });
});

describe("delivery place in any case / declension (review M4)", () => {
  it.each([
    ["доставка в юрмалу", "near"], ["Jūrmalā", "near"], ["jurmala", "near"], ["ЮРМАЛА", "near"], ["в Юрмале", "near"],
    ["Mārupe", "near"], ["Марупе", "near"], ["Mārupē", "near"], ["Pierīga", "near"], ["Пиерига", "near"], ["по Пиериге", "near"],
    ["Ikšķile", "near"], ["Икшкиле", "near"], ["Piņķi", "near"], ["Rīga", "riga"], ["в риге", "riga"], ["Rīgā", "riga"], ["Рижский район", "riga"],
    ["Sigulda", "manual"], ["клиент заберёт сам", "none"], ["самовывоз", "none"],
  ])("%s → %s", (place, zone) => {
    expect(zoneOf(place)).toBe(zone);
  });

  it("a sentence: the place is found inside, lower case", () => {
    const r = suggestLines({ positions: [], delivery: { place: "доставка в юрмалу пожалуйста" } }, CATALOG);
    expect(r.delivery?.sum).toBe(3000);
  });

  it("no place named → Rīga 20 € with a question, never silently", () => {
    const r = suggestLines({ positions: [], delivery: {} }, CATALOG);
    expect(r.delivery?.sum).toBe(2000);
    expect(r.assumptions.map((a) => a.key)).toContain("delivery_zone");
  });

  it("tulle why for two panels / drops names the real edge count (review L7)", () => {
    const pair = suggestLines({ positions: [{ openings: [{ width: 3, height: 2.5 }], items: [{ type: "curtain", fabric: "Yildiz 102", panels: 2 }] }] }, CATALOG).positions[0].lines[1];
    expect(pair.why).toMatch(/пара на окно: 4 края × 1 = 4/);
    const drops = suggestLines({ positions: [{ openings: [{ width: 3, height: 3.4 }], items: [{ type: "curtain", fabric: "Yildiz 102", panels: 1 }] }] }, CATALOG).positions[0].lines[1];
    expect(drops.why).toMatch(/полотна по высоте/);
    expect(drops.why).not.toMatch(/одно полотно/);
  });
});

describe("montage question: a new cornice from us", () => {
  const pos = (): SmartPosition => ({ openings: [{ width: 3.78, height: 2.6 }], items: [{ type: "curtain", fabric: "Blek 24" }, { type: "curtain", fabric: "Blek 24" }] });
  it("offers existing / catalog rails / none", () => {
    const r = suggestLines({ positions: [pos()] }, CATALOG);
    const a = r.assumptions.find((x) => x.key === "montage_curtains")!;
    const v = a.options!.map((o) => o.value);
    expect(v).toContain("existing"); expect(v).toContain("none");
    expect(v).toContain("new:ks_black:2"); expect(v).toContain("new:ks_white:2");
  });
  it("choosing KS melns × 2 rows adds rail, black brackets (when «Кронштейны отдельной строкой: да»), montage", () => {
    const r = suggestLines({ positions: [applyChoice(pos(), { key: "montage_curtains" }, "new:ks_black:2")] }, CATALOG, { smart: { ...DEFAULT_SMART_RULES, bracketsLine: true } });
    const l = r.positions[0].lines;
    const rail = l.find((x) => x.kind === "rail")!;
    expect(rail.qty).toBe(7.56); expect(rail.price).toBe(2200);
    expect(l.find((x) => x.kind === "bracket")!.veids).toContain("melni");
    expect(r.positions[0].montage?.sum).toBeGreaterThan(0);
    expect(r.assumptions.map((x) => x.key)).not.toContain("montage_curtains");
  });
  it("existing still works", () => {
    const r = suggestLines({ positions: [applyChoice(pos(), { key: "montage_curtains" }, "existing")] }, CATALOG);
    expect(r.positions[0].lines.some((x) => x.kind === "rail")).toBe(false);
    expect(r.positions[0].montage?.sum).toBeGreaterThan(0);
  });
});
