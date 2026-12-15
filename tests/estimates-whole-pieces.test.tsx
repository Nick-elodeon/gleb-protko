/**
 * Owner 15.12 (screenshot «Furnitūra āķi 56,7 шт.»): «как ты поставишь 0.7 крючка?». Pieces are whole: the smart fill and the
 * calculator round hooks up per curtain panel (a pair rounds each panel), price × the whole quantity; metres stay decimal; a number
 * typed by hand is kept; an old estimate gets whole hooks on its next refill. The formula card says «↑ округлено до целых».
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { suggestLines, SMART_CATALOG_SEED, type SmartInput } from "@/lib/estimates/smart";
import { autoQuantities, calcEstimate, extraAutoQty } from "@/lib/estimates/calc";
import { fillDoc, refillPosition, smartPositionOf } from "@/lib/estimates/fill";
import { newDoc, newExtra, newPosition } from "@/lib/estimates/blank";
import { DEFAULT_RULES } from "@/lib/estimates/rules";
import { evalFormula, renderFx } from "@/lib/estimates/formula";
import { FxCard } from "@/components/estimates/fx";
import seed from "@/lib/estimates/seed-catalog.json";
import type { CatalogItem } from "@/lib/estimates/types";

const CATALOG = [...SMART_CATALOG_SEED.map((x) => ({ ...x, id: x.code })), ...(seed as { items: Omit<CatalogItem, "id">[] }).items.map((i) => ({ ...i, id: i.code }))] as CatalogItem[];
const lineOf = (inp: SmartInput, kind: string) => suggestLines(inp, CATALOG).positions[0].lines.filter((l) => l.kind === kind);

describe("pieces are whole", () => {
  it("hooks 3.78 m × 15 = 56.7 → 57 on one panel; its formula gives 57 and the price is × 57", () => {
    const [h] = lineOf({ positions: [{ openings: [{ width: 3.78, height: 2.5 }], items: [{ type: "curtain", fabric: "Serim 28", role: "tulle", ratio: 2, panels: 1 }] }] }, "hooks");
    expect(h.qty).toBe(57);
    expect(h.fx!.t).toBe("⌈{W} × {h}⌉");
    expect(evalFormula(renderFx(h.fx!))).toBe(57);
    expect(h.sum).toBe(57 * h.price);
  });
  it("a pair rounds each panel: 3.78 → 2 × ⌈1.89 × 15⌉ = 2 × 29 = 58", () => {
    const [h] = lineOf({ positions: [{ openings: [{ width: 3.78, height: 2.5 }], items: [{ type: "curtain", fabric: "Blek 24", ratio: 2, panels: 2 }] }] }, "hooks");
    expect(h.qty).toBe(58);
    expect(h.fx!.t).toBe("⌈{W} ÷ {N} × {h}⌉ × {N}");
    expect(evalFormula(renderFx(h.fx!))).toBe(58);
  });
  it("two windows of different widths: each panel of each window rounded", () => {
    const [h] = lineOf({ positions: [{ openings: [{ width: 1.51, height: 2.5 }, { width: 1.23, height: 2.5 }], items: [{ type: "curtain", fabric: "Blek 24", ratio: 2, panels: 2 }] }] }, "hooks");
    expect(h.qty).toBe(2 * Math.ceil(0.755 * 15) + 2 * Math.ceil(0.615 * 15)); // 2 × 12 + 2 × 10
    expect(evalFormula(renderFx(h.fx!))).toBe(h.qty);
  });
  it("metres stay decimal (fabric, tape, sewing, rails)", () => {
    const lines = suggestLines({ positions: [{ openings: [{ width: 3.78, height: 2.494 }], items: [{ type: "curtain", fabric: "MV 2282", ratio: 1.7, panels: 2 }, { type: "cornice", profile: "KS balts" }] }] }, CATALOG).positions[0].lines;
    const metres = lines.filter((l) => l.unit === "m");
    expect(metres.length).toBeGreaterThan(2);
    expect(metres.some((l) => !Number.isInteger(l.qty))).toBe(true);
    for (const l of lines.filter((x) => x.unit === "gab.")) expect(Number.isInteger(l.qty), l.name).toBe(true);
  });
  it("the calculator: hooks of a typed block are whole; a piece row with an automatic quantity rounds up, a metre row does not", () => {
    expect(autoQuantities({ kind: "tulle", fold: null }, { cornice: null, width: 3.78, height: 2.5 }, DEFAULT_RULES).hooks).toBe(57);
    const p = { cornice: null, width: 3.38, height: 2.5 };
    expect(extraAutoQty({ auto: { base: "width", k: 2.5, add: 0 }, unit: "gab." }, p)).toBe(9); // 8.45
    expect(extraAutoQty({ auto: { base: "width", k: 2.5, add: 0 }, unit: "m" }, p)).toBe(8.45);
  });
  it("a number typed by hand is not touched", () => {
    const d = newDoc({ number: "1" });
    d.positions = [newPosition({ width: 3.78, height: 2.5, extras: [newExtra({ name: "Āķi", qty: 56.7, unit: "gab.", price: 6 })] })];
    expect(calcEstimate(d, DEFAULT_RULES, CATALOG).positions[0].extras[0].qty).toBe(56.7);
  });
  it("an old estimate with 56.7 hooks gets 57 on its next refill; a hand-typed count stays", () => {
    const d = newDoc({ number: "1" }); d.positions = [];
    const p = fillDoc({ positions: [{ title: "x", windows: 1, openings: [{ width: 3.78, height: 2.5 }], items: [{ type: "curtain", fabric: "Serim 28", role: "tulle", ratio: 2, panels: 1 }] }], montage: true } as SmartInput, DEFAULT_RULES, CATALOG, d).doc.positions[0];
    const old = structuredClone(p);
    const h = old.blocks[0].lines.hooks;
    h.qty = 56.7; h.sv = { ...h.sv!, qty: 56.7 }; h.fx = { t: "{W} × {h}", v: { W: 3.78, h: 15 }, k: { h: "smart:hooksPerM" } };
    expect(refillPosition(old, smartPositionOf(old), DEFAULT_RULES, CATALOG, true).position.blocks[0].lines.hooks.qty).toBe(57);
    const typed = structuredClone(old); typed.blocks[0].lines.hooks.qty = 60;
    expect(refillPosition(typed, smartPositionOf(typed), DEFAULT_RULES, CATALOG, true).position.blocks[0].lines.hooks.qty).toBe(60);
  });
  it("the card says «↑ округлено до целых» for a whole-rounded count, not for metres up to 0.1", () => {
    const card = (t: string, v: Record<string, number>) => renderToStaticMarkup(<FxCard f={{ text: renderFx({ t, v }), hand: false, fx: { t, v } }} value={evalFormula(renderFx({ t, v }))} line="hooks" />);
    expect(card("⌈{W} ÷ {N} × {h}⌉ × {N}", { W: 3.78, N: 2, h: 15 })).toContain("↑ округлено до целых");
    expect(card("⌈{W} × {k} + {a}⌉₀.₁", { W: 2.4, k: 2, a: 0.18 })).not.toContain("округлено до целых");
  });
});
