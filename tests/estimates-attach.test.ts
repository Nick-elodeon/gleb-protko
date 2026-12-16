/**
 * №439: a lining (Odere BO) and a sewn-on decorative tape of a dense curtain are lines of THAT curtain's block, not rows of
 * «Карниз и монтаж»; a cornice stays among the extras; several dense curtains and none named → the first one + a «Проверьте» text.
 */
import { describe, expect, it } from "vitest";
import { applyOps, pinOps, type ModelOp } from "@/lib/estimates/assistant-ops";
import { fillDoc, mergeHandEdits, refillPosition, smartPositionOf } from "@/lib/estimates/fill";
import { calcEstimate } from "@/lib/estimates/calc";
import { newDoc } from "@/lib/estimates/blank";
import { DEFAULT_RULES } from "@/lib/estimates/rules";
import { attachedTo } from "@/lib/estimates/ui";
import { SMART_CATALOG_SEED, type SmartInput } from "@/lib/estimates/smart";
import seed from "@/lib/estimates/seed-catalog.json";
import type { CatalogItem, EstimateDoc } from "@/lib/estimates/types";

const CATALOG = [...SMART_CATALOG_SEED.map((x) => ({ ...x, id: x.code })), ...(seed as { items: Omit<CatalogItem, "id">[] }).items.map((i) => ({ ...i, id: i.code }))] as CatalogItem[];
const R = DEFAULT_RULES;
const env = { rules: R, catalog: CATALOG };

function doc(items: SmartInput["positions"][number]["items"]): EstimateDoc {
  const d = newDoc({ number: "439" }); d.positions = [];
  return fillDoc({ montage: true, positions: [{ title: "Гостиная", windows: 1, openings: [{ width: 3, height: 2.6 }], items }] }, R, CATALOG, d).doc;
}
const one = () => doc([{ type: "curtain", fabric: "Serim 28", role: "tulle", ratio: 2, panels: 1 }, { type: "curtain", fabric: "IKS 968A", ratio: 2, panels: 2 }, { type: "cornice", profile: "KS balts" }]);
const add = (d: EstimateDoc, o: Record<string, unknown>) => pinOps(d, [{ op: "addLine", pos: 1, variant: "", qty: 4, unit: "m", priceEur: 25, ...o } as Extract<ModelOp, { op: "addLine" }>]);

describe("lining / trim go into the curtain's block", () => {
  it("«Odere BO» lands in the dense curtain block (the only dense one), not in extras", async () => {
    const d = one();
    const before = d.positions[0].extras.length;
    const ops = add(d, { name: "Odere BO" });
    const out = await applyOps(d, ops, env);
    const p = out.positions[0];
    expect(p.extras.length).toBe(before + 1);
    const e = p.extras.at(-1)!;
    expect(e.attach).toEqual({ block: p.blocks[1].id, as: "lining" });
    expect(attachedTo(p, e)).toBe(1);
    expect(calcEstimate(out, R, CATALOG).total).toBeGreaterThan(calcEstimate(d, R, CATALOG).total);
  });

  it("the decorative tape naming the curtain goes into that block as a trim", async () => {
    const d = one();
    const ops = add(d, { name: "Декоративная лента AT.557B Quartz (для плотных штор IKS 968A)" });
    const e = (await applyOps(d, ops, env)).positions[0].extras.at(-1)!;
    expect(e.attach?.as).toBe("trim");
    expect(e.attach?.block).toBe(d.positions[0].blocks[1].id);
  });

  it("a cornice, brackets and montage stay in «Карниз и монтаж»", async () => {
    const d = one();
    for (const name of ["Sliede KS balts", "Кронштейны потолочные", "Карниз потолочный"]) {
      const e = (await applyOps(d, add(d, { name }), env)).positions[0].extras.at(-1)!;
      expect(e.attach ?? null).toBeNull();
    }
  });

  it("two dense curtains and none named → the first one and a «Проверьте» text; a named one is taken without asking", () => {
    const d = doc([{ type: "curtain", fabric: "IKS 968A", ratio: 2, panels: 2 }, { type: "curtain", fabric: "MV 2282", ratio: 2, panels: 2 }, { type: "cornice", profile: "KS balts" }]);
    const amb = add(d, { name: "Odere BO" })[0] as { check?: string; attachBlock?: string };
    expect(amb.attachBlock).toBe(d.positions[0].blocks[0].id);
    expect(amb.check).toMatch(/IKS 968A/);
    const named = add(d, { name: "Odere BO для MV 2282" })[0] as { check?: string; attachBlock?: string };
    expect(named.attachBlock).toBe(d.positions[0].blocks[1].id);
    expect(named.check).toBeUndefined();
  });

  it("a hand-added lining follows its block over a refill; removing the block removes it", async () => {
    const d = one();
    const out = await applyOps(d, add(d, { name: "Odere BO" }), env);
    const p = out.positions[0];
    const merged = mergeHandEdits(refillPosition(p, smartPositionOf(p), R, CATALOG, true).position, p);
    const e = merged.extras.find((x) => x.name === "Odere BO")!;
    expect(e.attach?.block).toBe(merged.blocks[1].id);
    const gone = await applyOps(out, pinOps(out, [{ op: "removeLine", pos: 1, line: "b2" } as Extract<ModelOp, { op: "removeLine" }>]), env);
    expect(gone.positions[0].extras.some((x) => x.name === "Odere BO")).toBe(false);
  });

  it("the smart fill puts the lining of a lined curtain into its block", () => {
    const d = doc([{ type: "curtain", fabric: "IKS 968A", ratio: 2, panels: 2, lining: true }, { type: "cornice", profile: "KS balts" }]);
    const p = d.positions[0];
    const l = p.extras.find((x) => x.attach?.as === "lining");
    expect(l).toBeTruthy();
    expect(attachedTo(p, l!)).toBe(0);
    expect(p.extras.filter((x) => !x.attach).some((x) => /odere/i.test(x.name))).toBe(false);
  });
});
