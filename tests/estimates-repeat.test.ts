/**
 * «Ткань с рисунком» (owner 16.12): «если ткань с рисунком — у неё обязательно будет раппорт; нужно добавлять дополнительные 50 см ко
 * всему объёму этой ткани». +0.50 m ONCE to the metres of that fabric line (per block, never per drop), slot «fabric.repeat»; the
 * text recognised in both parse paths, the item flag, the IKS 968A family, hand metres win, nothing changes for plain fabrics.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { suggestLines, SMART_CATALOG_SEED, type SmartInput, type CurtainItem } from "@/lib/estimates/smart";
import { DEFAULT_RULES } from "@/lib/estimates/rules";
import { SLOT, slotHits } from "@/lib/estimates/formulas/registry";
import { roughParse, checkModelOutput, EstimateParseOutput } from "@/lib/estimates/parse";
import { smartInputFromParse, positionsFromSmart, mergeHandEdits } from "@/lib/estimates/fill";
import { applyPatternFacts, saysPattern } from "@/lib/estimates/pattern";
import { setItemFields } from "@/lib/estimates/assistant-ops";
import { ctxOf } from "@/lib/estimates/formula-ctx";
import type { CatalogItem, EstimateRules } from "@/lib/estimates/types";
import seed from "@/lib/estimates/seed-catalog.json";

const CATALOG = [...SMART_CATALOG_SEED.map((x) => ({ ...x, id: x.code })), ...(seed as { items: Omit<CatalogItem, "id">[] }).items.map((i) => ({ ...i, id: i.code }))] as CatalogItem[];
const lines = (input: SmartInput, rules: EstimateRules = DEFAULT_RULES) => suggestLines(input, CATALOG, rules);
const q = (r: ReturnType<typeof lines>, kind: string) => r.positions[0].lines.find((l) => l.kind === kind)?.qty;
const ln = (r: ReturnType<typeof lines>, kind: string) => r.positions[0].lines.find((l) => l.kind === kind)!;

/** №439: IKS 968A (3 m roll, by heights) down to the join 2.10, Magic Velvet bottom, fringe, lining. */
const combo = (o: Partial<CurtainItem> & { rail?: number; height?: number } = {}): SmartInput => {
  const { rail = 4.5, height = 2.7, ...it } = o;
  return { positions: [{ openings: [{ width: rail, height }], items: [{ type: "curtain", fabric: "IKS 968A", ratio: 2, panels: 2, rollWidth: 3, price: 3000,
    bottom: { fabric: "MV 2213", join: 2.1 }, trim: { name: "Bārkstis B12", price: 450 }, lining: "Odere BO", ...it }] }], montage: false };
};
const plain = (it: Partial<CurtainItem> = {}, width = 2.4, height = 2.6): SmartInput =>
  ({ positions: [{ openings: [{ width, height }], items: [{ type: "curtain", fabric: "Blek 24", ratio: 2, panels: 2, ...it }] }], montage: false });

describe("combined curtain with a patterned main fabric (№439)", () => {
  it("4.50: 3 × (2.10 + 0.20) = 6.90 + 0.50 = 7.40 (her fitted 439); the other rows unchanged", () => {
    const r = lines(combo());
    expect(q(r, "fabric")).toBe(7.4);
    expect([q(r, "bottom"), q(r, "trim"), q(r, "lining"), q(r, "work"), q(r, "tape")]).toEqual([9.2, 9.4, 9.3, 114.9, 9.4]);
    const f = ln(r, "fabric");
    expect(f.why).toContain("+ 0.50 раппорт (ткань с рисунком)");
    expect(f.why).toContain("= 6.9");
    expect(f.fx).toMatchObject({ t: "{n} × ({j} + {a}) + {r}", v: { n: 3, j: 2.1, a: 0.2, r: 0.5 } });
    expect(f.sum).toBe(Math.round(7.4 * 3000));
  });
  it("3.85 → 7.40; 3.08 → 4.60 + 0.50 = 5.10", () => {
    expect(q(lines(combo({ rail: 3.85 })), "fabric")).toBe(7.4);
    expect(q(lines(combo({ rail: 3.08 })), "fabric")).toBe(5.1);
  });
  it("IKS 968A is patterned by its family; the flag on the item works for any fabric; «без рисунка» (false) wins", () => {
    expect(q(lines(combo()), "fabric")).toBe(7.4);
    expect(q(lines(combo({ fabric: "Paisley 12" })), "fabric")).toBe(6.9);
    expect(q(lines(combo({ fabric: "Paisley 12", patterned: true })), "fabric")).toBe(7.4);
    expect(q(lines(combo({ patterned: false })), "fabric")).toBe(6.9);
  });
  it("no join → no main fabric and no repeat", () => {
    const r = lines(combo({ bottom: { fabric: "MV 2213" } }));
    expect(q(r, "fabric")).toBe(0);
  });
});

