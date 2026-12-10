import { describe, expect, it } from "vitest";
import { dropUnsupported, EstimateParseOutput, roughParse, romanTapeOf } from "@/lib/estimates/parse";
import { applyChoice, smartInputFromParse } from "@/lib/estimates/fill";
import { suggestLines, SMART_CATALOG_SEED, type RomanItem } from "@/lib/estimates/smart";
import type { CatalogItem } from "@/lib/estimates/types";
import { evalFormula, renderFx } from "@/lib/estimates/formula";

const CATALOG = SMART_CATALOG_SEED.map((x) => ({ ...x, id: x.code })) as CatalogItem[];

// owner 10.12, смета №426: «требуются римские жалюзи» got an extra «Žalūzija» 383 € line. «Римские жалюзи» is ONE roman product.
const TEXT = "кухня, окно 2.25 шириной и 1.7 высотой. цена за метр ткани 18 евро. требуются римские жалюзи";
const SHORT = "кухня, окно 2.25×1.7, цена за метр ткани 18 евро, римские жалюзи";

const calc = (text: string) => {
  const input = smartInputFromParse(roughParse(text));
  return { input, r: suggestLines(input, CATALOG) };
};

describe("римские (жалюзи / шторы / aizkari) = одна римская штора, жалюзи отдельно не бывает", () => {
  it("rough parser: roman, no blinds extra; sizes «шириной / высотой» and the fabric price are read", () => {
    const p = roughParse(TEXT).positions[0];
    expect(p.productType).toBe("roman");
    expect(p.extras).toEqual([]);
    expect([p.widthM, p.heightM]).toEqual([2.25, 1.7]);
    expect(p.blocks).toEqual([expect.objectContaining({ kind: "roman", priceEur: 18 })]);
    expect(p.romanTape).toBeNull();
  });

  it.each(["римские шторы", "римская штора", "romiešu aizkari", "romiešu žalūzijas", "римские жалюзи"])("«%s» → roman", (w) => {
    const p = roughParse(`спальня 1.2 на 1.5 ${w}`).positions[0];
    expect(p.productType).toBe("roman");
    expect(p.extras).toEqual([]);
  });

  it("calc «кухня, окно 2.25×1.7, цена за метр ткани 18 евро, римские жалюзи»: roman lines only", () => {
    const { input, r } = calc(SHORT);
    expect(input.positions[0].items.map((i) => i.type)).toEqual(["roman"]);
    const lines = r.positions[0].lines;
    expect(lines.map((l) => l.kind)).toEqual(["roman_fabric", "roman_work", "mechanism"]);
    expect(lines.some((l) => l.kind === "blind")).toBe(false);
    expect(lines[0]).toMatchObject({ qty: 2.6, price: 1800 }); // ⌈2.25 + 0.32⌉₀.₀₅ = 2.6 m × 18 €
    expect(lines[1]).toMatchObject({ qty: 3.825, unit: "m²" });
    expect(r.positions[0].montage?.sum).toBe(3000); // roman montage = blinds rule (30 €/piece), unchanged
  });

  it("smart input drops ANY blinds extra next to a roman item (AI read the phrase twice, or named blinds as well)", () => {
    for (const extra of [{ name: "Žalūzija", variant: "" }, { name: "Koka žalūzijas", variant: "50mm" }, { name: "рулонные жалюзи", variant: "" }]) {
      const out = roughParse(TEXT);
      out.positions[0].extras = [{ ...extra, qty: 1, priceEur: 120 }];
      expect(smartInputFromParse(out).positions[0].items.map((i) => i.type)).toEqual(["roman"]);
    }
  });

  it("productType «blinds» from the model with a roman block → roman only, no blind item", () => {
    const out = roughParse(TEXT);
    out.positions[0].productType = "blinds";
    expect(smartInputFromParse(out).positions[0].items.map((i) => i.type)).toEqual(["roman"]);
  });

  it("owner's rule: «римская штора и деревянные жалюзи» in one position — still one roman, no blinds", () => {
    const p = roughParse("спальня 1.8 на 2.4 римская штора и деревянные жалюзи").positions[0];
    expect(p.productType).toBe("roman");
    expect(p.extras).toEqual([]);
    expect(smartInputFromParse({ ...roughParse("x"), positions: [p] }).positions[0].items.map((i) => i.type)).toEqual(["roman"]);
  });

  it("blinds without a roman still come through", () => {
    const out = roughParse("спальня 1.8 на 2.4 деревянные жалюзи");
    expect(out.positions[0].productType).toBe("blinds");
    expect(smartInputFromParse(out).positions[0].items.some((i) => i.type === "blind")).toBe(true);
  });

  it("a separate «подъёмная система» extra is the roman mechanism, not a second line; its said price is the mechanism price", () => {
    const out = roughParse(SHORT);
    out.positions[0].extras = [{ name: "Paceļamā sistēma", variant: "", qty: 1, priceEur: 70 }];
    const items = smartInputFromParse(out).positions[0].items;
    expect(items.map((i) => i.type)).toEqual(["roman"]);
    expect((items[0] as RomanItem).mechanismPrice).toBe(7000);
  });
});

