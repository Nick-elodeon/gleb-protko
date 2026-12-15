import { describe, expect, it } from "vitest";
import { buildSmartDoc, dropUnsupported, EstimateParseOutput, foldDetailPositions, roughParse, romanTapeOf, smartInputOf } from "@/lib/estimates/parse";
import { applyChoice, fillDoc, positionsFromSmart, refillPosition, smartInputFromParse, smartPositionOf } from "@/lib/estimates/fill";
import { newDoc } from "@/lib/estimates/blank";
import { calcBlock } from "@/lib/estimates/calc";
import { DEFAULT_RULES } from "@/lib/estimates/rules";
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
    expect(romanTapeOf("лента Houles 31152-9999 по периметру 25 евро за метр, находится в шоуруме на полке 3")).toEqual({ placement: "perimeter", priceEur: 25, name: "Houles 31152-9999, в шоуруме на полке 3", workPriceEur: null, seams: null });
    expect(romanTapeOf("декоративная лента по периметру из каталога Houles")).toMatchObject({ name: "каталог Houles", priceEur: null });
    const p = roughParse("кухня, окно 2.25×1.7, римские жалюзи, лента по периметру, цена за метр ткани 18 евро").positions[0];
    expect(p.romanTape).toMatchObject({ placement: "perimeter", priceEur: null });
    expect(p.blocks[0].priceEur).toBe(18);
  });

  it("perimeter 3 €/m: ⌈2×(2.25+1.7)⌉₀.₁ = 7.9 m × 3 € in the block's «Lenta» row; sewing «Darbs — šūšana» 2 seams = 15.8 m × 3.50", () => {
    const { input, r } = calc(`${SHORT}, декоративная лента по периметру 3 евро за метр`);
    expect((input.positions[0].items[0] as RomanItem).tape).toEqual({ placement: "perimeter", price: 300 });
    const lines = r.positions[0].lines;
    expect(lines.map((l) => l.kind)).toEqual(["roman_fabric", "roman_work", "deco_tape", "deco_work", "mechanism"]);
    const tape = lines.find((l) => l.kind === "deco_tape")!;
    expect(tape).toMatchObject({ name: "Lenta", qty: 7.9, unit: "m", price: 300, sum: 2370, slot: "tape" });
    expect(tape.needs).toBeUndefined();
    expect(tape.fx).toEqual({ t: "⌈2 × ({W} + {H})⌉₀.₁", v: { W: 2.25, H: 1.7 } });
    expect(tape.why).toContain("2 × (2.25 + 1.7) = 7.9");
    expect(tape.why).toContain("запас на углы не добавлен");
    const work = lines.find((l) => l.kind === "deco_work")!;
    expect(work).toMatchObject({ name: "Darbs", veids: "šūšana", qty: 15.8, price: 350, sum: 5530 });
    expect(renderFx(work.fx!)).toBe("(1.7 × 4) + (2.25 × 4)");
    expect(r.assumptions.map((a) => a.key)).toContain("tape_work");
    expect(r.assumptions.map((a) => a.key)).not.toContain("tape_price");
    expect(r.assumptions.map((a) => a.key)).not.toContain("tape_add");
    // the editor document, as T(301): the tape in the roman block's «Lenta» row, its sewing a «Darbs — šūšana» row
    const b = r.doc.positions[0].blocks[0];
    expect(b.lines.tape).toMatchObject({ name: "", qty: 7.9, price: 300 });
    expect(b.lines.tape.fx?.t).toBe("⌈2 × ({W} + {H})⌉₀.₁");
    expect(r.doc.positions[0].extras.map((e) => [e.name, e.variant])).toEqual([["Darbs", "šūšana"], ["Paceļamā sistēma", "2.25X1.70"]]);
  });

  it("vertical: 2 × H = 3.4 m (sewing H × 4); bottom: W = 2.3 m (sewing W × 2)", () => {
    const v = calc(`${SHORT}, лента по вертикали 3 евро за метр`).r.positions[0].lines;
    expect(v.find((l) => l.kind === "deco_tape")).toMatchObject({ qty: 3.4, sum: 1020 });
    expect(v.find((l) => l.kind === "deco_tape")?.fx).toEqual({ t: "⌈2 × {H}⌉₀.₁", v: { H: 1.7 } });
    expect(v.find((l) => l.kind === "deco_work")).toMatchObject({ qty: 6.8, fx: { t: "{H} × 4", v: { H: 1.7 } } });
    const b = calc(`${SHORT}, лента снизу 3 евро за метр`).r.positions[0].lines;
    expect(b.find((l) => l.kind === "deco_tape")).toMatchObject({ qty: 2.3, sum: 690 });
    expect(b.find((l) => l.kind === "deco_work")).toMatchObject({ qty: 4.5, fx: { t: "{W} × 2", v: { W: 2.25 } } });
  });

  it("a named tape without a price → 0 with «needs price» and a question; the catalog item of that name is used when it exists", () => {
    const { r } = calc(`${SHORT}, лента Houles 31152 по периметру`);
    const tape = r.positions[0].lines.find((l) => l.kind === "deco_tape")!;
    expect(tape).toMatchObject({ veids: "Houles 31152", qty: 7.9, price: 0, needs: "price" });
    expect(r.assumptions.find((a) => a.key === "tape_price")?.text).toMatch(/цена за метр не названа/);
    expect(r.doc.positions[0].blocks[0].lines.tape.name).toBe("Houles 31152");
    const cat = [...CATALOG, { id: "t1", kind: "tape", code: "tape:houles", name: "Houles 31152", unit: "m", price: 2500, cost: null, data: {} }] as CatalogItem[];
    const withCat = suggestLines(smartInputFromParse(roughParse(`${SHORT}, лента Houles 31152 по периметру`)), cat).positions[0].lines.find((l) => l.kind === "deco_tape")!;
    expect(withCat).toMatchObject({ veids: "Houles 31152", price: 2500 });
    expect(withCat.needs).toBeUndefined();
  });

  it("a tape neither named nor priced: no material line, only the sewing — in the block's «Lenta» row", () => {
    const { r } = calc(`${SHORT}, декоративная лента по периметру`);
    const l = r.positions[0].lines;
    expect(l.some((x) => x.kind === "deco_tape")).toBe(false);
    expect(l.find((x) => x.kind === "deco_work")).toMatchObject({ name: "Lenta", veids: "šūšana", qty: 15.8, price: 350, slot: "tape" });
    expect(l.find((x) => x.kind === "deco_work")?.why).toContain("сама лента не названа");
    expect(r.assumptions.map((a) => a.key)).not.toContain("tape_price");
  });

  it("placement not said → 3 sides with a question; chips change placement and sewing", () => {
    const { input, r } = calc(`${SHORT}, декоративная лента 3 евро`);
    expect((input.positions[0].items[0] as RomanItem).tape).toMatchObject({ placement: "sides3", guessed: true });
    expect(r.positions[0].lines.find((l) => l.kind === "deco_tape")).toMatchObject({ qty: 5.7, fx: { t: "⌈2 × {H} + {W}⌉₀.₁", v: { W: 2.25, H: 1.7 } } }); // 2 × 1.7 + 2.25 = 5.65 → 5.7
    expect(r.assumptions.find((a) => a.key === "tape_place")?.options?.map((o) => o.value)).toEqual(["sides3", "perimeter", "vertical", "bottom"]);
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

  it("AI output: a tape / sewing price not in the text is dropped («проверить»)", () => {
    const out = EstimateParseOutput.parse({ positions: [{ productType: "roman", widthM: 2.25, heightM: 1.7, blocks: [{ kind: "roman", fabric: "", priceEur: 18 }], romanTape: { placement: "perimeter", priceEur: 7, workPriceEur: 3.75 } }] });
    const d = dropUnsupported(out, SHORT);
    expect(d.positions[0].romanTape?.priceEur).toBeNull();
    expect(d.positions[0].romanTape?.workPriceEur).toBeNull();
    expect(d.positions[0].blocks[0].priceEur).toBe(18);
    expect(d.positions[0].toCheck).toEqual(expect.arrayContaining(["цена ленты", "цена пришива ленты"]));
  });

  it("two blinds of different sizes: one tape line per blind, sewing over both", () => {
    const r = suggestLines({ positions: [{ openings: [{ width: 1, height: 1.5 }, { width: 0.8, height: 1.2 }], items: [{ type: "roman", fabric: "Dessi 12", sewingRate: 3000, tape: { placement: "perimeter", price: 300 } }] }] }, CATALOG);
    const l = r.positions[0].lines;
    expect(l.filter((x) => x.kind === "deco_tape").map((x) => x.qty)).toEqual([5, 4]);
    const w = l.find((x) => x.kind === "deco_work")!;
    expect(w.qty).toBe(18);
    expect(renderFx(w.fx!)).toBe("(1.5 × 4) + (1 × 4) + (1.2 × 4) + (0.8 × 4)");
    expect(evalFormula(renderFx(w.fx!))).toBe(18);
  });
});

