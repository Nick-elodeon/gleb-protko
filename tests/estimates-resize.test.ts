/**
 * Owner 15.12, смета №437: «я заменил размеры окна, но это не повлияло на формулы никак». The window size typed in the editor
 * (Loga platums / augstums, Karniz, Logu skaits) is the source of truth: the stored smart input follows it, every line and its ƒ
 * is recomputed (curtain, tulle railroaded, roman, supplier blind re-priced, cornice), a hand price / name / hand-typed cornice
 * length stays, «Подобрать строки» uses the edited size.
 */
import { describe, it, expect } from "vitest";
import { fillDoc, refillPosition, resizeInput, smartPositionOf, smartPositionWithSize } from "@/lib/estimates/fill";
import { repriceBlinds } from "@/lib/suppliers/blinds";
import { supplierFx, sellCents } from "@/lib/suppliers/formula";
import { calcEstimate } from "@/lib/estimates/calc";
import { newDoc } from "@/lib/estimates/blank";
import { DEFAULT_RULES } from "@/lib/estimates/rules";
import { evalFormula, renderFx, withValues, type Fx } from "@/lib/estimates/formula";
import { SMART_CATALOG_SEED, type SmartInput, type SmartPosition } from "@/lib/estimates/smart";
import seed from "@/lib/estimates/seed-catalog.json";
import type { CatalogItem, PositionInput, SupplierLink } from "@/lib/estimates/types";

const CATALOG = [...SMART_CATALOG_SEED.map((x) => ({ ...x, id: x.code })), ...(seed as { items: Omit<CatalogItem, "id">[] }).items.map((i) => ({ ...i, id: i.code }))] as CatalogItem[];

const start = (pos: SmartPosition): PositionInput => { const d = newDoc({ number: "1" }); d.positions = []; return fillDoc({ positions: [pos], montage: true } as SmartInput, DEFAULT_RULES, CATALOG, d).doc.positions[0]; };
/** What the editor does: the typed fields, then the server's recompute. */
const resize = (p: PositionInput, size: { width?: number; height?: number; cornice?: number | null; windows?: number }): PositionInput => {
  const q = structuredClone(p);
  Object.assign(q, size);
  return refillPosition(q, smartPositionOf(q), DEFAULT_RULES, CATALOG, true).position;
};
const fabricOf = (p: PositionInput) => p.blocks[0].lines.fabric;
const fxOk = (qty: number | null, fx: Fx | null) => { expect(fx).not.toBeNull(); expect(evalFormula(renderFx(fx!))).toBeCloseTo(qty!, 2); };

describe("curtain: window width / height change", () => {
  const base = () => start({ title: "Zāle", windows: 1, openings: [{ width: 2.36, height: 2.5 }], items: [{ type: "curtain", fabric: "Blek 24", ratio: 2, panels: 2 }, { type: "cornice", profile: "KS balts" }] });
  it("every line and its ƒ show the new W / H", () => {
    const p = base();
    expect(fabricOf(p).fx!.v.W).toBe(2.36);
    const q = resize(p, { width: 3.78, height: 2.6 });
    expect(q.width).toBe(3.78); expect(q.height).toBe(2.6);
    expect(fabricOf(q).fx!.v.W).toBe(3.78);
    expect(fabricOf(q).qty).not.toBe(fabricOf(p).qty);
    for (const k of ["fabric", "work", "tape", "hooks"] as const) {
      const l = q.blocks[0].lines[k];
      expect(l.fx).not.toBeNull();
      fxOk(l.qty, l.fx);
    }
    expect(q.blocks[0].lines.work.fx!.v.H).toBe(2.6);
    expect((q.smart!.input as unknown as SmartPosition).openings[0]).toEqual({ width: 3.78, height: 2.6 });
    // the calculator shows the same formula (not dropped as stale)
    const d = newDoc({ number: "1" }); d.positions = [q];
    expect(calcEstimate(d, DEFAULT_RULES, CATALOG).positions[0].blocks[0].lines[0].f?.text).toContain("3.78");
  });
  it("«Подобрать строки» uses the edited size, not the stored one", () => {
    const p = base();
    p.width = 3.78;
    expect(smartPositionOf(p).openings[0].width).toBe(3.78);
    expect(refillPosition(p, smartPositionOf(p), DEFAULT_RULES, CATALOG, true).position.blocks[0].lines.fabric.fx!.v.W).toBe(3.78);
  });
  it("a hand price and a hand name stay, a stale quantity does not", () => {
    const p = base();
    p.blocks[0].lines.fabric.price = 1234; p.blocks[0].lines.fabric.name = "Blek 24 col 99";
    p.blocks[0].lines.work.price = 777;
    const q = resize(p, { width: 3.78 });
    expect(fabricOf(q).price).toBe(1234); expect(fabricOf(q).name).toBe("Blek 24 col 99");
    expect(q.blocks[0].lines.work.price).toBe(777);
    expect(fabricOf(q).qty).toBe(refillPosition(structuredClone(p), { ...smartPositionOf({ ...structuredClone(p), width: 3.78 }) }, DEFAULT_RULES, CATALOG, true).position.blocks[0].lines.fabric.qty);
    expect(fabricOf(q).fx!.v.W).toBe(3.78);
  });
  it("a hand-typed quantity stays; an edited coefficient stays and the size under it is the new one", () => {
    const p = base();
    p.blocks[0].lines.hooks.qty = 99; // typed number
    const fab = p.blocks[0].lines.fabric;
    const fx = withValues(fab.fx as Fx, { a: 0.3 });
    fab.fx = fx; fab.qty = evalFormula(renderFx(fx));
    const q = resize(p, { width: 3.78 });
    expect(q.blocks[0].lines.hooks.qty).toBe(99);
    expect(fabricOf(q).fx!.v).toMatchObject({ W: 3.78, a: 0.3 });
    fxOk(fabricOf(q).qty, fabricOf(q).fx);
  });
});