describe("декоративная лента на римской", () => {
  it.each([
    ["декоративная лента по периметру 3 евро за метр", { placement: "perimeter", priceEur: 3 }],
    ["лента по всему периметру, 2,5 евро", { placement: "perimeter", priceEur: 2.5 }],
    ["лента вокруг, цена ленты 4", { placement: "perimeter", priceEur: 4 }],
    ["пришить декоративную ленту по вертикали 3 евро за метр", { placement: "vertical", priceEur: 3 }],
    ["лента по бокам", { placement: "vertical", priceEur: null }],
    ["лента по краям вертикально 2 €", { placement: "vertical", priceEur: 2 }],
    ["лента снизу 5 евро", { placement: "bottom", priceEur: 5 }],
    ["цена ленты 2.5, по низу", { placement: "bottom", priceEur: 2.5 }],
    ["декоративная лента", { placement: null, priceEur: null }],
  ])("«%s»", (text, want) => {
    expect(romanTapeOf(text)).toMatchObject(want);
  });

  it("name / code and where it is are kept; the fabric price is not taken as the tape price", () => {
    expect(romanTapeOf("лента Houles 31152-9999 по периметру 25 евро за метр, находится в шоуруме на полке 3")).toEqual({ placement: "perimeter", priceEur: 25, name: "Houles 31152-9999, в шоуруме на полке 3" });
    expect(romanTapeOf("декоративная лента по периметру из каталога Houles")).toMatchObject({ name: "каталог Houles", priceEur: null });
    const p = roughParse("кухня, окно 2.25×1.7, римские жалюзи, лента по периметру, цена за метр ткани 18 евро").positions[0];
    expect(p.romanTape).toMatchObject({ placement: "perimeter", priceEur: null });
    expect(p.blocks[0].priceEur).toBe(18);
  });

  it("perimeter 3 €/m: ⌈2×(2.25+1.7)⌉₀.₁ = 7.9 m × 3 €, formula in the cell, sewing line, no blinds", () => {
    const { input, r } = calc(`${SHORT}, декоративная лента по периметру 3 евро за метр`);
    expect((input.positions[0].items[0] as RomanItem).tape).toEqual({ placement: "perimeter", price: 300 });
    const lines = r.positions[0].lines;
    expect(lines.map((l) => l.kind)).toEqual(["roman_fabric", "roman_work", "deco_tape", "deco_work", "mechanism"]);
    const tape = lines.find((l) => l.kind === "deco_tape")!;
    expect(tape).toMatchObject({ name: "Dekoratīvā lente", qty: 7.9, unit: "m", price: 300, sum: 2370 });
    expect(tape.needs).toBeUndefined();
    expect(tape.fx).toEqual({ t: "⌈2 × ({W} + {H})⌉₀.₁", v: { W: 2.25, H: 1.7 } });
    expect(tape.why).toContain("2 × (2.25 + 1.7) = 7.9");
    expect(tape.why).toContain("запас на углы не добавлен");
    const work = lines.find((l) => l.kind === "deco_work")!;
    expect(work).toMatchObject({ name: "Darbs", veids: "dekoratīvās lentes šūšana", qty: 7.9, price: 400, sum: 3160 });
    expect(r.assumptions.map((a) => a.key)).toContain("tape_work");
    expect(r.assumptions.map((a) => a.key)).not.toContain("tape_price");
    // the editor document: tape and its sewing are «Papildus» rows with their formulas
    const ex = r.doc.positions[0].extras;
    expect(ex.map((e) => e.name)).toEqual(["Dekoratīvā lente", "Darbs", "Paceļamā sistēma"]);
    expect(ex[0].fx?.t).toBe("⌈2 × ({W} + {H})⌉₀.₁");
  });

  it("vertical: 2 × H = 3.4 m; bottom: W = 2.3 m (up to 0.1)", () => {
    const v = calc(`${SHORT}, лента по вертикали 3 евро за метр`).r.positions[0].lines.find((l) => l.kind === "deco_tape")!;
    expect(v).toMatchObject({ qty: 3.4, sum: 1020 });
    expect(v.fx).toEqual({ t: "⌈2 × {H}⌉₀.₁", v: { H: 1.7 } });
    const b = calc(`${SHORT}, лента снизу 3 евро за метр`).r.positions[0].lines.find((l) => l.kind === "deco_tape")!;
    expect(b).toMatchObject({ qty: 2.3, sum: 690 });
  });

  it("price not said → 0 with «needs price» and a question; catalog item of that name is used when it exists", () => {
    const { r } = calc(`${SHORT}, декоративная лента по периметру`);
    const tape = r.positions[0].lines.find((l) => l.kind === "deco_tape")!;
    expect(tape).toMatchObject({ qty: 7.9, price: 0, needs: "price" });
    expect(r.assumptions.find((a) => a.key === "tape_price")?.text).toMatch(/цена за метр не названа/);
    // the editor marks the row «впишите цену»
    expect(r.doc.positions[0].extras[0].name).toBe("Dekoratīvā lente");
    const cat = [...CATALOG, { id: "t1", kind: "tape", code: "tape:houles", name: "Houles 31152", unit: "m", price: 2500, cost: null, data: {} }] as CatalogItem[];
    const withCat = suggestLines(smartInputFromParse(roughParse(`${SHORT}, лента Houles 31152 по периметру`)), cat).positions[0].lines.find((l) => l.kind === "deco_tape")!;
    expect(withCat).toMatchObject({ veids: "Houles 31152", price: 2500 });
    expect(withCat.needs).toBeUndefined();
  });

  it("placement not said → perimeter with a question; chips change placement and sewing", () => {
    const { input, r } = calc(`${SHORT}, декоративная лента 3 евро`);
    expect(r.assumptions.find((a) => a.key === "tape_place")?.options?.map((o) => o.value)).toEqual(["perimeter", "vertical", "bottom"]);
    const pos = applyChoice(applyChoice(input.positions[0], { key: "tape_place", item: 0 }, "vertical"), { key: "tape_work", item: 0 }, "0");
    const r2 = suggestLines({ positions: [pos] }, CATALOG);
    expect(r2.positions[0].lines.find((l) => l.kind === "deco_tape")?.qty).toBe(3.4);
    expect(r2.positions[0].lines.some((l) => l.kind === "deco_work")).toBe(false);
    expect(r2.assumptions.map((a) => a.key)).not.toContain("tape_place");
  });

  it("tape said in the next clause («…; лента по периметру 3 евро») belongs to the roman blind", () => {
    const p = roughParse("кухня 2.25×1.7 римская штора; лента по периметру 3 евро за метр").positions;
    expect(p.length).toBe(1);
    expect(p[0].romanTape).toMatchObject({ placement: "perimeter", priceEur: 3 });
  });

  it("AI output: a tape price not in the text is dropped («проверить»)", () => {
    const out = EstimateParseOutput.parse({ positions: [{ productType: "roman", widthM: 2.25, heightM: 1.7, blocks: [{ kind: "roman", fabric: "", priceEur: 18 }], romanTape: { placement: "perimeter", priceEur: 7 } }] });
    const d = dropUnsupported(out, SHORT);
    expect(d.positions[0].romanTape?.priceEur).toBeNull();
    expect(d.positions[0].blocks[0].priceEur).toBe(18);
    expect(d.positions[0].toCheck).toContain("цена ленты");
  });

  it("two blinds: one tape line per blind, sewing over both", () => {
    const r = suggestLines({ positions: [{ openings: [{ width: 1, height: 1.5 }, { width: 0.8, height: 1.2 }], items: [{ type: "roman", fabric: "Dessi 12", sewingRate: 3000, tape: { placement: "perimeter", price: 300 } }] }] }, CATALOG);
    const l = r.positions[0].lines;
    expect(l.filter((x) => x.kind === "deco_tape").map((x) => x.qty)).toEqual([5, 4]);
    expect(l.find((x) => x.kind === "deco_work")).toMatchObject({ qty: 9, fx: { t: "{T1} + {T2}", v: { T1: 5, T2: 4 } } });
  });
});