describe("plain curtain / tulle / blackout with a patterned fabric", () => {
  it("+0.50 once to the fabric line; tape, sewing, hooks, lining keep the plain metres (width cut)", () => {
    const a = lines(plain()), b = lines(plain({ patterned: true }));
    expect(q(b, "fabric")).toBe(Math.round((q(a, "fabric")! + 0.5) * 1e6) / 1e6);
    for (const k of ["tape", "work", "hooks"]) expect(q(b, k)).toBe(q(a, k));
    expect(ln(b, "fabric").why).toContain("+ 0.50 раппорт (ткань с рисунком)");
    expect(ln(b, "fabric").fx?.t).toMatch(/\+ \{r\}$/);
    const al = lines(plain({ lining: true })), bl = lines(plain({ lining: true, patterned: true }));
    expect(q(bl, "lining")).toBe(q(al, "lining"));
  });
  it("cut by height (several drops): still +0.50 once, not per drop", () => {
    const a = lines(plain({ cut: "height" }, 4, 2.6)), b = lines(plain({ cut: "height", patterned: true }, 4, 2.6));
    expect(q(b, "fabric")! - q(a, "fabric")!).toBeCloseTo(0.5, 6);
    expect(q(b, "tape")).toBe(q(a, "tape"));
    expect(q(b, "work")).toBe(q(a, "work"));
  });
  it("tulle with a pattern too; several windows of one fabric line → +0.50 once", () => {
    const t0 = lines(plain({ fabric: "Yildiz 102", role: "tulle" })), t1 = lines(plain({ fabric: "Yildiz 102", role: "tulle", patterned: true }));
    expect(q(t1, "fabric")! - q(t0, "fabric")!).toBeCloseTo(0.5, 6);
    const two = (patterned?: boolean): SmartInput => ({ positions: [{ openings: [{ width: 2, height: 2.6 }, { width: 2, height: 2.6 }], items: [{ type: "curtain", fabric: "Blek 24", ratio: 2, panels: 2, ...(patterned ? { patterned } : {}) }] }], montage: false });
    expect(q(lines(two(true)), "fabric")! - q(lines(two()), "fabric")!).toBeCloseTo(0.5, 6);
  });
  it("a plain fabric is unchanged (no «раппорт» in why, no {r} in fx)", () => {
    const r = lines(plain());
    expect(ln(r, "fabric").why).not.toContain("раппорт");
    expect(ln(r, "fabric").fx?.t).not.toContain("{r}");
  });
});

describe("metres typed by hand win", () => {
  it("fabricQty on the item: no repeat on top (plain and combined)", () => {
    expect(q(lines(plain({ patterned: true, fabricQty: 7 })), "fabric")).toBe(7);
    expect(q(lines(combo({ fabricQty: 8 })), "fabric")).toBe(8);
    expect(ln(lines(combo({ fabricQty: 8 })), "fabric").why).toContain("вручную");
  });
  it("a number typed in the editor stays on a refill with the flag on (nothing added on top)", () => {
    const input0 = combo({ fabric: "Paisley 12" });
    const [old] = positionsFromSmart(lines(input0), input0);
    old.blocks[0].lines.fabric.qty = 7.2;
    const input1 = combo({ fabric: "Paisley 12", patterned: true });
    const [fresh] = positionsFromSmart(lines(input1), input1);
    expect(fresh.blocks[0].lines.fabric.qty).toBe(7.4);
    expect(mergeHandEdits(fresh, old).blocks[0].lines.fabric.qty).toBe(7.2);
  });
});

describe("the registry slot «fabric.repeat»", () => {
  let before: string | undefined;
  beforeAll(() => { before = process.env.ESTIMATE_FORMULA_PARITY; process.env.ESTIMATE_FORMULA_PARITY = "1"; slotHits.clear(); });
  afterAll(() => { if (before === undefined) delete process.env.ESTIMATE_FORMULA_PARITY; else process.env.ESTIMATE_FORMULA_PARITY = before; });
  it("version 1 = если(с_рисунком; 0.5; 0), parity with the code, reached for plain and patterned fabrics", () => {
    expect(SLOT.get("fabric.repeat")?.seed).toBe("если(с_рисунком; 0.5; 0)");
    expect(ctxOf("с_рисунком")).toBe("pat");
    expect(ctxOf("ar_rakstu")).toBe("pat");
    for (const p of [undefined, true, false]) { expect(() => lines(combo({ patterned: p }))).not.toThrow(); expect(() => lines(plain({ patterned: p }))).not.toThrow(); }
    expect(slotHits.get("fabric.repeat")).toBeGreaterThan(0);
  });
  it("a changed formula applies (0.6 for a patterned fabric) and is named in «why»", () => {
    const rules = { ...DEFAULT_RULES, formulas: { "fabric.repeat": { text: "если(с_рисунком; 0.6; 0)", version: 2 } } };
    const r = lines(combo(), rules);
    expect(q(r, "fabric")).toBe(7.5);
    expect(ln(r, "fabric").why).toContain("версия 2");
    expect(q(lines(combo({ patterned: false }), rules), "fabric")).toBe(6.9);
  });
});

