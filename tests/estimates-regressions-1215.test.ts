/**
 * REGRESSION GUARD — estimates the owner corrected by hand on 15.12 (№431–437).
 * Owner, 15.12: «главное основные косяки почини так, чтобы они не повторялись».
 *
 * Every case is the exact text of the estimate, run through BOTH paths:
 *  - the simple parser (no model): `roughParse`;
 *  - the model path: a mocked WRONG model answer, as the model produced it on 15.12, then the code post-check `checkModelOutput`
 *    (the same function `parseToDoc` runs on every model answer) — the code must fix it, whatever the model says.
 * and asserts the key lines (sizes, fabric qty, colour / profile, tape, work).
 *
 * This file must stay green: a change that breaks it brings back a bug the owner already corrected by hand.
 */
import { describe, expect, it } from "vitest";
import { buildSmartDoc, checkModelOutput, EstimateParseOutput, roughParse, smartInputOf } from "@/lib/estimates/parse";
import { smartInputFromParse } from "@/lib/estimates/fill";
import { newDoc } from "@/lib/estimates/blank";
import { DEFAULT_RULES } from "@/lib/estimates/rules";
import { DEFAULT_SMART_RULES } from "@/lib/estimates/smart/rules";
import { suggestLines, SMART_CATALOG_SEED, type CurtainItem, type SmartLine, type SmartPosition } from "@/lib/estimates/smart";
import { colourOf, cornicePhraseOf, corniceOf, fabricPriceOf, heightsOf, isRealFact, ownText, panelsOf, ratioOf, sidePanelOf, waveTapeOf, windowsOf } from "@/lib/estimates/said";
import type { CatalogItem } from "@/lib/estimates/types";
import { renderFx } from "@/lib/estimates/formula";

const CATALOG = SMART_CATALOG_SEED.map((x) => ({ ...x, id: x.code })) as CatalogItem[];
/** «Кронштейны отдельной строкой: да» («Правила»): the cases check the bracket colour that goes with the rail. */
const BR = { ...DEFAULT_RULES, smart: { ...DEFAULT_SMART_RULES, bracketsLine: true } };
const run = (out: EstimateParseOutput) => suggestLines(smartInputOf(out), CATALOG, BR);
const lines = (out: EstimateParseOutput, pi = 0) => run(out).positions[pi].lines;
const one = (l: SmartLine[], kind: SmartLine["kind"]) => { const f = l.filter((x) => x.kind === kind); expect(f, kind).toHaveLength(1); return f[0]; };
const docOf = (out: EstimateParseOutput) => { const d = newDoc({}, DEFAULT_RULES); d.positions = []; return buildSmartDoc(out, DEFAULT_RULES, CATALOG, d).doc; };
const model = (o: unknown) => EstimateParseOutput.parse(o);

// ====================================================================================================================== A. №435
// Owner 15.12 (№435): no opening was made, «KS balts» instead of black, the unnamed fabric with its price was not calculated, a bogus
// unread question «посчитать шторы, карниз, монтаж и работу», doc.notes full of the model's remarks. His rules: the cornice length IS
// the window width; any height phrasing is the height; a priced fabric without a name is calculated (one question: its name);
// colour words and Cyrillic profile names pick the catalog variant; «с веревками» → Aukla, ar slīdposmiem × cornice; «лента волна»
// → tape «Wave» priced like the default tape, asked; unread only for real facts; notes only the person's own text.
const T435 = "предположительная длина карзина 8 метров, черный KS, с веревками. лента волна. ткань - будет 39 евро за метр. сборка 1 к 2. высота - 2.80";

/** What the model answered for №435 on 15.12. */
const AI435 = {
  notes: "Ширина окна не указана, взята длина карниза. Название ткани не указано. Нужно уточнить количество полотен.",
  positions: [{
    productType: "curtains", widthM: null, heightM: null, corniceM: 8, cornice: true, corniceProfile: "KS balts",
    blocks: [{ kind: "curtain", fabric: "", fold: 2, priceEur: null }],
    extras: [{ name: "Верёвки", variant: "", qty: null, priceEur: null }, { name: "Лента волна", variant: "", qty: null, priceEur: null }],
    unread: ["посчитать шторы, карниз, монтаж и работу"], toCheck: ["ширина окна", "название ткани"], note: "Не указана ширина окна, длина карниза предположительная",
  }],
};

