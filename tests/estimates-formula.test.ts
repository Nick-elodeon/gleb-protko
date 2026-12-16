/**
 * «Расчёт смет»: formulas of the cells, like a spreadsheet. The expression parser (+ − × ÷ ( ), ⌈⌉ with a step, decimal comma),
 * the formula of every automatic number (curtain lines, roman, extras, rails, brackets, montage, delivery), a formula typed by
 * hand (kept through «Подобрать строки» and a reload), coefficients edited in the popover, and the PDF without formulas.
 */
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evalFormula, FormulaError, isFormula, prettyFormula, renderFx, subStep, withValues, originalFx, type Fx } from "@/lib/estimates/formula";
import { calcEstimate, formulaOf } from "@/lib/estimates/calc";
import { DEFAULT_RULES } from "@/lib/estimates/rules";
import { DEFAULT_SMART_RULES } from "@/lib/estimates/smart/rules";
import { newBlock, newDoc, newExtra, newPosition } from "@/lib/estimates/blank";
import { EstimateDoc, type CatalogItem } from "@/lib/estimates/types";
import { fillDoc, refillPosition, smartPositionOf } from "@/lib/estimates/fill";
import { SMART_CATALOG_SEED } from "@/lib/estimates/smart";
import seed from "@/lib/estimates/seed-catalog.json";

const CATALOG = [...SMART_CATALOG_SEED.map((x) => ({ ...x, id: x.code })), ...(seed as { items: Omit<CatalogItem, "id">[] }).items.map((i) => ({ ...i, id: i.code }))] as CatalogItem[];

describe("formula parser", () => {
  it("+ − × ÷ ( ), precedence, unary minus, «=» prefix, * and / as well", () => {
    expect(evalFormula("=2.4*2+0.3")).toBe(5.1);
    expect(evalFormula("2.4 × 2 + 0.3")).toBe(5.1);
    expect(evalFormula("(2 + 3) × 4 − 6 ÷ 3")).toBe(18);
    expect(evalFormula("10 / 4")).toBe(2.5);
    expect(evalFormula("-2 + 5")).toBe(3);
    expect(evalFormula("4.8 × 16 + 30")).toBe(106.8);
    expect(evalFormula("2.6 × 2 + 5.1 × 2")).toBe(15.4);
    expect(evalFormula("2.4 × 15")).toBe(36);
  });
  it("decimal comma: «2,4*2+0,18»; «;» separates arguments", () => {
    expect(evalFormula("=2,4*2+0,18")).toBe(4.98);
    expect(evalFormula("max(2; round(4,8 × 2))")).toBe(10);
    expect(evalFormula("min(3;7)")).toBe(3);
  });
  it("ceil to 0.1: ⌈x⌉₀.₁, ceil(x), ceil(x; step), ⌈x⌉ = whole", () => {
    expect(evalFormula("⌈2.4 × 2 + 0.18⌉₀.₁")).toBe(5);
    expect(evalFormula("⌈2.41 × 2 + 0.18⌉₀.₁")).toBe(5);
    expect(evalFormula("⌈2.46 × 2 + 0.18⌉₀.₁")).toBe(5.1);
    expect(evalFormula("⌈5.0⌉₀.₁")).toBe(5); // an exact value is not lifted by float noise
    expect(evalFormula("ceil(4.98)")).toBe(5);
    expect(evalFormula("ceil(1.31; 0.05)")).toBe(1.35);
    expect(evalFormula("⌈3.38 × 15⌉")).toBe(51);
    expect(evalFormula(`⌈1.2 + 0.33⌉${subStep(0.05)}`)).toBe(1.55);
    expect(subStep(0.1)).toBe("₀.₁");
  });
  it("broken formulas throw FormulaError (the cell turns red, nothing is saved)", () => {
    for (const s of ["2 +", "2 ** 3", "foo(1)", "1 / 0", "(1", "2 3", "abc", "⌈2"]) expect(() => evalFormula(s), s).toThrow(FormulaError);
  });
  it("isFormula / prettyFormula: plain numbers stay numbers", () => {
    expect(isFormula("5,1")).toBe(false);
    expect(isFormula("-3")).toBe(false);
    expect(isFormula("1 240,50")).toBe(false);
    expect(isFormula("=5")).toBe(true);
    expect(isFormula("2,4*2")).toBe(true);
    expect(isFormula("2 - 1")).toBe(true);
    expect(prettyFormula("=2,4*2+0,3")).toBe("2.4 × 2 + 0.3");
    expect(prettyFormula("10/4")).toBe("10 ÷ 4");
  });
});