describe("tulle (railroaded), roman, several openings", () => {
  it("tulle cut by width: fabric ⌈W × k + a⌉ follows the new width", () => {
    const p = start({ openings: [{ width: 1.55, height: 2.4 }], items: [{ type: "curtain", fabric: "Yildiz 1", role: "tulle", ratio: 2, panels: 1 }] });
    const q = resize(p, { width: 2.98 });
    expect(fabricOf(p).fx!.v.W).toBe(1.55);
    expect(fabricOf(q).fx!.v.W).toBe(2.98);
    expect(fabricOf(q).qty).toBe(Math.ceil((2.98 * 2 + (fabricOf(q).fx!.v.a as number)) * 10) / 10);
    expect(q.blocks[0].lines.tape.fx!.v.A).toBe(fabricOf(q).qty);
  });
  it("roman: fabric ⌈W + a⌉ and sewing W × H follow the size", () => {
    const p = start({ openings: [{ width: 1.2, height: 1.5 }], items: [{ type: "roman", fabric: "Blek 43 col 04", sewingRate: 2850 }] });
    const q = resize(p, { width: 1.8, height: 1.9 });
    expect(fabricOf(q).fx!.v.W).toBe(1.8);
    expect(q.blocks[0].lines.work.fx!.v).toMatchObject({ W: 1.8, H: 1.9 });
    expect(q.blocks[0].lines.work.qty).toBe(Math.round(1.8 * 1.9 * 100) / 100);
  });
  it("several openings: the main one follows the window, a sub-opening keeps its own width (height follows when it was the same)", () => {
    const input: SmartPosition = { openings: [{ width: 0.715, height: 2.5 }, { width: 0.715, height: 2.5 }, { width: 1.1, height: 1.2 }], items: [] };
    const p = { ...start({ openings: [{ width: 1, height: 1 }], items: [] }), width: 0.9, height: 2.7, smart: { input: input as unknown as Record<string, unknown>, assumptions: [] } } as PositionInput;
    expect(resizeInput(input, p).input.openings).toEqual([{ width: 0.9, height: 2.7 }, { width: 0.715, height: 2.7 }, { width: 1.1, height: 1.2 }]);
  });
});