function expect435(out: EstimateParseOutput) {
  expect(out.positions).toHaveLength(1);
  const p = out.positions[0];
  // 1. the cornice IS the window width; 2. «высота - 2.80» → height
  expect(p).toMatchObject({ widthM: 8, heightM: 2.8, corniceM: 8, cornice: true, corniceProfile: "KS melns", runners: true, extras: [] });
  // 3. one curtain, unnamed, priced; 5. wave tape
  expect(p.blocks).toHaveLength(1);
  expect(p.blocks[0]).toMatchObject({ kind: "curtain", fabric: "", fold: 2, priceEur: 39, tape: "Wave" });
  // 6. no request phrase as unread
  expect(p.unread ?? []).toEqual([]);
  const r = run(out);
  const l = r.positions[0].lines;
  const fab = one(l, "fabric");
  expect(fab).toMatchObject({ qty: 16.3, price: 3900 });
  expect(fab.needs).toBeUndefined();
  expect(one(l, "work").qty).toBeGreaterThan(0);
  // 5. tape «Wave», the default tape's price, and the question
  expect(one(l, "tape")).toMatchObject({ veids: "Wave", price: 250 });
  // 4. black KS: Sliede KS, melns 22 €/m, black brackets; «с веревками» → Aukla × 8
  expect(one(l, "rail")).toMatchObject({ veids: "KS, melns", qty: 8, price: 2200 });
  expect(one(l, "bracket").veids).toBe("10cm, melni");
  expect(one(l, "runners")).toMatchObject({ name: "Aukla", veids: "ar slīdposmiem", qty: 8, price: 650 });
  expect(r.positions[0].montage?.sum).toBe(8 * 1600);
  const asks = r.assumptions.map((a) => a.key);
  // 3. at most one question about the fabric: its name
  expect(asks.filter((k) => k === "fabric_name")).toHaveLength(1);
  for (const k of ["no_size", "unread", "panels", "cut", "ratio"]) expect(asks, k).not.toContain(k);
  expect(r.assumptions.find((a) => a.key === "tape_price")!.text.toLowerCase()).toContain("проверьте цену ленты волна");
  // 7. doc.notes: nothing of the model's remarks
  const doc = docOf(out);
  expect(doc.notes).toBe("");
  expect(doc.positions[0].extras.find((e) => e.rail)).toMatchObject({ variant: "KS, melns", price: 2200 });
}