describe("смета №427: узкая ткань на римской — ткань переворачиваем, берём несколько ширин", () => {
  it("«кухня, окно 2.70 × 1.70, римская штора Magic Velvet» → Audums ⌈2.70 + 0.32⌉₀.₀₅ × 2 = 3.05 × 2 = 6.10 m (owner 10.12: rounded like other fabric); one blind: one sewing, one mechanism", () => {
    const { input, r } = calc("кухня, окно 2.70 × 1.70, римская штора Magic Velvet");
    expect(input.positions[0].items).toEqual([{ type: "roman", fabric: "Magic Velvet" }]);
    const l = r.positions[0].lines;
    const fab = l.find((x) => x.kind === "roman_fabric")!;
    expect(fab.qty).toBe(6.1);
    expect(fab.fx).toEqual({ t: "⌈{W} + {a}⌉₀.₀₅ × {n}", v: { W: 2.7, a: 0.32, n: 2 }, k: { a: "smart:roman.allowance" } });
    expect(renderFx(fab.fx!)).toBe("⌈2.7 + 0.32⌉₀.₀₅ × 2");
    expect(evalFormula(renderFx(fab.fx!))).toBe(6.1);
    expect(fab.why).toContain("узкая ткань 1.4 м");
    expect(fab.why).toContain("⌈2.7 + 0.32⌉ = 3.05 × 2");
    expect(l.filter((x) => x.kind === "roman_work").map((x) => x.qty)).toEqual([4.59]);
    expect(l.filter((x) => x.kind === "mechanism").map((x) => x.veids)).toEqual(["2.70X1.70"]);
  });

  it("roll width said in the text overrides; a wide fabric stays one width (⌈W + 0.32⌉₀.₀₅, unchanged)", () => {
    const said = calc("кухня, окно 2.70 × 1.70, римская штора Dessi 12, ширина ткани 1.4").r.positions[0].lines.find((x) => x.kind === "roman_fabric")!;
    expect(said.qty).toBe(6.1);
    const wide = calc("кухня, окно 2.70 × 1.70, римская штора Dessi 12").r.positions[0].lines.find((x) => x.kind === "roman_fabric")!;
    expect(wide.qty).toBe(3.05);
    expect(wide.fx?.t).toBe("⌈{W} + {a}⌉₀.₀₅");
    // MV from the catalog row (data.rollWidth 1.4)
    const cat = [...CATALOG, { id: "mv", kind: "fabric", code: "fabric:mv", name: "MV", unit: "m", price: 2400, cost: null, data: { rollWidth: 1.4 } }] as CatalogItem[];
    expect(suggestLines({ positions: [{ openings: [{ width: 1.5, height: 1.2 }], items: [{ type: "roman", fabric: "MV 2213", sewingRate: 3000 }] }] }, cat).positions[0].lines[0].qty).toBe(3.7); // ⌈1.5 + 0.32⌉₀.₀₅ = 1.85 × 2
  });

  it("one window split into N blinds: each has its own fabric piece, sewing and mechanism", () => {
    const r = suggestLines({ positions: [{ openings: [{ width: 2.7, height: 1.7 }], items: [{ type: "roman", fabric: "Dessi 12", sewingRate: 3000, blinds: 2 }] }] }, CATALOG);
    const l = r.positions[0].lines;
    expect(l.find((x) => x.kind === "roman_fabric")?.qty).toBe(3.35); // ⌈(1.35 + 0.32) × 2⌉₀.₀₅
    expect(l.filter((x) => x.kind === "roman_work").map((x) => x.qty)).toEqual([2.295, 2.295]);
    expect(l.filter((x) => x.kind === "mechanism").map((x) => x.veids)).toEqual(["1.35X1.70", "1.35X1.70"]);
    expect(r.positions[0].montage?.sum).toBe(6000);
  });
});

describe("«Magic Velvet» by name on a catalog seeded without the alias (live DB)", () => {
  it("finds the MV item and its price; fabric ⌈2.70 + 0.32⌉₀.₀₅ × 2 = 6.10 m", () => {
    const old = [...CATALOG, { id: "mv", kind: "fabric", code: "fabric:mv", name: "MV", unit: "m", price: 2400, cost: null, data: { aliases: ["MV", "MV 2200"] } }] as CatalogItem[];
    for (const fabric of ["Magic Velvet", "magic velvet 2213", "Magic Velvets"]) {
      const fab = suggestLines({ positions: [{ openings: [{ width: 2.7, height: 1.7 }], items: [{ type: "roman", fabric, sewingRate: 3000 }] }] }, old).positions[0].lines.find((x) => x.kind === "roman_fabric")!;
      expect(fab).toMatchObject({ qty: 6.1, price: 2400, sum: 14640 });
      expect(fab.needs).toBeUndefined();
    }
  });
});
