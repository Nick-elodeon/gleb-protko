import { describe, expect, it } from "vitest";
import { EstimateParseInput } from "@/lib/estimates/parse";
import { SUPPLIER_SEEDS, supplierRows } from "@/lib/estimates/supplier-price/seed";

// Regression 21.12: the supplier price lists grew the fabric catalog past 200 names and every new estimate failed
// with «fabrics: не больше 200 элементов». The catalog must always fit the parser input.
describe("parser input accepts the whole fabric catalog", () => {
  it("every supplier seed together fits", () => {
    const names = SUPPLIER_SEEDS.flatMap((f) => supplierRows(f).filter((r) => r.kind === "fabric").map((r) => r.name));
    expect(names.length).toBeGreaterThan(200);
    const r = EstimateParseInput.safeParse({ text: "Гостиная, окно 2.5 на 2.6, шторы", fabrics: names });
    expect(r.success).toBe(true);
  });
  it("leaves room to grow (any size)", () => {
    const n = SUPPLIER_SEEDS.reduce((a, f) => a + supplierRows(f).length, 0);
    const r = EstimateParseInput.safeParse({ text: "Окно 2 на 2", fabrics: Array.from({ length: Math.max(n * 20, 20000) }, (_, i) => `t${i}`) });
    expect(r.success).toBe(true);
  });
});