describe("A. №435 «длина карзина 8 метров, черный KS, с веревками, лента волна, ткань 39 €/м, 1 к 2, высота 2.80»", () => {
  it("simple path", () => expect435(roughParse(T435)));
  it("model path: the wrong answer of 15.12 is fixed by the code post-check", () => expect435(checkModelOutput(model(AI435), T435)));
  it("model path: the model gave the height but no width, and «KS» without colour — still black, still 8 wide", () => {
    const m = structuredClone(AI435);
    Object.assign(m.positions[0], { heightM: 2.8, corniceProfile: "KS" });
    expect435(checkModelOutput(model(m), T435));
  });
  it("the post-check is idempotent", () => {
    const once = checkModelOutput(model(AI435), T435);
    expect(checkModelOutput(once, T435)).toEqual(once);
  });

  it("A1: cornice ↔ width both ways; «предположительно / около» does not block", () => {
    for (const t of ["предположительная длина карниза 8 метров", "карниз около 3.2 м", "длина карниза примерно 320 см", "sliede 3,2 m"]) expect(corniceOf(t), t).not.toBeNull();
    expect(corniceOf("предположительная длина карзина 8 метров")).toBe(8);
    expect(corniceOf("длина карниза примерно 320 см")).toBe(3.2);
    // only the width said → the cornice follows the width
    const r = run(roughParse("окно 2.4 × 2.6, тюль Yildiz 102, карниз"));
    expect(one(r.positions[0].lines, "rail").qty).toBe(2.4);
  });

  it.each([["высота - 2.80", 2.8], ["высота 2,8 м", 2.8], ["h 2.8", 2.8], ["H=2.8", 2.8], ["augstums 2,8", 2.8], ["высота 280 см", 2.8], ["1.7 высотой", 1.7], ["высота окна: 2.5", 2.5]])("A2: «%s» → height %d", (t, h) => {
    expect(heightsOf(t)).toEqual([h]);
  });
  it("A2: «по высоте» is the cut, not a height", () => expect(heightsOf("ткань кроим по высоте")).toEqual([]));

  it("A3: a priced fabric without a name: «ткань - будет 39 евро за метр», «цена за метр ткани 18 евро», «39 €/м ткань»", () => {
    expect(fabricPriceOf("ткань - будет 39 евро за метр")).toBe(39);
    expect(fabricPriceOf("цена за метр ткани 18 евро")).toBe(18);
    expect(fabricPriceOf("audums 20 EUR/m")).toBe(20);
    expect(fabricPriceOf("цена ленты 4 евро за метр")).toBeNull();
    expect(ratioOf("сборка 1 к 2")).toBe(2);
    expect(ratioOf("на ленте 1:1.5")).toBe(1.5);
  });

  it.each([
    ["черный KS", "KS, melns", 2200], ["чёрный кс", "KS, melns", 2200], ["КС черный", "KS, melns", 2200], ["melns KS", "KS, melns", 2200], ["black KS", "KS, melns", 2200],
    ["белый KS", "KS, balts", 2000], ["кс белый", "KS, balts", 2000], ["balts KS", "KS, balts", 2000], ["white ks", "KS, balts", 2000], ["черный карниз", "KS, melns", 2200],
  ])("A4: cornice «%s» → %s %i", (said, veids, price) => {
    const t = `окно 2.0 × 2.5, тюль Yildiz 102, карниз ${said}`;
    for (const out of [roughParse(t), checkModelOutput(model({ positions: [{ widthM: 2, heightM: 2.5, cornice: true, corniceProfile: "KS balts", blocks: [{ kind: "tulle", fabric: "Yildiz 102" }] }] }), t)]) {
      const l = lines(out);
      expect(one(l, "rail"), t).toMatchObject({ veids, price });
      expect(one(l, "bracket").veids).toBe(veids === "KS, melns" ? "10cm, melni" : "10cm, balts");
    }
  });

  it("A4: Cyrillic DS / CKS → DS / CKS (no catalog price yet → «needs price», never a white KS); a grey KS → its colour, asked", () => {
    expect(one(lines(roughParse("окно 2 × 2.5, тюль Yildiz 102, карниз дс черный")), "rail")).toMatchObject({ veids: "DS, melns", needs: "price" });
    expect(one(lines(roughParse("окно 2 × 2.5, тюль Yildiz 102, карниз цкс")), "rail")).toMatchObject({ veids: "CKS", needs: "price" });
    const r = run(roughParse("окно 2 × 2.5, тюль Yildiz 102, карниз KS серый"));
    expect(one(r.positions[0].lines, "rail")).toMatchObject({ veids: "KS, pelēks", price: 2000 });
    expect(r.assumptions.map((a) => a.key)).toContain("rail_colour");
    expect(colourOf("pelēks")).toBe("pelēks");
    expect(cornicePhraseOf("карниз KS, черный")).toMatchObject({ phrase: "KS melns" });
  });

  it("A5: «с веревками» / «со шнуром» → Aukla × cornice; «лента волна» / «wave» → tape Wave", () => {
    expect(one(lines(roughParse("окно 3 × 2.5, тюль Yildiz 102, карниз 3.2 со шнуром")), "runners")).toMatchObject({ qty: 3.2, price: 650 });
    for (const t of ["лента волна", "волновая лента", "лента Wave", "wave", "viļņu lenta"]) expect(waveTapeOf(t), t).toBe(true);
    expect(waveTapeOf("лента 1:2")).toBe(false);
  });

  it("A6: unread only for real facts", () => {
    expect(isRealFact("посчитать шторы, карниз, монтаж и работу")).toBe(false);
    expect(isRealFact("сделать смету")).toBe(false);
    for (const f of ["горизонтальных швов — 5", "тюль шириной 330 см", "цвет графит", "ткань не переворачиваем", "двойной подгиб"]) expect(isRealFact(f), f).toBe(true);
    expect(smartInputFromParse(model({ positions: [{ widthM: 2, heightM: 2, unread: ["посчитать шторы, карниз, монтаж и работу"] }] })).positions[0].unread).toBeUndefined();
  });

  it("A7: notes keep the person's own text only", () => {
    expect(ownText("Ширина окна не указана, взята длина карниза. Название ткани не указано.", T435)).toBe("");
    expect(ownText("Уточнить комнату и тип ткани.", "Жалюзи плиссе, ткань simple charcoal. Уточнить комнату и тип ткани.")).toBe("Уточнить комнату и тип ткани.");
  });
});

