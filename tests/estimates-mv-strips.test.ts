/**
 * MV (Magic Velvet) is a NARROW velvet, roll 1.40 m (owner 15.12, смета №437): the curtain's fabric is turned (railroaded) and the
 * height takes ⌈(H + allowance) ÷ 1.40⌉ widths of the roll sewn together: ⌈W × k + a × n⌉₀.₁ × strips; the sewing gets the horizontal
 * join seams (strips − 1) × one strip's length; the tape stays ONE length. Never vertical drops «(H + 0.2) × n». Roman MV unchanged (№427).
 */
import { describe, it, expect } from "vitest";
import { suggestLines, type SmartInput, type SmartLine } from "@/lib/estimates/smart";
import { evalFormula, renderFx } from "@/lib/estimates/formula";
import seed from "@/lib/estimates/seed-catalog.json";
import type { CatalogItem } from "@/lib/estimates/types";

const CATALOG: CatalogItem[] = (seed as { items: Omit<CatalogItem, "id">[] }).items.map((x, i) => ({ id: String(i), ...x }) as CatalogItem);
const mv = (openings: { width: number; height: number }[], fabric = "MV 2282"): SmartLine[] =>
  suggestLines({ positions: [{ openings, items: [{ type: "curtain", fabric, ratio: 2, panels: 2 }] }] } as SmartInput, CATALOG).positions[0].lines;
const by = (l: SmartLine[], k: string) => l.find((x) => x.kind === k)!;

describe("MV curtain: turned fabric, strips of the 1.40 roll", () => {
  it("№437: pair 0.715 + 0.715 = W 1.43, k 2, H 2.494 → 2 strips: ⌈1.43×2 + 0.26⌉ = 3.2 × 2 = 6.4 m, join seam 3.2 m", () => {
    const l = mv([{ width: 1.43, height: 2.494 }]);
    const f = by(l, "fabric"), w = by(l, "work"), t = by(l, "tape");
    expect(f.qty).toBe(6.4);
    expect(f.fx!.v.s).toBe(2);
    expect(evalFormula(renderFx(f.fx!))).toBe(6.4);
    expect(f.why).toMatch(/MV — узкий бархат 1\.4 м: ткань переворачиваем, по высоте нужно 2 ширины рулона/);
    expect(t.qty).toBe(3.3); // one strip + 0.1, not × strips
    // sewing: usual H × 4 + tape × passes, plus (2 − 1) × 3.2 join
    expect(w.qty).toBeCloseTo(2.494 * 4 + 3.3 * 3 + 3.2, 2);
    expect(evalFormula(renderFx(w.fx!))).toBeCloseTo(w.qty, 2);
    expect(w.why).toMatch(/швы между ширинами рулона/);
  });
  it("H + allowance ≤ 1.40 → one strip (no join seam)", () => {
    const l = mv([{ width: 1.2, height: 1.1 }]);
    expect(by(l, "fabric").fx!.v.s).toBeUndefined();
    expect(by(l, "fabric").qty).toBe(2.7);
    expect(by(l, "work").fx!.v.j).toBeUndefined();
  });
  it("H 2.9 → 3 strips", () => {
    const l = mv([{ width: 1.5, height: 2.9 }]);
    const f = by(l, "fabric");
    expect(f.fx!.v.s).toBe(3);
    expect(f.qty).toBe(9.9);
    expect(by(l, "work").fx!.v.x).toBe(2);
  });
  it("«mv» in any case is the same narrow velvet; a wide fabric is untouched", () => {
    expect(by(mv([{ width: 1.5, height: 2.5 }], "Mv 2282"), "fabric").fx!.v.s).toBe(2);
    const wide = by(mv([{ width: 1.5, height: 2.5 }], "Blek 24"), "fabric");
    expect(wide.fx!.v.s).toBeUndefined();
  });
  it("roman MV stays (№427): ⌈2.70 + 0.32⌉ × 2 strips", () => {
    const r = suggestLines({ positions: [{ openings: [{ width: 2.7, height: 2.2 }], items: [{ type: "roman", fabric: "MV 2282", sewingRate: 2850 }] }] } as SmartInput, CATALOG).positions[0].lines;
    expect(r[0].qty).toBe(6.1);
  });
});
