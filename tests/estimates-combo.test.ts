/**
 * «Комбинированная штора» (owner 16.12, смета №439): patterned main fabric (3 m roll, by heights) down to the join, Magic Velvet band
 * at the bottom, fringe on the join, lining. Golden numbers from the estimator's words, the fold ≥ 1:1.7 rounding rule, single panel
 * vs pair, a missing join → a question, the text recognised in both parse paths, the registry slots (editable formulas) and the rows
 * placed inside the curtain's block.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { suggestLines, SMART_CATALOG_SEED, type SmartInput, type CurtainItem } from "@/lib/estimates/smart";
import { DEFAULT_RULES } from "@/lib/estimates/rules";
import { SLOTS, slotHits } from "@/lib/estimates/formulas/registry";
import { roughParse, checkModelOutput, EstimateParseOutput } from "@/lib/estimates/parse";
import { smartInputFromParse, positionsFromSmart, mergeHandEdits } from "@/lib/estimates/fill";
import { comboOf } from "@/lib/estimates/combo";
import type { CatalogItem, EstimateRules } from "@/lib/estimates/types";
import seed from "@/lib/estimates/seed-catalog.json";

const CATALOG = [...SMART_CATALOG_SEED.map((x) => ({ ...x, id: x.code })), ...(seed as { items: Omit<CatalogItem, "id">[] }).items.map((i) => ({ ...i, id: i.code }))] as CatalogItem[];

const combo = (o: Partial<CurtainItem> & { rail?: number; height?: number } = {}): SmartInput => {
  const { rail = 4.5, height = 2.7, ...it } = o;
  return { positions: [{ openings: [{ width: rail, height }], items: [{ type: "curtain", fabric: "Paisley 12", ratio: 2, panels: 2, rollWidth: 3, price: 3000,
    bottom: { fabric: "MV 2213", join: 2.1 }, trim: { name: "Bārkstis B12", price: 450 }, lining: "Odere BO", ...it }] }], montage: false };
};
const lines = (input: SmartInput, rules: EstimateRules = DEFAULT_RULES) => suggestLines(input, CATALOG, rules);
const q = (r: ReturnType<typeof lines>, kind: string) => r.positions[0].lines.find((l) => l.kind === kind)?.qty;

describe("combined curtain: the golden case of №439", () => {
  it("rail 4.50, height 2.70, join 2.10, fold 1:2, roll 3.0 → 3 pieces, main 6.90, velvet 9.20, fringe 9.40, lining 9.30, 7 seams", () => {
    const r = lines(combo());
    const ls = r.positions[0].lines;
    expect(q(r, "fabric")).toBe(6.9);
    expect(q(r, "bottom")).toBe(9.2);
    expect(q(r, "trim")).toBe(9.4);
    expect(q(r, "lining")).toBe(9.3);
    // fitted to the real №439: (height × 4 edges of a pair + tape 9.40 × 7 seams) × 1.5 with lining = (10.8 + 65.8) × 1.5
    expect(q(r, "work")).toBe(114.9);
    // the heading tape: flat 9.00 + 0.20 per panel (like the decorative tape)
    expect(q(r, "tape")).toBe(9.4);
    expect(ls.find((l) => l.kind === "work")!.fx).toMatchObject({ t: "({H} × {e} + {L} × {p}) × {m}", v: { H: 2.7, e: 4, L: 9.4, p: 7, m: 1.5 } });
    expect(ls.map((l) => l.name)).toEqual(["Audums", "Audums (apakša)", "Dekoratīvā lente", "Odere", "Darbs", "Lenta", "Furnitūra"]);
    expect(ls.find((l) => l.kind === "work")!.why).toContain("7 горизонтальных швов");
    expect(ls.find((l) => l.kind === "fabric")!.why).toContain("3 куска × (2.1 до стыка + 0.2 на ленту) = 6.9");
    expect(ls.find((l) => l.kind === "bottom")!.why).toContain("9 + 0.2 = 9.2");
    // prices: said / catalog (MV, Odere BO), never invented
    expect(ls.find((l) => l.kind === "trim")!.price).toBe(450);
    expect(ls.find((l) => l.kind === "lining")!.price).toBeGreaterThan(0);
    expect(r.assumptions.map((a) => a.key)).not.toContain("combo_join");
  });
  it("the rows sit inside the curtain's block (not «Карниз и монтаж»)", () => {
    const input = combo();
    const [p] = positionsFromSmart(lines(input), input);
    expect(p.blocks).toHaveLength(1);
    const b = p.blocks[0];
    expect(b.lines.fabric.qty).toBe(6.9);
    expect(p.extras.map((e) => [e.name, e.attach?.block, e.attach?.as])).toEqual([["Audums (apakša)", b.id, "bottom"], ["Dekoratīvā lente", b.id, "trim"], ["Odere", b.id, "lining"]]);
  });
  it("a refill keeps exactly one lining / tape / bottom row (no combo row next to a second lining row)", () => {
    const input = combo();
    const [old] = positionsFromSmart(lines(input), input);
    const [fresh] = positionsFromSmart(lines(input), input);
    const merged = mergeHandEdits(fresh, old);
    expect(merged.extras.map((e) => e.attach?.as)).toEqual(["bottom", "trim", "lining"]);
    expect(merged.extras.every((e) => e.attach?.block === merged.blocks[0].id)).toBe(true);
  });
});

describe("combined curtain: second golden set (pieces by rail)", () => {
  it("rail 3.85 (owner 16.12): sewn = min(9.00; 3.85 × 2) = 7.70 → velvet 7.90, lining 8.00, deco and tape 8.10", () => {
    const r = lines(combo({ rail: 3.85 }));
    expect([q(r, "fabric"), q(r, "bottom"), q(r, "lining"), q(r, "trim"), q(r, "tape"), q(r, "work")]).toEqual([6.9, 7.9, 8, 8.1, 8.1, 101.25]);
  });
  it("rail 3.08: 6.16 ÷ 3 = 2.05 → 2 pieces (fold 1.95 ≥ 1.7) → main 4.60, velvet 6.20, lining 6.30, deco 6.40, work 83.4", () => {
    const r = lines(combo({ rail: 3.08 }));
    expect([q(r, "fabric"), q(r, "bottom"), q(r, "lining"), q(r, "trim"), q(r, "tape"), q(r, "work")]).toEqual([4.6, 6.2, 6.3, 6.4, 6.4, 83.4]);
  });
});

describe("combined curtain: pieces, fold, panels, questions", () => {
  it("rail 4.0: 8 ÷ 3 = 2.67 → 3 pieces (fold 2.25)", () => {
    const r = lines(combo({ rail: 4 }));
    expect(q(r, "fabric")).toBe(6.9);
    expect(r.positions[0].lines[0].why).toContain("сборка 1:2.25");
  });
  it("nearest rounding down would give a fold < 1.7 → up: rail 3.6 × 2 = 7.2 ÷ 3 = 2.4 → 2 (fold 1.67) → 3", () => {
    expect(q(lines(combo({ rail: 3.6 })), "fabric")).toBe(6.9);
    // rail 4.0 at 1:1.5: 6 ÷ 3 = 2 exactly, fold 1.5 → 3
    expect(q(lines(combo({ rail: 4, ratio: 1.5 })), "fabric")).toBe(6.9);
    // nearest down stays when the fold holds: rail 5.0 × 2 = 10 ÷ 3 = 3.33 → 3 (fold 1.8)
    expect(q(lines(combo({ rail: 5 })), "fabric")).toBe(6.9);
  });
  it("single panel vs pair: the fringe gets 0.20 per panel; the vertical seams as today", () => {
    const one = lines(combo({ panels: 1 }));
    expect(q(one, "trim")).toBe(9.2);
    // one panel: 2 edges, tape 9.00 + 0.20 = 9.20 → (2.7 × 2 + 9.2 × 7) × 1.5
    expect(q(one, "work")).toBe(104.7);
    expect(q(one, "tape")).toBe(9.2);
    const pair = lines(combo());
    expect(q(pair, "trim")).toBe(9.4);
  });
  it("without the decorative tape: 5 horizontal seams; without lining: no Odere row", () => {
    const r = lines(combo({ trim: undefined, lining: undefined }));
    // no lining → × 1: 2.7 × 4 + 9.4 × 5
    expect(q(r, "work")).toBe(57.8);
    expect(q(r, "trim")).toBeUndefined();
    expect(q(r, "lining")).toBeUndefined();
  });
  it("the band height instead of the join: join = height − band", () => {
    expect(q(lines(combo({ bottom: { fabric: "MV 2213", band: 0.6 } })), "fabric")).toBe(6.9);
  });
  it("missing join → a question, the main fabric not counted (never guessed); missing bottom fabric / tape price → questions", () => {
    const r = lines(combo({ bottom: { fabric: "" }, trim: { name: "" } }));
    const keys = r.assumptions.map((a) => a.key);
    expect(keys).toContain("combo_join");
    expect(keys).toContain("combo_fabric");
    expect(keys).toContain("trim_price");
    expect(q(r, "fabric")).toBe(0);
    expect(q(r, "bottom")).toBe(9.2);
  });
  it("no roll said and none in the catalog → 3 m taken and asked", () => {
    const r = lines(combo({ rollWidth: undefined }));
    expect(r.assumptions.map((a) => a.key)).toContain("combo_roll");
    expect(q(r, "fabric")).toBe(6.9);
  });
});

describe("combined curtain: the registry (editable formulas)", () => {
  let before: string | undefined;
  beforeAll(() => { before = process.env.ESTIMATE_FORMULA_PARITY; process.env.ESTIMATE_FORMULA_PARITY = "1"; slotHits.clear(); });
  afterAll(() => { if (before === undefined) delete process.env.ESTIMATE_FORMULA_PARITY; else process.env.ESTIMATE_FORMULA_PARITY = before; });
  it("version 1 of every combo slot is exactly the code (parity) and every combo slot is reached", () => {
    for (const rail of [1.2, 2.5, 3.6, 4, 4.5, 5, 5.55, 7.3]) for (const ratio of [1.5, 1.8, 2, 2.5]) for (const panels of [1, 2] as const)
      for (const extra of [{}, { trim: undefined }, { lining: undefined }, { bottom: { fabric: "MV", band: 0.55 } }]) expect(() => lines(combo({ rail, ratio, panels, ...extra }))).not.toThrow();
    const missed = SLOTS.filter((s) => s.group === "combo").map((s) => s.key).filter((k) => !slotHits.get(k));
    expect(missed).toEqual([]);
  });
  it("a changed formula applies: 8 seams instead of 7", () => {
    const r = lines(combo(), { ...DEFAULT_RULES, formulas: { "combo.passes": { text: "2 + 2 + 2 + если(с_декором; 2; 0)", version: 2 } } });
    expect(q(r, "work")).toBe(129); // (2.7 × 4 + 9.4 × 8) × 1.5
    expect(r.positions[0].lines.find((l) => l.kind === "work")!.why).toContain("версия 2");
  });
});

describe("combined curtain from words", () => {
  const TEXT = "Гостиная, карниз 4.50, высота 2.70, штора Paisley 12, сборка 1:2, пара, ширина рулона 3 м. До 2,10 основная, остальное бархат Magic Velvet 2213, с бахромой, на подкладке Odere BO";
  it("the words: bottom fabric, join, fringe, lining", () => {
    expect(comboOf(TEXT)).toMatchObject({ fabric: "Magic Velvet 2213", join: 2.1, lining: "Odere BO" });
    expect(comboOf("низ из MV 2213 60 см, подгиб из Magic Velvet").band).toBe(0.6);
    expect(comboOf("штора без низа").fabric).toBeNull();
  });
  it("simple parser → one curtain with its bottom, fringe and lining → the golden numbers", () => {
    const out = roughParse(TEXT);
    const input = smartInputFromParse(out);
    const curtains = input.positions[0].items.filter((i) => i.type === "curtain") as CurtainItem[];
    expect(curtains).toHaveLength(1);
    expect(curtains[0].bottom).toMatchObject({ fabric: "Magic Velvet 2213", join: 2.1 });
    expect(curtains[0].lining).toBe("Odere BO");
    expect(curtains[0].trim).toBeDefined();
    const r = suggestLines(input, CATALOG, DEFAULT_RULES);
    const ls = r.positions[0].lines;
    expect(ls.find((l) => l.kind === "fabric")!.qty).toBe(6.9);
    expect(ls.find((l) => l.kind === "bottom")!.qty).toBe(9.2);
    expect(ls.find((l) => l.kind === "trim")!.qty).toBe(9.4);
    expect(ls.find((l) => l.kind === "lining")!.qty).toBe(9.3);
    expect(r.assumptions.map((a) => a.key)).toContain("trim_price");
  });
  it("model answer: a separate velvet block and lining / fringe extras fold into the curtain; an invented join is dropped → asked", () => {
    const out = EstimateParseOutput.parse({ positions: [{ widthM: 4.5, heightM: 2.7, blocks: [{ kind: "curtain", fabric: "Paisley 12", fold: 2 }, { kind: "curtain", fabric: "MV 2213" }],
      extras: [{ name: "Odere", variant: "Odere BO" }, { name: "Dekoratīvā lente", variant: "" }] }] });
    const text = "4.50 на 2.70, Paisley 12 1:2, низ из MV 2213, бахрома, подкладка";
    const fixed = checkModelOutput(out, text);
    const p = fixed.positions[0];
    expect(p.blocks).toHaveLength(1);
    expect(p.blocks[0].bottom?.fabric).toBe("MV 2213");
    expect(p.blocks[0].bottom?.joinM ?? null).toBeNull();
    expect(p.extras).toEqual([]);
    expect(p.blocks[0].lining).toBe("Odere BO");
    expect(p.blocks[0].trim).toBeDefined();
    const r = suggestLines(smartInputFromParse(fixed), CATALOG, DEFAULT_RULES);
    expect(r.assumptions.map((a) => a.key)).toContain("combo_join");
  });
});