// ====================================================================================================================== B. №433
// Owner 15.12 (№433): «Жалюзи плиссе, ткань simple charcoal» became curtains. A pleated blind per window, no curtain, no cornice.
const T433 = "Жалюзи плиссе, ткань simple charcoal. Уточнить комнату и тип ткани.\n0.708×1.828\n0.81×1.93";
const AI433 = {
  notes: "Уточнить комнату и тип ткани.",
  positions: [[0.708, 1.828], [0.81, 1.93]].map(([w, h]) => ({ widthM: w, heightM: h, cornice: true, toCheck: ["сборка"],
    blocks: [{ kind: "curtain", fabric: "simple charcoal" }], extras: [{ name: "Жалюзи плиссе", variant: "", qty: 1, priceEur: null }] })),
};
describe("B. №433 «Жалюзи плиссе, ткань simple charcoal» is a pleated blind, never curtains", () => {
  it.each([["simple path", () => roughParse(T433)], ["model path", () => checkModelOutput(model(AI433), T433)]])("%s", (_n, get) => {
    const out = get();
    expect(out.positions.map((p) => [p.widthM, p.heightM])).toEqual([[0.708, 1.828], [0.81, 1.93]]);
    for (const p of out.positions) {
      expect(p).toMatchObject({ productType: "blinds", blocks: [], extras: [], cornice: false, blind: { kind: "plise", fabric: "simple charcoal" } });
      const l = lines(out, out.positions.indexOf(p));
      expect(l.map((x) => x.kind)).toEqual(["blind"]);
    }
    // the person's own words stay (model path), nothing else
    expect(["", "Уточнить комнату и тип ткани."]).toContain(out.notes);
    expect(docOf(out).notes).toBe(out.notes);
  });
});

// ====================================================================================================================== C. №431
// Owner 15.12 (№431): «ты посчитал пришив ленты, но не посчитал стоимость самой ленты. То, что было в запросе 4 евро за метр»;
// «ленту для римской надо было пришить по 3 сторонам, на каждую ленту 2 шва». One position: tape 5.9 × 4, sewing 11.8 × 3.50.
const T431 = "Заказ: одна римская штора, окно 2.3 м шириной, высота 1.8 м, исполнение MV. Клиент просит стоимость готовой римской шторы.\nРабота по пришиву ленты: досчитать и посчитать работу (цена ленты 4 евро за метр).";
const AI431 = { positions: [
  { productType: "roman", widthM: 2.3, heightM: 1.8, blocks: [{ kind: "roman", fabric: "MV" }] },
  { productType: "roman", blocks: [{ kind: "roman", fabric: "" }], romanTape: { placement: "vertical", priceEur: 4, workPriceEur: 4 }, note: "работа по пришиву ленты" },
] };
describe("C. №431 roman blind 2.3 × 1.8 MV with a tape at 4 €/m", () => {
  it.each([["simple path", () => roughParse(T431)], ["model path", () => checkModelOutput(model(AI431), T431)]])("%s", (_n, get) => {
    const out = get();
    expect(out.positions).toHaveLength(1);
    expect(out.positions[0]).toMatchObject({ productType: "roman", widthM: 2.3, heightM: 1.8 });
    const l = lines(out);
    expect(one(l, "deco_tape")).toMatchObject({ name: "Lenta", qty: 5.9, price: 400, sum: 2360 });
    const w = one(l, "deco_work");
    expect(w).toMatchObject({ qty: 11.8, price: 350 });
    expect(renderFx(w.fx!)).toBe("(1.8 × 4) + (2.3 × 2)");
    expect(docOf(out).positions).toHaveLength(1);
  });
});

