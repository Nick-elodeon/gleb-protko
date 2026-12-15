/**
 * Owner 15.12: «поддерживают ли поля формулы, если я сам захочу их ввести? и как можно сделать это удобнее?» and about the card
 * «Изменить правило для всех смет — … высота, ширина. это вводит в заблуждение». Formulas like Google Sheets: words of the row
 * (RU / LV / letters), comma decimals, errors with a suggestion; words are LIVE (recalculated when the size / ratio / tape changes,
 * kept through a refill as a hand edit); the card: «Поправить здесь» (the formula in words) and «Правило для новых смет…» — only
 * the coefficients that are rules, as sentences, «Применить и к этой смете».
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { editText, evalFormula, FormulaError, fxToWords, hasRefs, isFormula, prettyFormula, refsOf, substFormula, suggestWord, type Fx, type FxVars } from "@/lib/estimates/formula";
import { calcEstimate, settleLive } from "@/lib/estimates/calc";
import { fillDoc, refillPosition, smartPositionOf } from "@/lib/estimates/fill";
import { newBlock, newDoc, newExtra, newPosition } from "@/lib/estimates/blank";
import { DEFAULT_RULES } from "@/lib/estimates/rules";
import { SMART_CATALOG_SEED, type SmartInput } from "@/lib/estimates/smart";
import { FormulaHelp, formulaErrorText, FxCard, FxContext, ruleKeys, ruleLabel, saveRule } from "@/components/estimates/fx";
import { NumCell } from "@/components/estimates/fields";
import seed from "@/lib/estimates/seed-catalog.json";
import type { CatalogItem, PositionInput } from "@/lib/estimates/types";

const CATALOG = [...SMART_CATALOG_SEED.map((x) => ({ ...x, id: x.code })), ...(seed as { items: Omit<CatalogItem, "id">[] }).items.map((i) => ({ ...i, id: i.code }))] as CatalogItem[];
const V = { H: 2.5, W: 3.78, B: 3.9, L: 5.1, A: 8.3, n: 2, k: 2, N: 1 };
const err = (src: string, vars: FxVars = V) => { try { evalFormula(src, vars); } catch (e) { return e as FormulaError; } throw new Error("no error: " + src); };

describe("formula parser: words", () => {
  it("RU words, LV words and letters read the row's sizes; comma or dot decimals; + − × * / ( )", () => {
    expect(evalFormula("=высота*12+лента*3", V)).toBe(45.3);
    expect(evalFormula("=augstums*12+lente*3", V)).toBe(45.3);
    expect(evalFormula("=H*12+L*3", V)).toBe(45.3);
    expect(evalFormula("=h*12+l*3", V)).toBe(45.3);
    expect(evalFormula("=platums × 2 + 0,3", V)).toBe(7.86);
    expect(evalFormula("=(ширина + 0.2) / полотна", V)).toBe(1.99);
    expect(evalFormula("=karnīze*сборка", V)).toBe(7.8);
    expect(evalFormula("=karnize*k", V)).toBe(7.8); // without the diacritic
    expect(evalFormula("=audums+ткань", V)).toBe(16.6);
    expect(evalFormula("=окна*2 + n", V)).toBe(4); // n полотна, N окна
    expect(evalFormula("=N*10", V)).toBe(10);
    expect(evalFormula("ceil(высота × 2,05; 0,1)", V)).toBe(5.2);
    expect(evalFormula("max(2; round(карниз × 2,5))", V)).toBe(10);
  });
  it("errors in words, with the closest word: «высотта» → «высота», «platms» → «platums»; unknown, no value here, broken", () => {
    const e1 = err("=высотта*2");
    expect(e1.code).toBe("word");
    expect(e1.hint).toBe("высота");
    expect(formulaErrorText(e1)).toBe("Не понимаю «высотта» — может, «высота»?");
    expect(err("=platms*2").hint).toBe("platums");
    expect(err("=лента2*2").hint).toBe("лента");
    expect(formulaErrorText(err("=кошка*2"))).toBe("Не понимаю «кошка»");
    expect(suggestWord("кошка")).toBeNull();
    const noTape = err("=лента*2", { H: 2.5 });
    expect(noTape.code).toBe("noValue");
    expect(formulaErrorText(noTape)).toBe("«лента» здесь не известно");
    expect(formulaErrorText(noTape, "L")).toBe("«лента» — это сама эта строка");
    expect(formulaErrorText(err("=2+"))).toBe("Формула не дописана");
    expect(formulaErrorText(err("=2/0"))).toBe("Деление на ноль");
    expect(formulaErrorText(err("=2 # 3"))).toBe("Непонятный знак «#»");
    expect(() => evalFormula("высота*2")).toThrow(FormulaError); // no sizes given
  });
  it("stored in RU words, shown with numbers, edited back as typed", () => {
    expect(isFormula("высота*2")).toBe(true);
    expect(isFormula("5,1")).toBe(false);
    expect(prettyFormula("=H*12+lente*3")).toBe("высота × 12 + лента × 3");
    expect(prettyFormula("=2,4*2+0,3")).toBe("2.4 × 2 + 0.3");
    expect(refsOf("высота × 12 + лента × 3 + высота")).toEqual(["H", "L"]);
    expect(refsOf("max(2; 3)")).toEqual([]);
    expect(hasRefs("2.4 × 2")).toBe(false);
    expect(substFormula("высота × 12 + лента × 3", V)).toBe("2.5 × 12 + 5.1 × 3");
    expect(editText("высота × 12 + 0.3")).toBe("=высота*12+0,3");
    expect(editText("⌈2.4 × 2 + 0.18⌉₀.₁")).toBe("=ceil(2,4*2+0,18; 0,1)");
    expect(evalFormula(editText("⌈2.4 × 2 + 0.18⌉₀.₁"))).toBe(5);
  });
  it("an automatic formula in words for «Поправить здесь»: sizes become words only where the row's value matches, coefficients stay numbers", () => {
    const work: Fx = { t: "{H} × {e} + {L} × {p}", v: { H: 2.5, e: 12, L: 5.1, p: 3 }, k: { p: "smart:rolePasses.curtain" } };
    expect(fxToWords(work, { H: 2.5, L: 5.1 }, "work")).toBe("=высота*12+лента*3");
    expect(fxToWords(work, { H: 2.6, L: 5.1 }, "work")).toBe("=2,5*12+лента*3"); // not the row's height: the number
    const fab: Fx = { t: "⌈{W} × {k} + {a}⌉₀.₁", v: { W: 2.4, k: 2, a: 0.18 } };
    expect(fxToWords(fab, { W: 2.4, k: 2 }, "fabric")).toBe("=ceil(ширина*сборка+0,18; 0,1)");
    const rail: Fx = { t: "{L} × {r}", v: { L: 3.9, r: 2 } };
    expect(fxToWords(rail, { B: 3.9 }, "rail")).toBe("=карниз*2");
    expect(evalFormula(fxToWords(work, { H: 2.5, L: 5.1 }, "work"), { H: 2.5, L: 5.1 })).toBe(45.3);
  });
});

/** №437-like window: Blek 24 pair, 3.78 × 2.5. */
const startPos = (): PositionInput => {
  const d = newDoc({ number: "1" }); d.positions = [];
  return fillDoc({ positions: [{ title: "Zāle", windows: 1, openings: [{ width: 3.78, height: 2.5 }], items: [{ type: "curtain", fabric: "Blek 24", ratio: 2, panels: 2 }, { type: "cornice", profile: "KS balts" }] }], montage: true } as SmartInput, DEFAULT_RULES, CATALOG, d).doc.positions[0];
};
const calcOf = (p: PositionInput) => { const d = newDoc({ number: "1" }); d.positions = [p]; return calcEstimate(d, DEFAULT_RULES, CATALOG).positions[0]; };
const resize = (p: PositionInput, size: Partial<PositionInput>) => { const q = structuredClone(p); Object.assign(q, size); return refillPosition(q, smartPositionOf(q), DEFAULT_RULES, CATALOG, true).position; };