// Owner 15.12, смета №431 (his sketch: window W 2,30 × H 1,80, the tape along both sides and the bottom, «1,80 × 4», «2,30 × 2» ×
// «цена шитья 3 € / 3,50 / 4 €»): «ленту для римской тебе надо было пришить по 3 сторонам, на каждую ленту 2 шва».
const T431 = "окно 2.3 шириной, высота 1.8м. исполнение MV. стоимость готовой римской шторы";

describe("смета №431: лента на римской по 3 сторонам, 2 шва, шитьё 3 / 3,50 / 4 €", () => {
  it("the text has no tape → no tape line, but the question «Лента по краям?» (3 стороны / нет); one click gives the owner's line", () => {
    const { input, r } = calc(T431);
    expect(input.positions[0].openings).toEqual([{ width: 2.3, height: 1.8 }]);
    expect(r.positions[0].lines.some((l) => l.kind === "deco_work" || l.kind === "deco_tape")).toBe(false);
    const ask = r.assumptions.find((a) => a.key === "tape_add")!;
    expect(ask.options?.map((o) => o.value)).toEqual(["sides3", "none"]);
    expect(ask.text).toContain("(1.8 × 4) + (2.3 × 2) = 11.8");
    const pos = applyChoice(input.positions[0], { key: "tape_add", item: 0 }, "sides3");
    const r2 = suggestLines({ positions: [pos] }, CATALOG);
    const l = r2.positions[0].lines.find((x) => x.kind === "deco_work")!;
    expect(l).toMatchObject({ name: "Lenta", veids: "šūšana", qty: 11.8, unit: "m", price: 350, sum: 4130, slot: "tape" });
    expect(renderFx(l.fx!)).toBe("(1.8 × 4) + (2.3 × 2)");
    expect(evalFormula(renderFx(l.fx!))).toBe(11.8);
    expect(l.why).toContain("по 3 сторонам");
    expect(l.why).toContain("2 шва");
    expect(r2.assumptions.map((a) => a.key)).not.toContain("tape_add");
    // the editor: the roman block's «Lenta» row = 11,8 × 3,50 = 41,30 with the owner's formula; no material row
    const b = r2.doc.positions[0].blocks[0];
    expect(b.kind).toBe("roman");
    expect(b.lines.tape).toMatchObject({ name: "šūšana", qty: 11.8, price: 350 });
    expect(renderFx(b.lines.tape.fx!)).toBe("(1.8 × 4) + (2.3 × 2)");
    const calcd = calcBlock(b, r2.doc.positions[0], DEFAULT_RULES, CATALOG);
    expect(calcd.lines.find((x) => x.key === "tape")).toMatchObject({ qty: 11.8, price: 350, total: 4130 });
    // «Нет» drops the question
    const no = suggestLines({ positions: [applyChoice(input.positions[0], { key: "tape_add", item: 0 }, "none")] }, CATALOG);
    expect(no.assumptions.map((a) => a.key)).not.toContain("tape_add");
    expect(no.positions[0].lines.some((x) => x.kind === "deco_work")).toBe(false);
  });

  it("said in the text («лента по трём сторонам, шитьё 3.5») → the line at once, no price question", () => {
    const { input, r } = calc(`${T431}, лента по трём сторонам, шитьё 3.5`);
    expect((input.positions[0].items[0] as RomanItem).tape).toEqual({ placement: "sides3", workPrice: 350 });
    const l = r.positions[0].lines.find((x) => x.kind === "deco_work")!;
    expect(l).toMatchObject({ qty: 11.8, price: 350, sum: 4130 });
    expect(r.assumptions.map((a) => a.key)).not.toContain("tape_work");
    expect(r.assumptions.map((a) => a.key)).not.toContain("tape_place");
  });

  it("sewing price: chips 3 / 3,50 / 4 € / «Другая» (default 3,50 from the catalog rule work:roman_tape)", () => {
    const { input } = calc(`${T431}, лента по бокам и низу`);
    const r = suggestLines(input, CATALOG);
    const ask = r.assumptions.find((a) => a.key === "tape_work")!;
    expect(ask.options?.map((o) => o.value)).toEqual(["300", "350", "400", "other"]);
    expect(ask.options?.map((o) => o.label)).toEqual(["3 €/м", "3.5 €/м", "4 €/м", "Другая"]);
    const at = (v: string) => suggestLines({ positions: [applyChoice(input.positions[0], { key: "tape_work", item: 0 }, v)] }, CATALOG);
    expect(at("300").positions[0].lines.find((x) => x.kind === "deco_work")).toMatchObject({ qty: 11.8, price: 300, sum: 3540 });
    expect(at("400").positions[0].lines.find((x) => x.kind === "deco_work")).toMatchObject({ qty: 11.8, price: 400, sum: 4720 });
    const other = at("other");
    expect(other.positions[0].lines.find((x) => x.kind === "deco_work")).toMatchObject({ qty: 11.8, price: 0, needs: "price" });
    expect(other.assumptions.map((a) => a.key)).not.toContain("tape_work");
    // «Другая»: the «Lenta» cell stays empty and marked, never the curtain tape's 2.50
    const docPos = positionsFromSmart(other, { positions: [applyChoice(input.positions[0], { key: "tape_work", item: 0 }, "other")] })[0];
    expect(docPos.blocks[0].lines.tape.needs).toBe("price");
    expect(calcBlock(docPos.blocks[0], docPos, DEFAULT_RULES, CATALOG).lines.find((x) => x.key === "tape")?.price).toBe(0);
    // the rule is a catalog row the owner edits: 3 € there → 3 € here
    const cat = CATALOG.map((c) => (c.code === "work:roman_tape" ? { ...c, price: 300 } : c));
    expect(suggestLines(input, cat).positions[0].lines.find((x) => x.kind === "deco_work")?.price).toBe(300);
  });

  it("a window split into 2 blinds: every blind has its own 3 sides (W / 2 each), written once × 2", () => {
    const r = suggestLines({ positions: [{ openings: [{ width: 2.3, height: 1.8 }], items: [{ type: "roman", fabric: "MV", sewingRate: 3000, blinds: 2, tape: { placement: "sides3" } }] }] }, CATALOG);
    const l = r.positions[0].lines.find((x) => x.kind === "deco_work")!;
    expect(l.qty).toBe(19); // ((1.8 × 4) + (1.15 × 2)) × 2 = 9.5 × 2
    expect(renderFx(l.fx!)).toBe("((1.8 × 4) + (1.15 × 2)) × 2");
    expect(evalFormula(renderFx(l.fx!))).toBe(19);
    expect(l.why).toContain("разделено на 2 штор");
    // with a named tape: material per blind ⌈2 × 1.8 + 1.15⌉₀.₁ = 4.8
    const m = suggestLines({ positions: [{ openings: [{ width: 2.3, height: 1.8 }], items: [{ type: "roman", fabric: "MV", sewingRate: 3000, blinds: 2, tape: { placement: "sides3", name: "Braid", price: 950 } }] }] }, CATALOG);
    expect(m.positions[0].lines.filter((x) => x.kind === "deco_tape").map((x) => x.qty)).toEqual([4.8, 4.8]);
  });

  it("placements kept when said; seams = 2 × tape metres; «в один шов» halves it", () => {
    const run = (said: string) => calc(`${T431}, ${said}`).r.positions[0].lines.find((x) => x.kind === "deco_work")!;
    expect(run("лента по периметру").qty).toBe(16.4); // 2 × 2 × (2.3 + 1.8)
    expect(run("лента по вертикали").qty).toBe(7.2); // 1.8 × 4
    expect(run("лента по низу").qty).toBe(4.6); // 2.3 × 2
    expect(run("лента П-образно").qty).toBe(11.8);
    const one = run("лента по трём сторонам в один шов");
    expect(one.qty).toBe(5.9);
    expect(renderFx(one.fx!)).toBe("(1.8 × 2) + (2.3 × 1)");
  });

  it.each([
    ["лента по трём сторонам", { placement: "sides3", priceEur: null, workPriceEur: null }],
    ["лента по 3 сторонам", { placement: "sides3" }],
    ["лента по бокам и низу", { placement: "sides3" }],
    ["лента по бокам и по низу", { placement: "sides3" }],
    ["лента П-образно", { placement: "sides3" }],
    ["декоративная лента п-образная, шов 2, шитьё 3.5", { placement: "sides3", seams: 2, workPriceEur: 3.5, priceEur: null }],
    ["лента Houles по периметру 25 евро, пришив 4 евро", { placement: "perimeter", priceEur: 25, workPriceEur: 4 }],
    ["лента по бокам", { placement: "vertical" }],
    ["лента в два шва", { seams: 2 }],
  ])("parser: «%s»", (text, want) => {
    expect(romanTapeOf(text)).toMatchObject(want);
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

// Owner 15.12, смета №431 (live): «ты посчитал пришив ленты, но не посчитал стоимость самой ленты. То, что было в запросе 4 евро за метр».
const T431_FULL = "Заказ: одна римская штора, окно 2.3 м шириной, высота 1.8 м, исполнение MV. Клиент просит стоимость готовой римской шторы.\nРабота по пришиву ленты: досчитать и посчитать работу (цена ленты 4 евро за метр).";
const fill431 = (out: EstimateParseOutput) => { const d = newDoc({}, DEFAULT_RULES); d.positions = []; return buildSmartDoc(out, DEFAULT_RULES, CATALOG, d).doc; };
const linesOf = (out: EstimateParseOutput) => suggestLines(smartInputOf(out), CATALOG).positions.flatMap((p) => p.lines);

describe("№431 live: the sentence about the tape belongs to the roman blind — ONE position, tape material 4 €/m", () => {
  const expectOne = (lines: ReturnType<typeof linesOf>, sewing = 350) => {
    expect(lines.find((l) => l.kind === "deco_tape")).toMatchObject({ name: "Lenta", qty: 5.9, price: 400, sum: 2360 });
    expect(lines.find((l) => l.kind === "deco_work")).toMatchObject({ name: "Darbs", veids: "šūšana", qty: 11.8, price: sewing, sum: Math.round(11.8 * sewing) });
  };

  it("simple path: one position 2.3×1.8, tape price 4, sewing price from the rules, placement not said (→ 3 sides)", () => {
    const out = roughParse(T431_FULL);
    expect(out.positions).toHaveLength(1);
    expect(out.positions[0]).toMatchObject({ productType: "roman", widthM: 2.3, heightM: 1.8, romanTape: { priceEur: 4, workPriceEur: null, placement: null } });
    const it = smartInputFromParse(out).positions[0].items;
    expect(it.filter((i) => i.type === "roman")).toHaveLength(1);
    expect((it[0] as RomanItem).tape).toMatchObject({ placement: "sides3", price: 400 });
    expectOne(linesOf(out));
    const doc = fill431(out);
    expect(doc.positions).toHaveLength(1);
    expect(doc.positions[0].blocks[0].lines.tape).toMatchObject({ qty: 5.9, price: 400 });
  });

  it("model path: a mocked answer with a SECOND sizeless position carrying the tape is folded into the blind", () => {
    const wrong = EstimateParseOutput.parse({ positions: [
      { productType: "roman", widthM: 2.3, heightM: 1.8, blocks: [{ kind: "roman", fabric: "MV" }] },
      { productType: "roman", blocks: [{ kind: "roman", fabric: "" }], romanTape: { placement: "vertical", priceEur: 4, workPriceEur: 4 }, note: "работа по пришиву ленты" },
    ] });
    const out = foldDetailPositions(dropUnsupported(wrong, T431_FULL), T431_FULL);
    expect(out.positions).toHaveLength(1);
    // the placement and the sewing price the text never said are not kept
    expect(out.positions[0].romanTape).toMatchObject({ priceEur: 4, workPriceEur: null, placement: null });
    expectOne(linesOf(out));
    expect(fill431(out).positions).toHaveLength(1);
  });

  it("model path: a position with its own size / fabric is never folded", () => {
    const two = EstimateParseOutput.parse({ positions: [
      { productType: "roman", widthM: 2.3, heightM: 1.8, blocks: [{ kind: "roman", fabric: "" }] },
      { productType: "roman", widthM: 1.2, heightM: 1.4, blocks: [{ kind: "roman", fabric: "" }], romanTape: { priceEur: 4 } },
    ] });
    expect(foldDetailPositions(two, "римская 2.3×1.8; римская 1.2×1.4, лента 4 евро").positions).toHaveLength(2);
  });

  const BASE = "Заказ: одна римская штора, окно 2.3 м шириной, высота 1.8 м, исполнение MV.";
  it.each([
    ["лента 3,5 €/м", 350, 350],
    ["лента 4 евро за метр", 400, 350],
    ["Цена ленты 4 евро за метр, пришив 3 евро", 400, 300],
    ["lente 4 EUR/m", 400, 350],
    ["Lentas cena 4 EUR/m", 400, 350],
  ])("«%s» → tape %i, sewing %i", (said, tape, sewing) => {
    for (const text of [`${BASE}\n${said}`, `${BASE} ${said}`, `${BASE}; ${said}`]) {
      const out = roughParse(text);
      expect(out.positions, text).toHaveLength(1);
      const l = linesOf(out);
      expect(l.find((x) => x.kind === "deco_tape"), text).toMatchObject({ qty: 5.9, price: tape });
      expect(l.find((x) => x.kind === "deco_work"), text).toMatchObject({ qty: 11.8, price: sewing });
    }
  });

  it("«пришив ленты 4 евро» is the SEWING price (tape material stays unnamed: only the sewing line)", () => {
    const out = roughParse(`${BASE}\nпришив ленты 4 евро`);
    expect(out.positions).toHaveLength(1);
    expect(out.positions[0].romanTape).toMatchObject({ priceEur: null, workPriceEur: 4 });
    const l = linesOf(out);
    expect(l.find((x) => x.kind === "deco_work")).toMatchObject({ qty: 11.8, price: 400 });
    expect(l.some((x) => x.kind === "deco_tape")).toBe(false);
    // the same without the tape word
    expect(roughParse(`${BASE}\nРабота по пришиву: 3 евро`).positions[0].romanTape).toMatchObject({ priceEur: null, workPriceEur: 3 });
  });

  it("LV text: «romiešu aizkari 2.3×1.8» + «lente 4 EUR/m» on the next line is one blind", () => {
    const out = roughParse("romiešu aizkari 2.3×1.8\nlente 4 EUR/m");
    expect(out.positions).toHaveLength(1);
    expect(out.positions[0].romanTape?.priceEur).toBe(4);
  });
});

describe("«Подобрать строки»: a row whose meaning changed carries no old values; a real hand edit survives", () => {
  const start = () => {
    const i0 = smartInputFromParse(roughParse("окно 2.3 шириной, высота 1.8м. исполнение MV. римская штора"));
    const input = { positions: [applyChoice(i0.positions[0], { key: "tape_add", item: 0 }, "sides3")], montage: true };
    const d = newDoc({}, DEFAULT_RULES); d.positions = [];
    return fillDoc(input, DEFAULT_RULES, CATALOG, d).doc.positions[0];
  };
  const named = (p: ReturnType<typeof start>) => { const inp = smartPositionOf(p); (inp.items.find((i) => i.type === "roman") as RomanItem).tape = { placement: "sides3", price: 400, name: "Houles 31152" }; return inp; };

  it("auto sewing row in the «Lenta» slot + a named tape → material 5.9 × 4, sewing 11.8 × 3.50 (also from an older save without kinds, and with a drifted snapshot)", () => {
    for (const legacy of [false, true]) {
      const p = start();
      expect(p.blocks[0].lines.tape).toMatchObject({ qty: 11.8, price: 350 });
      if (legacy) { delete p.blocks[0].lines.tape.sv!.k; p.blocks[0].lines.tape.sv!.qty = 11.4; } // looks like a hand edit of the quantity
      const r = refillPosition(p, named(p), DEFAULT_RULES, CATALOG, true).position;
      expect(r.blocks[0].lines.tape).toMatchObject({ name: "Houles 31152", qty: 5.9, price: 400 });
      expect(r.extras.find((e) => e.name === "Darbs")).toMatchObject({ variant: "šūšana", qty: 11.8, price: 350 });
    }
  });

  it("a hand-typed quantity on an unchanged line survives the refill", () => {
    const p = start();
    p.blocks[0].lines.tape.qty = 12.5; p.blocks[0].lines.tape.fx = null;
    const r = refillPosition(p, smartPositionOf(p), DEFAULT_RULES, CATALOG, true).position;
    expect(r.blocks[0].lines.tape).toMatchObject({ qty: 12.5, price: 350 });
  });

  it("the refill with nothing changed gives the same numbers (the automatic value is no hand edit)", () => {
    const p = start();
    const r = refillPosition(p, smartPositionOf(p), DEFAULT_RULES, CATALOG, true).position;
    expect(r.blocks[0].lines.tape).toMatchObject({ qty: 11.8, price: 350 });
  });
});