describe("cornice follows the window width unless typed", () => {
  const pos = (): SmartPosition => ({ openings: [{ width: 2.36, height: 2.5 }], items: [{ type: "curtain", fabric: "Blek 24", ratio: 2, panels: 2 }, { type: "cornice", profile: "KS balts" }] });
  const rail = (p: PositionInput) => p.extras.find((e) => e.rail)!;
  it("auto cornice: the rail is the new window width", () => {
    const p = start(pos());
    expect(p.cornice).toBeNull();
    expect(rail(p).qty).toBe(2.36);
    const q = resize(p, { width: 3.78 });
    expect(rail(q).qty).toBe(3.78);
    expect(rail(q).fx!.v.L).toBe(3.78);
  });
  it("a hand-typed cornice length stays when the width changes; cleared → follows again", () => {
    const p = start(pos());
    const typed = resize(p, { cornice: 3.0 });
    expect(rail(typed).qty).toBe(3);
    const q = resize(typed, { width: 3.78 });
    expect(q.cornice).toBe(3);
    expect(rail(q).qty).toBe(3);
    const cleared = resize(q, { cornice: null });
    expect(rail(cleared).qty).toBe(3.78);
  });
  it("the cornice in the description (length said) is the typed one", () => {
    const p = start({ ...pos(), items: [pos().items[0], { type: "cornice", profile: "KS balts", length: 2.6 }] });
    expect(p.cornice).toBe(2.6);
    expect(rail(resize(p, { width: 3.78 })).qty).toBe(2.6);
  });
});

describe("supplier blind re-priced for the new size", () => {
  const link = (over: Partial<SupplierLink> = {}): SupplierLink => ({ supplier: "zaluzi", product: "1-2-3-4", title: "Рольшторы · Mini", choices: { "6": "500" }, choiceText: "50-0001", w: 1, h: 1.6, purchase: 6178, list: null, source: "live", at: "2026-12-14T09:14:00.000Z", fx: supplierFx(6178), ...over });
  const asked: [number, number][] = [];
  const priceFn = async (_s: string, _k: string, choices: Record<string, string>, w: number, h: number) => { asked.push([w, h]); return { purchase: Math.round(w * h * 5000), list: null, allowed: true, source: "live" as const, at: "2026-12-15T10:00:00.000Z", choices }; };
  const blind = () => start({ openings: [{ width: 1, height: 1.6 }], items: [{ type: "blind", blind: "rullo", price: sellCents(6178), supplier: link() }] });
  it("a linked blind is asked again for the new size; line price, link size and ƒ follow", async () => {
    const p = blind();
    p.width = 1.5; p.height = 2;
    const { input, before } = smartPositionWithSize(p);
    expect(await repriceBlinds(input, before, { rules: DEFAULT_RULES, priceFn })).toBe(1);
    expect(asked.at(-1)).toEqual([1.5, 2]);
    const q = refillPosition(p, input, DEFAULT_RULES, CATALOG, true).position;
    const e = q.extras.find((x) => x.supplier)!;
    expect(e.supplier).toMatchObject({ w: 1.5, h: 2, purchase: 15000, at: "2026-12-15T10:00:00.000Z" });
    expect(e.price).toBe(sellCents(15000));
    expect(e.supplier!.fx!.v.p).toBe(150);
  });
  it("a price typed by hand over the supplier's, and a link with a size of its own, are not re-priced", async () => {
    const hand = blind();
    hand.extras.find((x) => x.supplier)!.price = 20000;
    hand.width = 1.5;
    const a = smartPositionWithSize(hand);
    expect(await repriceBlinds(a.input, a.before, { rules: DEFAULT_RULES, priceFn })).toBe(0);
    const own = start({ openings: [{ width: 1.2, height: 1.6 }], items: [{ type: "blind", blind: "rullo", price: sellCents(6178), supplier: link() }] }); // link 1 × 1.6, window 1.2
    own.width = 2;
    const b = smartPositionWithSize(own);
    expect(await repriceBlinds(b.input, b.before, { rules: DEFAULT_RULES, priceFn })).toBe(0);
  });
  it("a size the supplier refuses keeps the old price and asks", async () => {
    const p = blind(); p.width = 9;
    const { input, before } = smartPositionWithSize(p);
    await repriceBlinds(input, before, { rules: DEFAULT_RULES, priceFn: async (_s, _k, c) => ({ purchase: null, list: null, allowed: false, source: "live", at: "x", choices: c }) });
    const q = refillPosition(p, input, DEFAULT_RULES, CATALOG, true);
    expect(q.position.extras.find((x) => x.supplier)!.price).toBe(sellCents(6178));
    expect(q.result.assumptions.some((a) => a.key === "blind_price")).toBe(true);
  });
});