describe("words are live", () => {
  it("«=высота*12+лента*3» in Darbs: the value now, recalculated after the window height changes, its card shows the numbers", () => {
    const p = startPos();
    const r0 = calcOf(p);
    const L0 = r0.blocks[0].lines.find((l) => l.key === "tape")!.qty;
    const w = p.blocks[0].lines.work;
    w.qty = 999; w.qf = prettyFormula("=высота*12+лента*3"); // the stored number is stale on purpose: the calculator reads the words
    const r1 = calcOf(p);
    const work1 = r1.blocks[0].lines.find((l) => l.key === "work")!;
    expect(work1.qty).toBeCloseTo(2.5 * 12 + L0 * 3, 3);
    expect(work1.f).toMatchObject({ hand: true, text: "высота × 12 + лента × 3" });
    expect(work1.f!.subst).toBe(`2.5 × 12 + ${L0} × 3`);
    expect(work1.total).toBe(Math.round(work1.qty * work1.price));
    // a taller window: the sewing follows without retyping
    const p2 = structuredClone(p); p2.height = 2.8;
    expect(calcOf(p2).blocks[0].lines.find((l) => l.key === "work")!.qty).toBeCloseTo(2.8 * 12 + L0 * 3, 3);
  });
  it("the hand formula survives a refill with a new size (kept as a hand edit), and the stored number follows", () => {
    const p = startPos();
    const w = p.blocks[0].lines.work;
    w.qf = prettyFormula("=H*12+лента*3"); w.qty = evalFormula(w.qf, { H: 2.5, L: calcOf(p).blocks[0].vars.L });
    const q = resize(p, { height: 2.9 });
    const qw = q.blocks[0].lines.work;
    expect(qw.qf).toBe("высота × 12 + лента × 3");
    const L = calcOf(q).blocks[0].vars.L!;
    expect(qw.qty).toBeCloseTo(2.9 * 12 + L * 3, 3); // settled into the document
    expect(Math.abs(qw.qty! - qw.sv!.qty)).toBeGreaterThan(0.01); // differs from the suggestion: «изменено · вернуть расчёт»
    // a wider window: the tape grows, the formula follows the tape
    const r = resize(q, { width: 4.5 });
    const L2 = calcOf(r).blocks[0].vars.L!;
    expect(L2).toBeGreaterThan(L);
    expect(r.blocks[0].lines.work.qty).toBeCloseTo(2.9 * 12 + L2 * 3, 3);
  });
  it("tape and fabric rows: ткань in the tape row is live; a row's own word does not read (no circle), the stored number stays", () => {
    const d = newDoc({ number: "1" });
    d.positions = [newPosition({ width: 2.4, height: 2.6, blocks: [newBlock("blackout", { fabric: "Blek 24" })] })];
    const t = d.positions[0].blocks[0].lines.tape;
    t.qf = "ткань + 0.3"; t.qty = 1;
    const fab = calcEstimate(d, DEFAULT_RULES, CATALOG).positions[0].blocks[0].lines[0].qty;
    expect(calcEstimate(d, DEFAULT_RULES, CATALOG).positions[0].blocks[0].lines.find((l) => l.key === "tape")!.qty).toBeCloseTo(fab + 0.3, 3);
    t.qf = "лента + 1"; t.qty = 4;
    expect(calcEstimate(d, DEFAULT_RULES, CATALOG).positions[0].blocks[0].lines.find((l) => l.key === "tape")!.qty).toBe(4);
  });
  it("a «Карниз и монтаж» row and the montage read the window too; settleLive writes the values", () => {
    const d = newDoc({ number: "1" });
    d.positions = [newPosition({ width: 3, height: 2.5, blocks: [newBlock("curtain", { fabric: "Blek 24" })], extras: [newExtra({ name: "Sliedes", unit: "m", qty: 1, qf: "карниз × 2", price: 2000 })], montage: { kind: "curtain", price: 1000, qf: "карниз × 16 + 30" } })];
    const r = calcEstimate(d, DEFAULT_RULES, CATALOG).positions[0];
    expect(r.extras[0].qty).toBe(6);
    expect(r.montage).toBe(7800);
    expect(settleLive(d.positions[0], d, DEFAULT_RULES, CATALOG)).toBe(true);
    expect(d.positions[0].extras[0].qty).toBe(6);
    expect(d.positions[0].montage.price).toBe(7800);
  });
});