describe("«с рисунком» from words (both parse paths) and the assistant", () => {
  const TEXT = "Гостиная, карниз 4.50, высота 2.70, портьеры Paisley 12 с рисунком, сборка 1:2, пара, ширина рулона 3 м. До 2,10 основная, остальное бархат Magic Velvet 2213, с бахромой, на подкладке Odere BO";
  it("the words", () => {
    for (const s of ["IKS 968A с рисунком", "ткань с раппортом 64 см", "audums ar rakstu", "zīmējums", "рисунок крупный"]) expect(saysPattern(s), s).toBe(true);
    for (const s of ["как на рисунке", "размеры по рисунку", "штора однотонная"]) expect(saysPattern(s), s).toBe(false);
  });
  it("simple parser: «портьеры IKS 968A с рисунком» → patterned → +0.50", () => {
    const out = roughParse("Гостиная 2.40 × 2.60, портьеры IKS 968A с рисунком, пара, 1:2");
    expect(out.positions[0].blocks[0]).toMatchObject({ fabric: "IKS 968A", patterned: true });
    const input = smartInputFromParse(out);
    expect((input.positions[0].items[0] as CurtainItem).patterned).toBe(true);
    const plainOut = roughParse("Гостиная 2.40 × 2.60, портьеры Blek 24, пара, 1:2");
    const a = suggestLines(smartInputFromParse(plainOut), CATALOG, DEFAULT_RULES);
    const withPat = roughParse("Гостиная 2.40 × 2.60, портьеры Blek 24 с рисунком, пара, 1:2");
    const b = suggestLines(smartInputFromParse(withPat), CATALOG, DEFAULT_RULES);
    expect(q(b, "fabric")! - q(a, "fabric")!).toBeCloseTo(0.5, 6);
  });
  it("simple parser on the combined curtain text → the main fabric 7.40", () => {
    const input = smartInputFromParse(roughParse(TEXT));
    const r = suggestLines(input, CATALOG, DEFAULT_RULES);
    expect(q(r, "fabric")).toBe(7.4);
    expect(q(r, "bottom")).toBe(9.2);
  });
  it("model path: «IKS 968A с рисунком» marks the IKS block, not the tulle", () => {
    const out = EstimateParseOutput.parse({ positions: [{ widthM: 4.5, heightM: 2.7, blocks: [{ kind: "tulle", fabric: "Serim 28" }, { kind: "curtain", fabric: "IKS 968A" }] }] });
    const fixed = checkModelOutput(out, "Гостиная 4.50 на 2.70: тюль Serim 28, плотные IKS 968A с рисунком, пара");
    expect(fixed.positions[0].blocks.map((b) => b.patterned ?? null)).toEqual([null, true]);
  });
  it("model path: the model's «patterned» without a word in the text is dropped; «без рисунка» → false", () => {
    const out = EstimateParseOutput.parse({ positions: [{ widthM: 2.4, heightM: 2.6, blocks: [{ kind: "curtain", fabric: "Blek 24", patterned: true }] }] });
    expect(checkModelOutput(out, "2.40 на 2.60, Blek 24 пара").positions[0].blocks[0].patterned ?? null).toBeNull();
    const out2 = EstimateParseOutput.parse({ positions: [{ widthM: 4.5, heightM: 2.7, blocks: [{ kind: "curtain", fabric: "IKS 968A" }] }] });
    const fixed = checkModelOutput(out2, "4.50 на 2.70, IKS 968A без рисунка, пара");
    expect(fixed.positions[0].blocks[0].patterned).toBe(false);
    expect((smartInputFromParse(fixed).positions[0].items[0] as CurtainItem).patterned).toBe(false);
  });
  it("one fabric in the text, the words in another sentence → that fabric", () => {
    const out = EstimateParseOutput.parse({ positions: [{ widthM: 2.4, heightM: 2.6, blocks: [{ kind: "curtain", fabric: "Blek 24" }] }] });
    expect(applyPatternFacts("2.40 на 2.60, Blek 24 пара. Ткань с раппортом", out).positions[0].blocks[0].patterned).toBe(true);
  });
  it("assistant setItem «patterned» sets the flag on the curtain item", () => {
    const it: CurtainItem = { type: "curtain", fabric: "IKS 968A" };
    setItemFields(it, { patterned: true });
    expect(it.patterned).toBe(true);
    setItemFields(it, { patterned: false });
    expect(it.patterned).toBe(false);
  });
});