// ====================================================================================================================== D. №432
// Owner 15.12 (№432): «Сказали, что будет горизонтальных швов 5. Он не учел ширину ткани 3.3 метра… двойной подгиб — снизу ещё 3
// шва». Windows 2.08 × 3.27 and 2.93 × 3.27 → sewing 46.08 and 69.12.
const T432 = "Два окна. Тюль шириной 330 см. Сборка в готовом виде 1:2.5. Ткань не переворачиваем. Низ: двойной подгиб 10 см. Горизонтальных швов — 5.";
const AI432 = { notes: "Ширина и высота окон не указаны.", positions: [{ windows: 2, blocks: [{ kind: "tulle", fabric: "", fold: 2.5 }], unread: ["Тюль шириной 330 см", "посчитать работу"] }] };
describe("D. №432 tulle 3.3 wide, 1:2.5, not turned, double hem 10 cm, 5 seams", () => {
  it.each([["simple path", () => roughParse(T432)], ["model path", () => checkModelOutput(model(AI432), T432)]])("%s", (_n, get) => {
    const out = get();
    expect(out.positions).toHaveLength(1);
    expect(out.positions[0].blocks[0]).toMatchObject({ kind: "tulle", fold: 2.5, rollWidthM: 3.3, cut: "height", passes: 5, hemM: 0.1 });
    expect(out.positions[0].unread ?? []).toEqual([]);
    expect(out.notes).toBe("");
    const base = smartInputFromParse(out).positions[0];
    const item = { ...(base.items[0] as CurtainItem), fabric: "Telamor Golovin" };
    const pos = (w: number): SmartPosition => ({ ...base, windows: 1, openings: [{ width: w, height: 3.27 }], items: [item] });
    const r = suggestLines({ positions: [pos(2.08), pos(2.93)] }, CATALOG);
    const [a, b] = r.positions.map((p) => p.lines);
    expect(one(a, "work")).toMatchObject({ qty: 46.08 });
    expect(renderFx(one(a, "work").fx!)).toBe("3.27 × 4 + 6.6 × 5");
    expect(one(b, "work")).toMatchObject({ qty: 69.12 });
    expect(one(a, "fabric").qty).toBe(7.14);
    expect(one(b, "fabric").qty).toBe(10.71);
    expect(r.assumptions.map((x) => x.key)).not.toContain("unread");
  });
});

// ====================================================================================================================== E. sketch texts
// Owner 15.12 (sketch): «пара полотен (разрезать пополам)» is a PAIR (the parser set 1), «одно полотно» is one.
const TE = "Тюль Telamor Golovin colour 05, сборка 1:2, высота 2.785; окно 1 ширина 3.0 пара полотен (разрезать пополам); окно 2 1.33 одно полотно";
const AIE = { positions: [3.0, 1.33].map((w) => ({ widthM: w, heightM: 2.785, blocks: [{ kind: "tulle", fabric: "Telamor Golovin colour 05", fold: 2, panels: 1 }] })) };
describe("E. sketch: «окно 1 ширина 3.0 пара полотен (разрезать пополам); окно 2 1.33 одно полотно»", () => {
  it("readers", () => {
    expect(windowsOf(TE).map((w) => [w.index, w.width, w.panels])).toEqual([[1, 3, 2], [2, 1.33, 1]]);
    expect(panelsOf("пара полотен (разрезать пополам)")).toBe(2);
    expect(panelsOf("одно полотно")).toBe(1);
  });
  it.each([["simple path", () => roughParse(TE)], ["model path (it set 1 for the pair)", () => checkModelOutput(model(AIE), TE)]])("%s", (_n, get) => {
    const out = get();
    expect(out.positions.map((p) => [p.widthM, p.heightM, p.blocks[0].panels, p.blocks[0].fabric, p.blocks[0].fold])).toEqual([
      [3, 2.785, 2, "Telamor Golovin colour 05", 2], [1.33, 2.785, 1, "Telamor Golovin colour 05", 2]]);
    const r = run(out);
    // pair: 4 side edges; one panel: 2
    expect(one(r.positions[0].lines, "work").fx!.v.e).toBe(4);
    expect(one(r.positions[1].lines, "work").fx!.v.e).toBe(2);
    expect(r.assumptions.map((a) => a.key)).not.toContain("panels");
  });
});