describe("the card: «Поправить здесь» and «Правило для новых смет…»", () => {
  const work: Fx = { t: "{H} × {e} + {L} × {p}", v: { H: 2.5, e: 12, L: 5.1, p: 3 }, k: { p: "smart:rolePasses.curtain" } };
  const card = (canDefault: boolean, fx: Fx = work, extra: Record<string, unknown> = {}) => renderToStaticMarkup(<FxContext.Provider value={{ canDefault, saveDefault: async () => true }}>
    <FxCard title="Работа" line="work" f={{ text: "2.5 × 12 + 5.1 × 3", hand: false, fx }} value={45.3} onApply={() => {}} onHere={() => {}} {...extra} /></FxContext.Provider>);
  it("human-first line, two actions, no «Изменить правило для всех смет»", () => {
    const html = card(true);
    expect(html).toMatch(/Работа: (<!-- -->)?высота × 12 края \+ лента × 3 строчки/);
    expect(html).toContain("Поправить здесь");
    expect(html).toContain("Правило для новых смет…");
    expect(html).not.toContain("Изменить правило");
  });
  it("the rule editor lists ONLY the coefficients that are rules, as sentences — never sizes", () => {
    expect(ruleKeys(work)).toEqual(["p"]);
    const fab: Fx = { t: "⌈{W} × {k} + {a}⌉₀.₁", v: { W: 2.4, k: 2, a: 0.18 }, k: { k: "smart:roleRatio.curtain", a: "smart:allowance.dense" } };
    expect(ruleKeys(fab)).toEqual(["k", "a"]);
    expect(ruleKeys({ t: "{W} × {H}", v: { W: 1, H: 2 } })).toEqual([]);
    expect(ruleLabel("p", "smart:rolePasses.curtain", "work").label).toBe("Строчек у ленты");
    expect(ruleLabel("d", "smart:dropAllowance", "fabric")).toEqual({ label: "Припуск на полотно", unit: "м" });
    expect(ruleLabel("a", "smart:allowance.dense", "fabric").label).toBe("Припуск на полотно");
    expect(ruleLabel("h", "smart:hooksPerM", "hooks").label).toBe("Крючков на метр");
    expect(ruleLabel("x", "smart:doubleHemPasses", "work").label).toBe("Плюс строчка низа");
    // a formula without rules: no rule button; the estimator without the right: none either
    expect(card(true, { t: "{W} × {H}", v: { W: 1, H: 2 } })).not.toContain("Правило для новых смет");
    expect(card(false)).not.toContain("Правило для новых смет");
    expect(card(false)).toContain("Поправить здесь");
  });
  it("a hand formula with words: the words, then the numbers of the row, «пересчитается сама»", () => {
    const html = renderToStaticMarkup(<FxCard title="Работа" line="work" f={{ text: "высота × 12 + лента × 3", hand: true, fx: null, subst: "2.5 × 12 + 5.1 × 3" }} value={45.3} onHere={() => {}} />);
    expect(html).toMatch(/Работа: (<!-- -->)?высота × 12 \+ лента × 3/);
    expect(html).toContain("2.5 × 12 + 5.1 × 3 = <b");
    expect(html).toContain("пересчитается сама");
  });
  it("the formula editor: live result with the unit, errors in words, word chips (the row's own word left out)", () => {
    const ok = renderToStaticMarkup(<FormulaHelp text="=высота*12+лента*3" vars={{ H: 2.5, L: 5.1, W: 3.78 }} unit="м строчки" onInsert={() => {}} />);
    expect(ok).toMatch(/= <b>45,3<\/b> м строчки/);
    for (const w of ["высота", "лента", "ширина"]) expect(ok).toContain(`>${w}</button>`);
    expect(ok).not.toContain(">ткань</button>"); // not known in this row
    const bad = renderToStaticMarkup(<FormulaHelp text="=высотта*12" vars={{ H: 2.5 }} onInsert={() => {}} />);
    expect(bad).toContain("Не понимаю «высотта» — может, «высота»?");
    const self = renderToStaticMarkup(<FormulaHelp text="=лента+1" vars={{ H: 2.5 }} self="L" onInsert={() => {}} />);
    expect(self).toContain("это сама эта строка");
    expect(renderToStaticMarkup(<FormulaHelp text="=" vars={{ H: 2.5, N: 1 }} onInsert={() => {}} />)).toContain(">кол-во окон</button>");
  });
  it("a cell keeps the words' formula for its card and the number in the cell", () => {
    const html = renderToStaticMarkup(<NumCell label="Darbs" value={45.3} f={{ text: "высота × 12 + лента × 3", hand: true, fx: null, subst: "2.5 × 12 + 5.1 × 3" }} onChange={() => {}} onFormula={() => {}} vars={{ H: 2.5, L: 5.1 }} />);
    expect(html).toContain('data-formula="высота × 12 + лента × 3 = 45,3"');
    expect(html).toContain('value="45,3"');
  });
});

