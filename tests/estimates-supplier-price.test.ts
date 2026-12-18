/**
 * Supplier price lists (owner 18.12): the sell price from a formula in words («закупка × 3»), one rule for all rows of a supplier with a
 * «было → стало» plan, hand prices kept, cut ↔ roll, the Angelo Decor file (97 rows), the lookup of «Angelo 2802» / «2802» / «Ridex Aria»,
 * the assistant's «срез не указан, взят рулон». Pure (the database part is estimates-supplier-db.test.ts).
 */
import { describe, it, expect } from "vitest";
import { priceRow, planSupplier, formulaFor, formulaProblem, cutRollOf, DEFAULT_SUPPLIER_RULE } from "@/lib/estimates/supplier-price/price";
import { SUPPLIER_SEEDS, supplierRows, type SupplierSeedFile } from "@/lib/estimates/supplier-price/seed";
import { lookup, suggestLines, type SmartInput } from "@/lib/estimates/smart";
import { wordsFormula } from "@/lib/estimates/formulas/display";
import seed from "@/lib/estimates/seed-catalog.json";
import type { CatalogItem } from "@/lib/estimates/types";

const angelo = SUPPLIER_SEEDS.find((f) => f.supplier === "angelo")!;
const toItems = (f: SupplierSeedFile, rule = DEFAULT_SUPPLIER_RULE): CatalogItem[] => supplierRows(f).map((r, i) => {
  const p = priceRow(r.data, null, rule.text, rule.coef);
  return { id: `${f.supplier}${i}`, kind: "fabric", code: r.code, name: r.name, unit: "m", price: p.price, cost: (r.data.cutBuyCents ?? r.data.rollBuyCents) as number, data: { ...r.data, cutSellCents: p.cutSell, rollSellCents: p.rollSell } };
});
const BASE: CatalogItem[] = (seed as { items: Omit<CatalogItem, "id">[] }).items.map((x, i) => ({ id: String(i), ...x }) as CatalogItem);

describe("supplier price formula", () => {
  it("закупка × 3: cut by default, roll when the cut is missing, both prices kept", () => {
    const both = priceRow({ rollBuyCents: 980, cutBuyCents: 1570 }, null, "закупка × 3", 1);
    expect(both).toMatchObject({ price: 4710, cutSell: 4710, rollSell: 2940, cutMissing: false });
    const noCut = priceRow({ rollBuyCents: 1520, cutBuyCents: null }, null, "закупка × 3", 1);
    expect(noCut).toMatchObject({ price: 4560, cutSell: 4560, rollSell: 4560, cutMissing: true });
  });
  it("the words: цена рулона, цена среза, НДС, коэффициент; the VAT is a multiplier like the registry's", () => {
    const d = { rollBuyCents: 1000, cutBuyCents: 1500 };
    expect(priceRow(d, null, "цена_рулона × ндс × коэффициент", 2).price).toBe(Math.round(10 * 1.21 * 2 * 100));
    expect(priceRow(d, null, "цена среза × 2", 1).price).toBe(3000);
    expect(priceRow(d, null, "закупка × коэффициент", 3).price).toBe(4500);
    // spaces and the readable form of the stored formula
    expect(wordsFormula("закупка × коэффициент")).toBe("закупка × коэффициент");
  });
  it("a row without a price list: «закупка» is its cost price; the words of a price list have no value there", () => {
    expect(priceRow({}, 1000, "закупка × 2.42", 1).price).toBe(2420);
    expect(priceRow({}, 1000, "цена_рулона × 2", 1).price).toBeNull();
    expect(priceRow({}, null, "закупка × 2", 1).price).toBeNull();
  });
  it("a formula that does not read is refused", () => {
    expect(formulaProblem("закупка × 3")).toBeNull();
    expect(formulaProblem("закупка × ")).not.toBeNull();
    expect(formulaProblem("закупкаа × 3")).not.toBeNull();
    expect(formulaProblem("")).not.toBeNull();
  });
  it("the row's own formula wins over its supplier's; no supplier, no formula", () => {
    const rules = { angelo: { text: "закупка × коэффициент", coef: 3 } };
    expect(formulaFor({ supplier: "angelo" }, rules)).toEqual({ text: "закупка × коэффициент", coef: 3, own: false });
    expect(formulaFor({ supplier: "angelo", priceFormula: "закупка × 2" }, rules)).toMatchObject({ text: "закупка × 2", own: true });
    expect(formulaFor({}, rules)).toBeNull();
  });
  it("cut ↔ roll switch exists only when both prices differ", () => {
    expect(cutRollOf({ cutSellCents: 4710, rollSellCents: 2940 })).toEqual({ cut: 4710, roll: 2940 });
    expect(cutRollOf({ cutSellCents: 4560, rollSellCents: 4560 })).toBeNull();
    expect(cutRollOf({})).toBeNull();
  });
});

