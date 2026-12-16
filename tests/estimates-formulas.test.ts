/**
 * «Правила расчёта» (owner 16.12), pure part: the formula language (functions, conditions, context words, RU / LV, words with spaces),
 * the registry (every seed reads and uses only its own words), PARITY — version 1 of every slot gives exactly the code's numbers on
 * thousands of random estimates (the parity check throws on the first difference) — and a changed formula changing a NEW estimate's
 * lines with its «why», a broken one falling back to the code.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { checkFormula, evalFormula, FormulaError, renderFx, wordsOf } from "@/lib/estimates/formula";
import { ctxOf } from "@/lib/estimates/formula-ctx";
import { exampleVars, formulaOf, SLOTS, slot, slotHits } from "@/lib/estimates/formulas/registry";
import { fxOfFormula, wordsFormula } from "@/lib/estimates/formulas/display";
import { suggestLines, SMART_CATALOG_SEED, type SmartInput, type SmartItem, type SmartPosition } from "@/lib/estimates/smart";
import { calcEstimate, autoQuantities } from "@/lib/estimates/calc";
import { DEFAULT_RULES } from "@/lib/estimates/rules";
import { DEFAULT_SMART_RULES } from "@/lib/estimates/smart/rules";
import { newBlock, newDoc, newExtra, newPosition } from "@/lib/estimates/blank";
import { sellBy } from "@/lib/suppliers/formula";
import { anwisSellBy, DEFAULT_ANWIS_RULES, anwisSell } from "@/lib/suppliers/anwis/formula";
import type { CatalogItem, EstimateRules } from "@/lib/estimates/types";
import seed from "@/lib/estimates/seed-catalog.json";

const CATALOG = [...SMART_CATALOG_SEED.map((x) => ({ ...x, id: x.code })), ...(seed as { items: Omit<CatalogItem, "id">[] }).items.map((i) => ({ ...i, id: i.code }))] as CatalogItem[];

describe("formula language: functions, conditions, context words", () => {
  it("округлить_вверх / округлить with and without a step, макс / мин, LV names", () => {
    expect(evalFormula("округлить_вверх(2.01)")).toBe(3);
    expect(evalFormula("округлить_вверх(4.98; 0.1)")).toBe(5);
    expect(evalFormula("округлить_вверх(1.31; 0,05)")).toBe(1.35);
    expect(evalFormula("округлить(2.5)")).toBe(3);
    expect(evalFormula("округлить(1.37; 0.05)")).toBe(1.35);
    expect(evalFormula("макс(2; 7; 3) + мин(4; 1)")).toBe(8);
    expect(evalFormula("noapaļot_uz_augšu(2.2) + maks(1; 2)")).toBe(5);
    expect(evalFormula("ceil(4.98)")).toBe(5); // the cell formulas typed before 16.12 keep their step 0.1
  });
  it("если(условие; да; нет) with comparisons, и / или / не; only the chosen branch is evaluated", () => {
    expect(evalFormula("если(2 > 1; 10; 20)")).toBe(10);
    expect(evalFormula("если(2 <= 1; 10; 20)")).toBe(20);
    expect(evalFormula("если(1.6 <= 1.6; 1; 0)")).toBe(1);
    expect(evalFormula("если(2 = 2 и 3 <> 4; 1; 0)")).toBe(1);
    expect(evalFormula("если(не 1 или 0; 1; 0)")).toBe(0);
    expect(evalFormula("ja(1 ≥ 1 un 2 ≠ 3; 5; 6)")).toBe(5);
    expect(evalFormula("если(1; 7; 1 / 0)")).toBe(7);
    expect(() => evalFormula("если(1; 2)")).toThrow(FormulaError);
  });
  it("context words: «_» or spaces, RU / LV / aliases; a word without a value here → noValue", () => {
    expect(ctxOf("ширина_рулона")).toBe("rw");
    expect(ctxOf("ruļļa_platums")).toBe("rw");
    expect(evalFormula("отрезы × ширина рулона", { drops: 4, rw: 1.4 })).toBe(5.6);
    expect(evalFormula("griezumi × ruļļa platums", { drops: 4, rw: 1.4 })).toBe(5.6);
    expect(evalFormula("если(бархат; ширина × сборка; 0)", { velvet: 1, W: 2, k: 1.5 })).toBe(3);
    try { evalFormula("отрезы × 2"); expect.unreachable(); } catch (e) { expect((e as FormulaError).code).toBe("noValue"); }
    try { checkFormula("отрзы × 2"); expect.unreachable(); } catch (e) { expect((e as FormulaError).code).toBe("word"); expect((e as FormulaError).hint).toBe("отрезы"); }
    expect(wordsOf("если(подгиб > 0; высота; ширина рулона)")).toEqual(["hem", "H", "rw"]);
  });
  it("display: RU words with spaces; as an automatic cell formula with the numbers of the place", () => {
    expect(wordsFormula("округлить_вверх(ширина*сборка+припуск*окна;0,1)")).toBe("округлить_вверх(ширина × сборка + припуск × окна; 0.1)");
    expect(wordsFormula("отрезы × ширина_рулона", "lv")).toBe("griezumi × ruļļa platums");
    const fx = fxOfFormula("полотна × округлить_вверх(ширина ÷ полотна × крючков_на_метр)", { n: 2, W: 3.38, hpm: 15 });
    expect(renderFx(fx)).toBe("2 × округлить_вверх(3.38 ÷ 2 × 15)");
    expect(evalFormula(renderFx(fx))).toBe(52);
  });
});

describe("registry", () => {
  it("every seed reads, uses only its own words and evaluates on the example", () => {
    for (const s of SLOTS) {
      expect(() => checkFormula(s.seed), s.key).not.toThrow();
      for (const w of wordsOf(s.seed)) expect(s.words, `${s.key}: ${w}`).toContain(w);
      expect(Number.isFinite(evalFormula(s.seed, exampleVars(s.key))), s.key).toBe(true);
    }
    expect(new Set(SLOTS.map((s) => s.key)).size).toBe(SLOTS.length);
  });
  it("a changed slot: its formula and version; a broken one → the code's value, logged once", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const set = { "cornice.rail": { text: "карниз × ряды + 0.2", version: 2 } };
    expect(formulaOf(set, "cornice.rail")).toMatchObject({ version: 2, custom: true });
    expect(slot(set, "cornice.rail", { B: 3, rows: 2 }, 6)).toEqual({ value: 6.2, custom: { text: "карниз × ряды + 0.2", version: 2 }, fallback: false });
    const bad = { "cornice.rail": { text: "карниз × неизвестно", version: 3 } };
    expect(slot(bad, "cornice.rail", { B: 3, rows: 2 }, 6)).toMatchObject({ value: 6, fallback: true, custom: null });
    slot(bad, "cornice.rail", { B: 3, rows: 2 }, 6);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

// ------------------------------------------------------------------ parity: version 1 = the code, to the cent

const rnd = (seed: number) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const pick = <T,>(r: () => number, xs: readonly T[]) => xs[Math.floor(r() * xs.length)];
const size = (r: () => number, a: number, b: number) => Math.round((a + r() * (b - a)) * 1000) / 1000;

function randomInput(r: () => number): SmartInput {
  const positions: SmartPosition[] = Array.from({ length: 1 + Math.floor(r() * 3) }, () => {
    const nw = r() < 0.2 ? 2 : 1;
    const openings = Array.from({ length: nw }, () => ({ width: size(r, 0.6, 5.5), height: size(r, 1.2, 3.4) }));
    const items: SmartItem[] = [];
    const kind = r();
    if (kind < 0.55) {
      items.push({ type: "curtain", fabric: pick(r, ["Yildiz 102", "Serim 28", "Blek 24", "MV 2213", "Magic Velvet 2283", "Deko 98", "Gerster", "Nezināms"]), ...(r() < 0.4 ? { ratio: pick(r, [1.5, 2, 2.5]) } : {}), ...(r() < 0.5 ? { panels: pick(r, [1, 2] as const) } : {}),
        ...(r() < 0.15 ? { hem: 0.1 } : {}), ...(r() < 0.1 ? { lining: true } : {}), ...(r() < 0.1 ? { rollWidth: pick(r, [1.4, 2.8, 3]) } : {}), ...(r() < 0.1 ? { cut: pick(r, ["width", "height"] as const) } : {}) });
      // the combined curtain (№439): main fabric down to the join, a bottom of another fabric, fringe, lining
      if (r() < 0.15) Object.assign(items[0], { bottom: { fabric: pick(r, ["MV 2213", ""]), ...(r() < 0.7 ? { join: size(r, 0.8, 2.6) } : { band: size(r, 0.2, 0.7) }) }, ...(r() < 0.6 ? { trim: { name: "B12", price: 450 } } : {}) });
      if (r() < 0.5) items.push({ type: "curtain", role: "tulle", fabric: pick(r, ["Yildiz 102", "Serim 28"]) });
      if (r() < 0.7) items.push({ type: "cornice", profile: pick(r, ["KS balts", "DS", "CKS melns"]), ...(r() < 0.3 ? { runners: true } : {}) });
    } else if (kind < 0.8) {
      items.push({ type: "roman", fabric: pick(r, ["Blek 24", "MV 2213", "Yildiz 102"]), ...(r() < 0.3 ? { blinds: 2 } : {}), ...(r() < 0.2 ? { lining: true } : {}), ...(r() < 0.2 ? { rollWidth: 1.4 } : {}),
        ...(r() < 0.4 ? { tape: { placement: pick(r, ["sides3", "perimeter", "vertical", "bottom"] as const), ...(r() < 0.5 ? { name: "Braid B0047", price: 950 } : {}), ...(r() < 0.5 ? { seams: pick(r, [1, 2, 3]) } : {}) } } : {}) });
    } else {
      items.push({ type: "blind", blind: pick(r, ["koka", "plise", "rullo", "alu", "zebra", "other"] as const) });
    }
    return { title: "x", windows: 1 + Math.floor(r() * 2), openings, items, ...(r() < 0.3 ? { montage: { ...(r() < 0.5 ? { existingCornice: true } : {}), ...(r() < 0.3 ? { addEur: 25 } : {}) } } : {}) };
  });
  return { positions, montage: r() < 0.85, delivery: r() < 0.8 ? { place: pick(r, ["Rīga", "Jūrmala", "Mārupe", "Sigulda", ""]) } : undefined };
}

describe("parity: version 1 of every slot is exactly the code (ESTIMATE_FORMULA_PARITY)", () => {
  let before: string | undefined;
  beforeAll(() => { before = process.env.ESTIMATE_FORMULA_PARITY; process.env.ESTIMATE_FORMULA_PARITY = "1"; slotHits.clear(); });
  afterAll(() => { if (before === undefined) delete process.env.ESTIMATE_FORMULA_PARITY; else process.env.ESTIMATE_FORMULA_PARITY = before; });

  it("3000 random smart estimates: every seed formula gives the code's number (a difference throws)", () => {
    const r = rnd(20261216);
    for (let i = 0; i < 3000; i++) {
      const input = randomInput(r);
      // every other one with «Кронштейны отдельной строкой: да» («Правила»), so the brackets slot is reached too
      expect(() => suggestLines(input, CATALOG, i % 2 ? { ...DEFAULT_RULES, smart: { ...DEFAULT_SMART_RULES, bracketsLine: true } } : DEFAULT_RULES), JSON.stringify(input)).not.toThrow();
    }
  });
  it("2000 random editor blocks and montages (calc.ts) and supplier prices", () => {
    const r = rnd(7);
    for (let i = 0; i < 2000; i++) {
      const p = newPosition({ width: size(r, 0.5, 6), height: size(r, 1, 3.5), ...(r() < 0.3 ? { cornice: size(r, 0.5, 6) } : {}) });
      p.blocks = [newBlock(pick(r, ["tulle", "curtain", "blackout", "roman"] as const), {}, DEFAULT_RULES)];
      if (r() < 0.4) p.extras = [newExtra({ name: "Sliede", qty: size(r, 1, 6), unit: "m", price: 1600, rail: true })];
      if (r() < 0.3) p.montage.kind = "blinds";
      const doc = newDoc({}, DEFAULT_RULES);
      doc.positions = [p];
      doc.montageMode = "with";
      expect(() => calcEstimate(doc, DEFAULT_RULES, CATALOG)).not.toThrow();
      const purchase = Math.round(r() * 30000) + 1;
      expect(sellBy(purchase, { vat: 1.21, markup: pick(r, [2, 2.5, 1.7]), transport: 0 }, pick(r, ["zaluzi", "dextera"] as const)).sell).toBeGreaterThan(0);
      expect(anwisSellBy(purchase, DEFAULT_ANWIS_RULES).sell).toBe(anwisSell(purchase, DEFAULT_ANWIS_RULES));
    }
  });
  it("every slot of the registry was reached by the random estimates", () => {
    const missed = SLOTS.map((s) => s.key).filter((k) => !slotHits.get(k));
    expect(missed).toEqual([]);
  });
});

// ------------------------------------------------------------------ a changed method changes a NEW estimate

const WINDOW: SmartInput = { positions: [{ title: "Virtuve", openings: [{ width: 3.38, height: 2.6 }], items: [{ type: "curtain", fabric: "Blek 24", panels: 2, ratio: 2 }, { type: "cornice", profile: "KS balts" }] }], montage: true, delivery: { place: "Rīga" } };
const withF = (f: EstimateRules["formulas"]): EstimateRules => ({ ...DEFAULT_RULES, formulas: f });

describe("a changed formula (version ≥ 2)", () => {
  it("hooks per panel +2: the line, its fx (the formula with the numbers) and its «why» say so; without formulas — as before", () => {
    const base = suggestLines(WINDOW, CATALOG, DEFAULT_RULES);
    const hooks0 = base.positions[0].lines.find((l) => l.kind === "hooks")!;
    expect(hooks0.qty).toBe(52);
    const f = { "curtain.hooks": { text: "полотна × (округлить_вверх(ширина ÷ полотна × крючков_на_метр) + 2)", version: 2 } };
    const res = suggestLines(WINDOW, CATALOG, withF(f));
    const hooks = res.positions[0].lines.find((l) => l.kind === "hooks")!;
    expect(hooks.qty).toBe(56);
    expect(hooks.why).toContain("По правилу расчёта (версия 2)");
    expect(renderFx(hooks.fx!)).toBe("2 × (округлить_вверх(3.38 ÷ 2 × 15) + 2)");
    expect(res.totals.total).toBeGreaterThan(base.totals.total);
  });
  it("MV narrow drops: a method «one drop more per panel» changes fabric, tape and sewing of a velvet pair", () => {
    const mv: SmartInput = { positions: [{ openings: [{ width: 3.79, height: 2.7 }], items: [{ type: "curtain", fabric: "MV 2213", panels: 2, ratio: 1.7 }] }], montage: false };
    const a = suggestLines(mv, CATALOG, DEFAULT_RULES).positions[0].lines;
    const f = { "curtain.drops": { text: "если(бархат и полотна = 2; 2 × (округлить_вверх(ширина × сборка ÷ 2 ÷ ширина_рулона − допуск) + 1); макс(полотна; округлить_вверх(ширина × сборка ÷ ширина_рулона − допуск)))", version: 2 } };
    const b = suggestLines(mv, CATALOG, withF(f)).positions[0].lines;
    const q = (ls: typeof a, k: string) => ls.find((l) => l.kind === k)!.qty;
    expect(q(b, "tape")).toBeCloseTo(q(a, "tape") + 2 * 1.4, 6);
    expect(q(b, "fabric")).toBeGreaterThan(q(a, "fabric"));
    expect(q(b, "work")).toBeGreaterThan(q(a, "work"));
    expect(b.find((l) => l.kind === "fabric")!.why).toContain("версия 2");
  });
  it("montage and delivery in euros; the roman tape on 3 sides with 3 seams", () => {
    const f = { montage: { text: "рельс × цена_метра + 10", version: 4 }, delivery: { text: "цена_зоны + 5", version: 2 } };
    const r = suggestLines(WINDOW, CATALOG, withF(f));
    const base = suggestLines(WINDOW, CATALOG, DEFAULT_RULES);
    expect(r.positions[0].montage!.price).toBe(base.positions[0].montage!.price + 1000);
    expect(r.delivery!.price).toBe(base.delivery!.price + 500);
    const roman: SmartInput = { positions: [{ openings: [{ width: 2.3, height: 1.8 }], items: [{ type: "roman", fabric: "Blek 24", tape: { placement: "sides3", seams: 2, workPrice: 350 } }] }], montage: false };
    const t0 = suggestLines(roman, CATALOG, DEFAULT_RULES).positions[0].lines.find((l) => l.kind === "deco_work")!;
    expect(t0.qty).toBe(11.8);
    const t1 = suggestLines(roman, CATALOG, withF({ "roman.tape.work": { text: "(швы_ленты + 1) × (2 × высота + ширина)", version: 2 } })).positions[0].lines.find((l) => l.kind === "deco_work")!;
    expect(t1.qty).toBe(17.7);
  });
  it("calc.ts: a hand-made block follows the formulas of the rules it is calculated with", () => {
    const p = newPosition({ width: 2.4, height: 2.6 });
    const b = newBlock("tulle", {}, DEFAULT_RULES);
    expect(autoQuantities(b, p, DEFAULT_RULES).fabric).toBe(5);
    expect(autoQuantities(b, p, withF({ "block.fabric": { text: "база × сборка + 0.5", version: 2 } })).fabric).toBe(5.3);
  });
  it("supplier price: the slot «supplier.zaluzi» changes the sell price and its fx", () => {
    const r0 = sellBy(6178, { vat: 1.21, markup: 2, transport: 0 }, "zaluzi");
    expect(r0.sell).toBe(14951);
    const r1 = sellBy(6178, { vat: 1.21, markup: 2, transport: 0 }, "zaluzi", { "supplier.zaluzi": { text: "закупка × ндс × наценка + 10", version: 2 } });
    expect(r1.sell).toBe(15951);
    expect(renderFx(r1.fx)).toBe("61.78 × 1.21 × 2 + 10");
  });
});