// Owner №437: MV curtains on a window span the window width; «по 0.715 с каждой стороны» is informational.
const TS = "Спальня: окно 2.98 × 2.79, портьеры MV 2282 пара, по 0.715 с каждой стороны, сборка 1:2";
describe("E. «портьеры MV пара, по 0.715 с каждой стороны» on a 2.98 window → the curtain spans 2.98, never 1.43", () => {
  it("reader", () => {
    expect(sidePanelOf(TS)).toEqual({ width: 0.715, spans: true });
    expect(sidePanelOf("портьеры по 0.7 с каждой стороны, не на всё окно")).toEqual({ width: 0.7, spans: false });
  });
  it.each([
    ["simple path", () => roughParse(TS)],
    ["model path: a panel width × 2 windows", () => checkModelOutput(model({ positions: [{ room: "Спальня", widthM: 0.715, heightM: 2.79, windows: 2, blocks: [{ kind: "curtain", fabric: "MV 2282", fold: 2 }] }] }), TS)],
    ["model path: 1.43", () => checkModelOutput(model({ positions: [{ room: "Спальня", widthM: 1.43, heightM: 2.79, blocks: [{ kind: "curtain", fabric: "MV 2282", fold: 2 }] }] }), TS)],
  ])("%s", (_n, get) => {
    const out = get();
    expect(out.positions).toHaveLength(1);
    expect(out.positions[0]).toMatchObject({ widthM: 2.98, heightM: 2.79, windows: 1 });
    expect(out.positions[0].blocks[0]).toMatchObject({ fabric: "MV 2282", panels: 2 });
    const l = lines(out);
    expect(one(l, "hooks").fx!.v.W).toBe(2.98);
    // MV pair on the narrow roll: ⌈2.98 × 2 ÷ 2 ÷ 1.4 − 0.2⌉ = 2 per panel → 4 drops
    expect(one(l, "fabric").fx!.v.n).toBe(4);
  });
  it("the text says the curtains do not span the window: the panel width stays", () => {
    const t = "окно 2.98 × 2.79, портьеры MV 2282 пара, по 0.715 с каждой стороны, не на всё окно";
    const out = checkModelOutput(model({ positions: [{ widthM: 1.43, heightM: 2.79, blocks: [{ kind: "curtain", fabric: "MV 2282" }] }] }), t);
    expect(out.positions[0].widthM).toBe(1.43);
  });
});

// ====================================================================================================================== F. №437 / Tāme 427
// Owner №437 (sheet Tāme 427): MV2282 portjeras, a pair, on 3.79 × 2.79 and 2.98 × 2.79, ratio 1:1.7 → whole drops per panel: 6 + 4.
const TF = "Портьеры MV2282, пара, сборка 1:1.7. Окно 3.79 × 2.79; окно 2.98 × 2.79";
const AIF = { positions: [3.79, 2.98].map((w) => ({ widthM: w, heightM: 2.79, blocks: [{ kind: "curtain", fabric: "MV2282", fold: 1.7 }] })) };
describe("F. №437 MV2282 pair, 1:1.7, 3.79 × 2.79 and 2.98 × 2.79 → 6 + 4 drops", () => {
  it.each([["simple path", () => roughParse(TF)], ["model path", () => checkModelOutput(model(AIF), TF)]])("%s", (_n, get) => {
    const out = get();
    expect(out.positions.map((p) => [p.widthM, p.heightM, p.blocks[0].fabric, p.blocks[0].fold, p.blocks[0].panels])).toEqual([[3.79, 2.79, "MV2282", 1.7, 2], [2.98, 2.79, "MV2282", 1.7, 2]]);
    const r = run(out);
    const [a, b] = r.positions.map((p) => p.lines);
    expect(one(a, "fabric").fx!.v.n).toBe(6);
    expect(one(b, "fabric").fx!.v.n).toBe(4);
    expect(one(a, "fabric").qty).toBe(17.94); // (2.79 + 0.2) × 6
    expect(one(b, "fabric").qty).toBe(11.96); // (2.79 + 0.2) × 4
    expect(one(a, "tape").qty + one(b, "tape").qty).toBeCloseTo(14, 6); // 10 drops × 1.4
    expect(one(a, "work").fx!.v.e + one(b, "work").fx!.v.e).toBe(20);
  });
});