describe("the supplier's rule: «было → стало»", () => {
  const rows = [
    { id: "a", name: "A", price: 3000, cost: 1000, data: { supplier: "s", rollBuyCents: 1000, cutBuyCents: null, cutSellCents: 3000, rollSellCents: 3000 } },
    { id: "b", name: "B", price: 9999, cost: 1000, data: { supplier: "s", rollBuyCents: 1000, cutBuyCents: null, priceManual: true } },
    { id: "c", name: "C", price: 5000, cost: 1000, data: { supplier: "s", rollBuyCents: 1000, cutBuyCents: null, priceFormula: "закупка × 5" } },
    { id: "d", name: "D", price: 100, cost: 100, data: { supplier: "other", rollBuyCents: 100 } },
  ];
  it("recalculates its rows, keeps hand prices and own formulas, skips other suppliers", () => {
    const plan = planSupplier(rows, "s", { text: "закупка × коэффициент", coef: 3.5 });
    expect(plan.map((p) => [p.id, p.state, p.from, p.to])).toEqual([["a", "change", 3000, 3500], ["b", "manual", 9999, 9999], ["c", "ownFormula", 5000, 5000]]);
  });
  it("the same rule changes nothing", () => {
    expect(planSupplier([rows[0]], "s", { text: "закупка × коэффициент", coef: 3 })[0].state).toBe("same");
  });
});

describe("Angelo Decor file", () => {
  const items = toItems(angelo);
  it("97 rows, stable unique codes, kind, roll width, price list data", () => {
    expect(angelo.rows).toHaveLength(97);
    expect(items).toHaveLength(97);
    expect(new Set(items.map((i) => i.code)).size).toBe(97);
    expect(new Set(items.map((i) => i.name)).size).toBe(97);
    const r = items.find((i) => i.name === "Angelo 2802 · 300")!;
    expect(r.code).toBe("fabric:angelo 2802 300");
    expect(r.data).toMatchObject({ blockKind: "curtain", rollWidth: 3, supplier: "angelo", rollBuyCents: 1520, cutBuyCents: null, weightGsm: 510, composition: "100%P" });
    expect((r.data.aliases as string[])).toEqual(expect.arrayContaining(["2802", "Angelo 2802"]));
    const kinds = new Set(items.map((i) => i.data.blockKind));
    expect([...kinds].sort()).toEqual(["blackout", "curtain", "tulle"]);
  });
  it("× 3 of the purchase price; no cut → the roll; both given → cut by default", () => {
    const noCut = items.find((i) => i.name === "Angelo 2802 · 300")!;
    expect(noCut.price).toBe(4560);
    const both = items.find((i) => i.name === "Angelo C11 · 320")!;
    expect(both.price).toBe(Math.round(15.7 * 3 * 100));
    expect(both.data.rollSellCents).toBe(Math.round(9.8 * 3 * 100));
    for (const i of items) {
      const roll = i.data.rollBuyCents as number, cut = i.data.cutBuyCents as number | null;
      expect(i.price).toBe((cut ?? roll) * 3);
    }
    expect(items.filter((i) => i.data.cutBuyCents === null)).toHaveLength(11);
  });
});

describe("finding a supplier fabric by what a person says", () => {
  const ridex: SupplierSeedFile = { supplier: "ridex", label: "Ridex", version: "test", src: "test", rows: [
    { code: "Aria", kind: "Тюль", width_cm: 300, roll_buy: 5, cut_buy: 8, discontinued: true },
    { code: "Nova", kind: "Портьеры", width_cm: 280, roll_buy: 7, cut_buy: null },
  ] };
  const cat = [...BASE, ...toItems(angelo), ...toItems(ridex)];
  it("«Angelo 2802», «2802», «angelo c11», «Ridex Aria»", () => {
    expect(lookup(cat, ["fabric"], "Angelo 2802")?.item.name).toBe("Angelo 2802 · 300");
    expect(lookup(cat, ["fabric"], "2802")?.item.name).toBe("Angelo 2802 · 300");
    expect(lookup(cat, ["fabric"], "angelo c11")?.item.name).toBe("Angelo C11 · 320");
    expect(lookup(cat, ["fabric"], "Angelo 2802 col 5")?.item.name).toBe("Angelo 2802 · 300");
    expect(lookup(cat, ["fabric"], "Ridex Aria")?.item.name).toBe("Ridex Aria · 300");
    expect(lookup(cat, ["fabric"], "ridex nova")?.price).toBe(2100);
    expect(supplierRows(ridex)[0].data.discontinued).toBe(true);
  });
  it("a file of another supplier is one line in the registry (same shape)", () => {
    expect(supplierRows(ridex).map((r) => r.code)).toEqual(["fabric:ridex aria 300", "fabric:ridex nova 280"]);
  });
});

describe("assistant: the cut is not in the price list", () => {
  const cat = toItems(angelo);
  const input = (fabric: string): SmartInput => ({ positions: [{ title: "Гостиная", windows: 1, multiply: false, openings: [{ width: 2.4, height: 2.6 }], items: [{ type: "curtain", fabric, ratio: 2, panels: 2 }] }] });
  it("says «срез не указан, взят рулон» and prices the roll", () => {
    const r = suggestLines(input("Angelo 2802"), cat);
    expect(r.assumptions.find((a) => a.key === "cut_missing")?.text).toMatch(/Срез не указан, взят рулон/);
    expect(r.positions[0].lines.find((l) => l.kind === "fabric")?.price).toBe(4560);
  });
  it("silent when the cut is given or the price was said", () => {
    expect(suggestLines(input("Angelo C11"), cat).assumptions.some((a) => a.key === "cut_missing")).toBe(false);
    const said: SmartInput = input("Angelo 2802");
    (said.positions[0].items[0] as { price?: number }).price = 3000;
    expect(suggestLines(said, cat).assumptions.some((a) => a.key === "cut_missing")).toBe(false);
  });
});