/** A hand-typed estimate (no smart fill): every number automatic from the rules. */
function handDoc(): EstimateDoc {
  const doc = newDoc({ number: "1" });
  doc.positions = [
    newPosition({ room: "A", width: 2.4, height: 2.6, blocks: [newBlock("tulle", { fabric: "Yildiz 102" }), newBlock("blackout", { fabric: "Blek 24" })],
      extras: [newExtra({ name: "Sliedes", unit: "m", price: 2000, rail: true, auto: { base: "cornice", k: 2, add: 0 } })], montage: { kind: "curtain", price: null } }),
    newPosition({ room: "B", width: 1.2, height: 1.5, blocks: [newBlock("roman", { fabric: "Dessi 12" })], montage: { kind: "blinds", price: null } }),
  ];
  doc.delivery = { mode: "company", zone: "riga", price: null, place: "" };
  return doc;
}

describe("formula of every automatic number (calc)", () => {
  const r = calcEstimate(handDoc(), DEFAULT_RULES, CATALOG);
  const p0 = r.positions[0], p1 = r.positions[1];
  const check = (f: { text: string } | null, value: number) => { expect(f).not.toBeNull(); expect(evalFormula(f!.text)).toBeCloseTo(value, 2); };

  it("curtain block: Audums ⌈W × k + a⌉₀.₁, Lenta A + e, Darbs H × h + A × m, Furnitūra W × 15", () => {
    const [fab, work, tape, hooks] = p0.blocks[0].lines;
    expect(fab.f!.text).toBe("⌈2.4 × 2 + 0.18⌉₀.₁");
    check(fab.f, fab.qty);
    expect(tape.f!.text).toBe(`${fab.qty} + 0.1`);
    check(tape.f, tape.qty);
    expect(work.f!.text).toBe(`2.6 × 2 + ${fab.qty} × 2`);
    check(work.f, work.qty);
    expect(hooks.f!.text).toBe("⌈2.4 × 15⌉"); // pieces: whole, up
    check(hooks.f, hooks.qty);
    // coefficients name where they live (for «по умолчанию для новых смет»)
    expect(fab.f!.fx!.k).toMatchObject({ f: "rules:kinds.tulle.fold", a: "rules:kinds.tulle.allowance" });
    expect(hooks.f!.fx!.k).toMatchObject({ h: "rules:hooksPerMeter" });
    for (const b of p0.blocks) for (const l of b.lines) { expect(l.f?.hand).toBe(false); check(l.f, l.qty); }
  });
  it("roman: fabric H + a, work W × H", () => {
    const [fab, work] = p1.blocks[0].lines;
    check(fab.f, fab.qty);
    expect(work.f!.text).toBe("1.2 × 1.5");
    check(work.f, work.qty);
  });
  it("rails (extra with an automatic quantity): cornice × rows", () => {
    expect(p0.extras[0].f!.text).toBe("2.4 × 2 + 0");
    check(p0.extras[0].f, p0.extras[0].qty);
  });
  it("montage in euros: rails m × 16 €; blinds 30 €; delivery 20 €", () => {
    expect(p0.montageF!.text).toBe("4.8 × 16");
    check(p0.montageF, p0.montage / 100);
    expect(p0.montageF!.fx!.k).toMatchObject({ r: "price:montage:rail_m" });
    check(p1.montageF, p1.montage / 100);
    check(r.deliveryF, r.delivery / 100);
  });
  it("a typed number drops the automatic formula; a plain line has none", () => {
    const d = handDoc();
    d.positions[0].blocks[0].lines.fabric.qty = 6;
    d.positions[0].extras.push(newExtra({ name: "Atsējs", qty: 2, price: 500 }));
    const r2 = calcEstimate(d, DEFAULT_RULES, CATALOG);
    expect(r2.positions[0].blocks[0].lines[0].f).toBeNull();
    expect(r2.positions[0].extras[1].f).toBeNull();
    // the lines that grow from the fabric follow the typed 6 m
    expect(r2.positions[0].blocks[0].lines[2].f!.text).toBe("6 + 0.1");
  });
});

