/** Pure part of the estimate learning: the shape and its readable diff, worked-example similarity, client data out of examples. */
import { describe, it, expect } from "vitest";
import { newDoc, newExtra, newPosition } from "@/lib/estimates/blank";
import { DEFAULT_RULES } from "@/lib/estimates/rules";
import { diffShapes, sameRule, scrubText, shapeOf, similarity } from "@/lib/estimates/learn-shape";

const doc = () => {
  const d = newDoc({}, DEFAULT_RULES);
  d.positions = [newPosition({ room: "Virtuve", width: 2.4, height: 2.6, extras: [newExtra({ name: "Sliedes", variant: "KS, balts", qty: 5.2, unit: "m", price: 2000, rail: true })] })];
  d.positions[0].extras[0].sv = { name: "Sliedes", variant: "KS, balts", qty: 5.2, price: 2000, discount: 0 };
  d.positions[0].smart = { input: { openings: [{ width: 2.4, height: 2.6 }], items: [{ type: "cornice", profile: "KS balts", supplier: { x: 1 } }] }, assumptions: [] };
  return d;
};

describe("learning shape", () => {
  it("an untouched estimate has no diff; values typed by hand are spelled out", () => {
    const a = doc();
    expect(diffShapes(shapeOf(a), shapeOf(structuredClone(a)))).toEqual([]);
    const b = structuredClone(a);
    b.positions[0].extras[0].variant = "KS, melns";
    b.positions[0].extras[0].price = 2200;
    (b.positions[0].smart!.input as { items: Record<string, unknown>[] }).items[0].profile = "KS melns";
    b.positions[0].height = 2.8;
    const d = diffShapes(shapeOf(a), shapeOf(b));
    expect(d).toContain("Virtuve · Высота окна: «2.6» → «2.8»");
    expect(d.find((x) => x.includes("товар cornice 1"))).toMatch(/profile=KS balts.*→.*profile=KS melns/);
    expect(d.find((x) => x.includes("доп Sliedes"))).toMatch(/KS, melns.*22\.00 €.*\(вручную\)/);
    expect(d.join("\n")).not.toMatch(/supplier/);
  });
  it("positions added and removed are named with their contents", () => {
    const a = doc();
    const b = structuredClone(a);
    b.positions.push(newPosition({ room: "Guļamistaba", width: 1.8, height: 2.4 }));
    expect(diffShapes(shapeOf(a), shapeOf(b)).at(-1)).toMatch(/^Добавлена позиция «Guļamistaba»: .*Ширина окна=1\.8/);
    expect(diffShapes(shapeOf(b), shapeOf(a)).at(-1)).toMatch(/^Удалена позиция «Guļamistaba»/);
  });
  it("similar descriptions score higher; the same rule in other words is recognised", () => {
    const base = "кухня, окно 2.40×2.60, тюль Yildiz 102, карниз черный кс";
    expect(similarity(base, "спальня, тюль Yildiz 102, карниз черный кс 2.0")).toBeGreaterThan(similarity(base, "плиссе simple charcoal 1.2×1.5"));
    expect(sameRule("«черный кс» → Sliede KS, melns", "«Черный КС» — Sliede KS, melns.")).toBe(true);
    expect(sameRule("Высота из текста — высота окна", "Ткань без названия считается по цене")).toBe(false);
  });
  it("the client's name, phone and e-mail never reach an example", () => {
    const s = scrubText("Jānis Bērziņš, +371 29 123 456, j@x.lv: кухня 2.40×2.60", { name: "Jānis Bērziņš" });
    expect(s).not.toMatch(/Bērziņš|29 123 456|j@x\.lv/);
    expect(s).toMatch(/2\.40×2\.60/);
  });
});