describe("Ridex price lists 2026 + 2025", () => {
  const r26 = SUPPLIER_SEEDS.find((f) => f.supplier === "ridex" && f.version === "2026")!;
  const r25 = SUPPLIER_SEEDS.find((f) => f.supplier === "ridex" && f.version === "2025")!;
  const items = [...toItems(r26), ...toItems(r25)];
  it("140 + 240 rows, no duplicates (name and code carry the width), 2025 marked «выведено», nothing removed", () => {
    expect(r26.rows).toHaveLength(140);
    expect(r25.rows).toHaveLength(240);
    expect(items).toHaveLength(380);
    expect(new Set(items.map((i) => i.code)).size).toBe(380);
    expect(new Set(items.map((i) => i.name)).size).toBe(380);
    expect(toItems(r25).every((i) => i.data.discontinued === true)).toBe(true);
    expect(toItems(r26).some((i) => i.data.discontinued)).toBe(false);
    expect(items.every((i) => i.data.supplier === "ridex")).toBe(true);
  });
  it("× 3 for a cut / roll pair; only a cut → no roll price; only a roll → the roll", () => {
    const pair = items.find((i) => i.data.cutBuyCents != null && i.data.rollBuyCents != null)!;
    expect(pair.price).toBe((pair.data.cutBuyCents as number) * 3);
    expect(pair.data.rollSellCents).toBe((pair.data.rollBuyCents as number) * 3);
    const cutOnly = items.find((i) => i.data.rollBuyCents == null)!;
    expect(cutOnly.data.rollSellCents).toBeNull();
    expect(cutOnly.price).toBe((cutOnly.data.cutBuyCents as number) * 3);
    const roll = items.find((i) => i.data.cutBuyCents == null)!;
    expect(roll.price).toBe((roll.data.rollBuyCents as number) * 3);
  });
  it("Marble FR: loaded with «проверить цену», price from the roll", () => {
    const m = items.find((i) => i.name.startsWith("Ridex Marble FR"))!;
    expect(m.data).toMatchObject({ priceCheck: true, rollBuyCents: 2740, cutBuyCents: null });
    expect(String(m.data.note)).toMatch(/^проверить цену/);
    expect(m.price).toBe(8220);
  });
  it("finds «Ridex Aria Plain», «Aria Plain»", () => {
    const cat = [...BASE, ...items];
    expect(lookup(cat, ["fabric"], "Ridex Aria Plain")?.item.name).toMatch(/^Ridex Aria Plain · /);
    expect(lookup(cat, ["fabric"], "aria plain")?.item.name).toMatch(/^Ridex Aria Plain/);
  });
});

describe("fabric role from the price list row", () => {
  const cat = [...BASE, ...toItems(angelo)];
  const run = (fabric: string, role?: "tulle" | "curtain" | "blackout") => suggestLines({ positions: [{ title: "T", windows: 1, multiply: false, openings: [{ width: 2.4, height: 2.6 }], items: [{ type: "curtain", fabric, ratio: 2, panels: 2, ...(role ? { role } : {}) }] }] }, cat);
  const tulle = angelo.rows.find((r) => r.kind === "Тюль")!, dense = angelo.rows.find((r) => r.kind.startsWith("Плотные"))!, curt = angelo.rows.find((r) => r.kind === "Портьеры")!;
  const nm = (r: typeof tulle) => `Angelo ${r.code}`;
  const workOf = (res: ReturnType<typeof run>) => res.positions[0].lines.find((l) => l.kind === "work")?.price;
  it("tulle / curtain / blackout from the row's kind (work rate follows the kind)", () => {
    const rt = workOf(run(nm(tulle))), rc = workOf(run(nm(curt))), rb = workOf(run(nm(dense)));
    expect(rt).toBe(300); // work:tulle
    expect(rc).toBe(350); // dense
    expect(rb).toBe(350);
    // the roll width of the row is the drop width
    expect(run(nm(curt)).positions[0].lines.find((l) => l.kind === "fabric")).toBeTruthy();
  });
  it("a role said in the item wins over the row", () => {
    expect(workOf(run(nm(curt), "tulle"))).toBe(300);
  });
  it("«Elara …» still belongs to the old family (blackout, 2.8)", () => {
    const fam = suggestLines({ positions: [{ title: "T", windows: 1, multiply: false, openings: [{ width: 2.4, height: 2.6 }], items: [{ type: "curtain", fabric: "Elara 12", ratio: 2, panels: 2 }] }] }, BASE);
    expect(workOf(fam)).toBe(350);
  });
});