describe("smart lines carry their formulas into the document", () => {
  const input = { positions: [{ title: "Guļamistaba", openings: [{ width: 2.4, height: 2.6 }], items: [
    { type: "curtain" as const, fabric: "Yildiz 102" }, { type: "curtain" as const, fabric: "Blek 24 col 12", panels: 2 as const },
    { type: "cornice" as const, profile: "KS balts", rows: 2 as const }, { type: "roman" as const, fabric: "Dessi 12" },
  ] }], montage: true, delivery: { zone: "riga" as const } };
  const base = newDoc();
  base.positions = [];
  // «Кронштейны отдельной строкой: да» («Правила»): the brackets row and its formula are checked here
  const { doc } = fillDoc(input, { ...DEFAULT_RULES, smart: { ...DEFAULT_SMART_RULES, bracketsLine: true } }, CATALOG, base);
  const r = calcEstimate(doc, DEFAULT_RULES, CATALOG);
  const p = r.positions[0];

  it("Audums ⌈2.4 × 2 + 0.18⌉₀.₁ = 5, Lenta 5 + 0.1, Darbs H × edges + L × passes, Furnitūra 2.4 × 15, rails, brackets, montage, delivery", () => {
    const tulle = p.blocks[0].lines;
    expect(tulle[0].f!.text).toBe("⌈2.4 × 2 + 0.18⌉₀.₁");
    expect(tulle[0].qty).toBe(5);
    expect(tulle[2].f!.text).toBe("5 + 0.1");
    expect(tulle[1].f!.text).toMatch(/^2\.6 × \d+ \+ 5\.1 × \d+$/);
    expect(tulle[3].f!.text).toBe("⌈2.4 × 15⌉");
    for (const b of p.blocks) for (const l of b.lines) if (l.qty) { expect(l.f, `${b.kind} ${l.key}`).not.toBeNull(); expect(evalFormula(l.f!.text)).toBeCloseTo(l.qty, 4); }
    const rails = p.extras.find((e, i) => doc.positions[0].extras[i].name === "Sliedes")!;
    expect(rails.f!.text).toBe("2.4 × 2");
    const br = p.extras.find((e, i) => doc.positions[0].extras[i].name === "Kronšteini")!;
    expect(br.f!.text).toMatch(/^max\(2; round\(2\.4 × 2\)\)$/);
    expect(p.montageF!.text).toMatch(/^4\.8 × 16/);
    expect(evalFormula(p.montageF!.text) * 100).toBeCloseTo(p.montage, 0);
    expect(r.deliveryF!.text).toBe("20");
    expect(r.deliveryF!.fx!.k).toMatchObject({ p: "price:delivery:riga" });
  });

  it("a hand formula: the value is recalculated, the cell is marked, and it survives «Подобрать строки» and a reload", () => {
    const d = structuredClone(doc);
    const fab = d.positions[0].blocks[0].lines.fabric;
    fab.qty = evalFormula("=2,4*2+0,3"); fab.qf = prettyFormula("=2,4*2+0,3");
    const ex = d.positions[0].extras.find((e) => e.name === "Sliedes")!;
    ex.qty = evalFormula("2.4 × 2 + 0.2"); ex.qf = "2.4 × 2 + 0.2";
    d.positions[0].montage.price = 10000; d.positions[0].montage.qf = "4.8 × 16 + 23.2";
    let r2 = calcEstimate(d, DEFAULT_RULES, CATALOG);
    expect(r2.positions[0].blocks[0].lines[0]).toMatchObject({ qty: 5.1, f: { text: "2.4 × 2 + 0.3", hand: true } });
    expect(r2.positions[0].blocks[0].lines[2].qty).toBe(5.1); // tape stays the suggested number (smart lines are not re-derived)
    // a reload = the document through its schema (JSON) again
    const again = EstimateDoc.parse(JSON.parse(JSON.stringify(d)));
    expect(again.positions[0].blocks[0].lines.fabric.qf).toBe("2.4 × 2 + 0.3");
    // «Подобрать строки»: automatic lines are recalculated, the typed formulas stay with their values
    const { position } = refillPosition(again.positions[0], smartPositionOf(again.positions[0]), DEFAULT_RULES, CATALOG, true);
    expect(position.blocks[0].lines.fabric).toMatchObject({ qty: 5.1, qf: "2.4 × 2 + 0.3" });
    expect(position.extras.find((e) => e.name === "Sliedes")).toMatchObject({ qty: 5, qf: "2.4 × 2 + 0.2" });
    expect(position.montage).toMatchObject({ price: 10000, qf: "4.8 × 16 + 23.2" });
    d.positions[0] = position;
    r2 = calcEstimate(d, DEFAULT_RULES, CATALOG);
    expect(r2.positions[0].blocks[0].lines[0].f).toMatchObject({ hand: true });
    expect(r2.positions[0].montageF).toMatchObject({ text: "4.8 × 16 + 23.2", hand: true });
    // a plain number typed over the formula drops it
    d.positions[0].blocks[0].lines.fabric.qty = 6; d.positions[0].blocks[0].lines.fabric.qf = null;
    expect(calcEstimate(d, DEFAULT_RULES, CATALOG).positions[0].blocks[0].lines[0].f).toBeNull();
  });

  it("a coefficient edited in «ƒ»: new value, the formula keeps its coefficients, ↺ brings the suggested numbers back; kept by «Подобрать строки»", () => {
    const d = structuredClone(doc);
    const fab = d.positions[0].blocks[0].lines.fabric;
    const fx = withValues(fab.fx as Fx, { a: 0.3 });
    fab.fx = fx; fab.qty = evalFormula(renderFx(fx)); fab.qf = null;
    expect(fab.qty).toBe(5.1);
    const f = calcEstimate(d, DEFAULT_RULES, CATALOG).positions[0].blocks[0].lines[0].f!;
    expect(f).toMatchObject({ text: "⌈2.4 × 2 + 0.3⌉₀.₁", hand: false });
    expect(f.fx!.v.a).toBe(0.3);
    const { position } = refillPosition(d.positions[0], smartPositionOf(d.positions[0]), DEFAULT_RULES, CATALOG, true);
    expect(position.blocks[0].lines.fabric.qty).toBe(5.1);
    expect(renderFx(position.blocks[0].lines.fabric.fx as Fx)).toBe("⌈2.4 × 2 + 0.3⌉₀.₁");
    expect(renderFx(originalFx(fab.fx as Fx)!)).toBe("⌈2.4 × 2 + 0.18⌉₀.₁");
  });

  it("formulaOf: a hand formula that no longer gives the value is not shown as the cell's formula", () => {
    expect(formulaOf(7, { qf: "2 + 3" })).toBeNull();
    expect(formulaOf(500, { qf: "2 + 3", eur: true })).toMatchObject({ hand: true, text: "2 + 3" });
  });

  it("the PDF never shows formulas", async () => {
    const d = structuredClone(doc);
    d.positions[0].blocks[0].lines.fabric.qty = 5.1; d.positions[0].blocks[0].lines.fabric.qf = "2.4 × 2 + 0.3";
    const src = readFileSync(join(process.cwd(), "src/lib/estimates/pdf.ts"), "utf8");
    expect(src).not.toMatch(/\.qf\b|\.fx\b|renderFx|montageF\\b|deliveryF|\.f\b/);
    const { renderEstimatePdf, SHEET_COMPANY } = await import("@/lib/estimates/pdf");
    const dir = mkdtempSync(join(tmpdir(), "est-fx-"));
    for (const lang of ["lv", "ru", "en"] as const) {
      const file = join(dir, `${lang}.pdf`);
      writeFileSync(file, renderEstimatePdf(d, calcEstimate(d, DEFAULT_RULES, CATALOG), { company: SHEET_COMPANY, lang }));
      let txt: string;
      try { txt = execFileSync("pdftotext", ["-layout", file, "-"], { encoding: "utf8" }); } catch { continue; } // no pdftotext: the source check holds
      expect(txt).toMatch(/Yildiz 102\s+5[,.]1\s/);
      expect(txt).not.toMatch(/[⌈⌉ƒ÷₀₁]|2\.4 × 2|\+ 0\.3/);
    }
  });
});