describe("«Сохранить для новых смет» and «Применить и к этой смете»", () => {
  const work: Fx = { t: "{H} × {e} + {L} × {p}", v: { H: 2.5, e: 12, L: 5.1, p: 3 }, k: { p: "smart:rolePasses.curtain" } };
  it("saves only the changed rule coefficients; this estimate keeps its number unless asked", async () => {
    const saved: [string, number][] = [];
    const applied: [Fx, number][] = [];
    const o = { saveDefault: async (k: string, v: number) => { saved.push([k, v]); return true; }, onApply: (fx: Fx, v: number) => { applied.push([fx, v]); } };
    expect(await saveRule(work, { p: 2, H: 9 }, { ...o, here: false })).toBe(true);
    expect(saved).toEqual([["smart:rolePasses.curtain", 2]]); // H is a size, never a rule
    expect(applied).toEqual([]);
    expect(await saveRule(work, { p: 2 }, { ...o, here: true })).toBe(true);
    expect(applied[0][1]).toBeCloseTo(2.5 * 12 + 5.1 * 2, 6);
    expect(applied[0][0].v).toMatchObject({ H: 2.5, p: 2 });
    expect(applied[0][0].o).toMatchObject({ p: 3 }); // ↺ remembers the suggestion
  });
  it("a failed save applies nothing", async () => {
    const applied: unknown[] = [];
    expect(await saveRule(work, { p: 2 }, { here: true, saveDefault: async () => false, onApply: (...a) => { applied.push(a); } })).toBe(false);
    expect(applied).toEqual([]);
  });
});
