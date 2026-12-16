/**
 * Review 16.12 of the estimate page («пробежались глазами пользователя»): the pure parts behind the new editor, and a walk of
 * №437 as the estimator from Google Sheets does it — read it, check a fabric quantity, change the height, add tiebacks, change
 * «Сборка» to 1:2,5, answer the questions, delivery to Jūrmala, 10 % discount. Bug Q: brackets deleted by hand never come back
 * with a refill (a new size, a chip, the assistant), a row typed by hand under the same name has no twin.
 */
import { describe, expect, it } from "vitest";
import { applyChoice, fillDoc, mergeHandEdits, refillPosition, smartPositionOf, smartPositionWithSize } from "@/lib/estimates/fill";
import { calcEstimate } from "@/lib/estimates/calc";
import { extraKey, newBlock, newDoc, newExtra, newPosition } from "@/lib/estimates/blank";
import { DEFAULT_RULES } from "@/lib/estimates/rules";
import { DEFAULT_SMART_RULES } from "@/lib/estimates/smart/rules";
import { applyOps, diffDocs } from "@/lib/estimates/assistant-ops";
import { markExtras } from "@/lib/estimates/assistant";
import { SMART_CATALOG_SEED, type SmartInput, type SmartPosition } from "@/lib/estimates/smart";
import { changedCells, confirmAll, foldOf, hasRowDiscount, isMetres, itemOfBlock, blockOfItem, panelsOf, priceInDoc, qtyText, QUICK_ROWS, questionRow, questionsByRow, questionsOf, questionText, removeAt, removeExtra, setFold } from "@/lib/estimates/ui";
import { plainFormula } from "@/components/estimates/fx";
import seed from "@/lib/estimates/seed-catalog.json";
import type { CatalogItem, EstimateDoc, PositionInput } from "@/lib/estimates/types";

const CATALOG = [...SMART_CATALOG_SEED.map((x) => ({ ...x, id: x.code })), ...(seed as { items: Omit<CatalogItem, "id">[] }).items.map((i) => ({ ...i, id: i.code }))] as CatalogItem[];
/** «Кронштейны отдельной строкой: да» («Правила», owner 16.12; default no): these cases are about the bracket row. */
const R = { ...DEFAULT_RULES, smart: { ...DEFAULT_SMART_RULES, bracketsLine: true } };

/** №437 as the fill made it: Viesistaba 3.78 × 2.494 (Serim 28 tulle 1:2, MV 2282 pair 1:1.7 cut by height, KS balts), 2.98 × 2.79. */
function doc437(): EstimateDoc {
  const d = newDoc({ number: "437" }); d.positions = [];
  const input: SmartInput = { montage: true, delivery: { place: "Rīga" }, positions: [
    { title: "Viesistaba", windows: 1, openings: [{ width: 3.78, height: 2.494 }], items: [{ type: "curtain", fabric: "Serim 28", role: "tulle", ratio: 2, panels: 1 }, { type: "curtain", fabric: "MV 2282", ratio: 1.7, panels: 2 }, { type: "cornice", profile: "KS balts", rows: 2 }, { type: "extra", name: "Āķi sienas", qty: 2, price: 400 }, { type: "extra", name: "Atsēji", veids: "samta", qty: 2, price: 1000 }] },
    { title: "Viesistaba", windows: 1, openings: [{ width: 2.98, height: 2.79 }], items: [{ type: "curtain", fabric: "Serim 28", role: "tulle", ratio: 2, panels: 1 }, { type: "cornice", profile: "KS balts", rows: 1 }] },
  ] };
  return fillDoc(input, R, CATALOG, d).doc;
}
const refill = (p: PositionInput, size: Partial<Pick<PositionInput, "width" | "height" | "cornice">> = {}) => {
  const q = structuredClone(p); Object.assign(q, size);
  return refillPosition(q, smartPositionOf(q), R, CATALOG, true).position;
};
const kinds = (p: PositionInput) => p.extras.map((e) => e.sv?.k ?? e.name);

describe("Q: brackets deleted by hand stay deleted; no twins", () => {
  it("the fill makes Sliedes + Kronšteini with the cornice, and asks about the brackets", () => {
    const p = doc437().positions[0];
    expect(kinds(p)).toEqual(expect.arrayContaining(["rail", "bracket"]));
    expect(p.smart!.assumptions.some((a) => a.key === "brackets")).toBe(true);
    expect(questionText(p.smart!.assumptions.find((a) => a.key === "brackets")!.text)).toMatch(/^Кронштейнов \d+ шт на 3,78 м\. Верно\?$/);
  });
  it("deleted in the editor: remembered, its question goes, a new height does not bring it back", () => {
    const d = doc437();
    const p = d.positions[0];
    const bi = p.extras.findIndex((e) => e.sv?.k === "bracket");
    expect(removeAt(d, { pi: 0, ei: bi })).toBe(true);
    expect(p.smart!.removed).toEqual(["k:bracket"]);
    expect(p.smart!.assumptions.some((a) => a.key === "brackets")).toBe(false);
    const q = refill(p, { height: 2.79 });
    expect(kinds(q)).not.toContain("bracket");
    expect(q.smart!.removed).toEqual(["k:bracket"]);
    expect(q.smart!.assumptions.some((a) => a.key === "brackets")).toBe(false);
    // the montage still counts the rails; Āķi / Atsēji keep their values
    expect(kinds(q)).toContain("rail");
    expect(q.extras.find((e) => e.name === "Atsēji")!.price).toBe(1000);
  });
  it("an estimate saved before the list (№437 live): a rail without its brackets means they were deleted — the assistant's «высота 2.79» adds no «Kronšteini 8 gab.»", async () => {
    const d = doc437();
    const p = d.positions[0];
    p.extras.splice(p.extras.findIndex((e) => e.sv?.k === "bracket"), 1); // deleted by the old editor: nothing remembered
    const after = await applyOps(d, [{ op: "setPosition", pos: 1, pid: p.id, height: 2.79 }], { rules: R, catalog: CATALOG });
    expect(kinds(after.positions[0])).not.toContain("bracket");
    const ch = diffDocs(d, after, calcEstimate(d, R, CATALOG), calcEstimate(after, R, CATALOG));
    expect(ch.filter((c) => /Kronšt/.test(c.field))).toEqual([]);
    expect(ch.find((c) => c.field === "высота")).toMatchObject({ before: "2,494", after: "2,79" });
  });
  it("a row typed by hand under the same name stands for the suggested one (no twin), and its question goes", () => {
    const d = doc437();
    const p = d.positions[0];
    p.extras.splice(p.extras.findIndex((e) => e.sv?.k === "bracket"), 1);
    p.extras.push(newExtra({ name: "Kronšteini", variant: "10cm, balts", qty: 6, unit: "gab.", price: 220 }));
    const q = refill(p, { height: 2.6 });
    expect(q.extras.filter((e) => /kron/i.test(e.name))).toHaveLength(1);
    expect(q.extras.find((e) => /kron/i.test(e.name))!.qty).toBe(6);
  });
  it("a kind deleted only while another row of it stands is not remembered; the other window is untouched", () => {
    const p = doc437().positions[0];
    p.extras.push(structuredClone(p.extras.find((e) => e.sv?.k === "bracket")!));
    removeExtra(p, p.extras.findIndex((e) => e.sv?.k === "bracket"));
    expect(p.smart!.removed ?? []).toEqual([]);
    expect(extraKey({ name: "Atsēji", variant: "samta", k: "extra" })).toBe("n:Atsēji|samta");
    expect(extraKey({ name: "Kronšteini", variant: "", k: "bracket" })).toBe("k:bracket");
  });
  it("mergeHandEdits: a hand-added row of another name is kept, the fresh block ratio wins over the old one", () => {
    const p = doc437().positions[0];
    p.extras.push(newExtra({ name: "Kistes", qty: 2, price: 1500 }));
    const input = applyChoice(smartPositionOf(p), { key: "ratio", item: 1 }, "2.5");
    const q = refillPosition(p, input, R, CATALOG, true).position;
    expect(q.extras.some((e) => e.name === "Kistes")).toBe(true);
    expect(q.blocks[1].fold).toBe(2.5);
    expect(mergeHandEdits(q, p).blocks[1].fold).toBe(2.5);
    // «вернуть» of «Сборка»: the ratio leaves the input
    expect((applyChoice(input, { key: "ratio", item: 1 }, "").items[1] as { ratio?: number }).ratio).toBeUndefined();
  });
});

describe("the estimator's walk of №437 (the pure side of every step)", () => {
  it("understands it at a glance: product lines, ratios, panels / drops, units and 2-decimal metres", () => {
    const d = doc437();
    const p = d.positions[0];
    expect(itemOfBlock(p, 0)).toBe(0); expect(itemOfBlock(p, 1)).toBe(1); expect(blockOfItem(p, 1)).toBe(1); expect(blockOfItem(p, 2)).toBeNull();
    expect(foldOf(p, 0, R)).toMatchObject({ value: 2, smart: true, isDefault: true });
    expect(foldOf(p, 1, R)).toMatchObject({ value: 1.7, smart: true, isDefault: false });
    const mv = panelsOf(p, 1);
    expect(mv.panels).toBe(2);
    expect(mv.drops).toBe(6); // owner's sheet Tāme (427): 3 drops a panel on MV 1.40
    expect(mv.roll).toBe(1.4);
    expect(panelsOf(p, 0).panels).toBe(1);
    expect(qtyText(20.788, true)).toBe("20,79");
    expect(qtyText(7.8, true)).toBe("7,80");
    expect(qtyText(56.7, false)).toBe("56,7");
    expect(qtyText(8, false)).toBe("8");
    expect(isMetres("m")).toBe(true); expect(isMetres("м строчки")).toBe(true); expect(isMetres("m²")).toBe(false); expect(isMetres("gab.")).toBe(false);
  });
  it("checks a fabric quantity: the card says it in words, then the formula", () => {
    const p = doc437().positions[0];
    const work = p.blocks[0].lines.work.fx!;
    expect(plainFormula(work, "work")).toBe("высота × 2 края + лента × 2 строчки");
    const fabric = p.blocks[1].lines.fabric.fx!;
    expect(plainFormula(fabric, "fabric")).toMatch(/^\(высота \+ 0,\d+ припуск\) × 6 полотна/);
    const br = doc437().positions[0].extras.find((e) => e.sv?.k === "bracket")!.fx!;
    expect(plainFormula(br, "bracket")).toMatch(/× 2 кронштейна на метр \(округлить, не меньше 2\)$/);
  });
  it("changes the height: the cells that changed light up, the size first", () => {
    const d = doc437();
    const p2 = refill(d.positions[0], { height: 2.79 });
    const after = { ...d, positions: [p2, d.positions[1]] };
    const ch = changedCells(d, after, calcEstimate(d, R, CATALOG), calcEstimate(after, R, CATALOG));
    expect(ch.cells.has(`${p2.id}:w#h`)).toBe(true);
    // refilled blocks get new ids: matched by kind and order, the fabric of the MV curtain changed
    expect(ch.cells.has(`${p2.id}:${p2.blocks[1].id}:fabric#q`)).toBe(true);
    expect(ch.cells.has(`${p2.id}:${p2.blocks[1].id}:fabric#t`)).toBe(true);
    expect([...ch.cells].some((c) => c.startsWith(`${d.positions[1].id}:`))).toBe(false);
    expect(ch.rows).toBeGreaterThan(3);
  });
  it("adds tiebacks: the price this estimate already has", () => {
    const d = doc437();
    const q = QUICK_ROWS[0];
    expect(priceInDoc(d, q.find)).toEqual({ price: 1000, variant: "samta", unit: "gab." });
    expect(priceInDoc(d, QUICK_ROWS[2].find)).toBeNull();
  });
  it("«Сборка» of a typed block: the fold and the tape label follow (one source of truth)", () => {
    const b = newBlock("curtain", { fabric: "Blek 24" });
    expect(b.lines.tape.name).toBe("1:2");
    setFold(b, 2.5, R);
    expect(b.fold).toBe(2.5); expect(b.lines.tape.name).toBe("1:2.5");
    setFold(b, null, R);
    expect(b.fold).toBeNull(); expect(b.lines.tape.name).toBe("1:2");
    const named = newBlock("curtain", { tape: "Wave" });
    setFold(named, 2.5, R);
    expect(named.lines.tape.name).toBe("Wave");
    const p = newPosition({ blocks: [newBlock("curtain")] });
    expect(foldOf(p, 0, R)).toEqual({ value: 2, isDefault: true, smart: false });
  });
  it("answers the questions: each points at its row (amber dot), «Подтвердить все» clears them", () => {
    const d = doc437();
    const qs = questionsOf(d);
    expect(qs.length).toBeGreaterThan(0);
    const p = d.positions[0];
    const br = qs.find((q) => q.key === "brackets" && q.pi === 0)!;
    expect(questionRow(d, br)).toBe(`${p.id}:e:${p.extras.find((e) => e.sv?.k === "bracket")!.id}`);
    const byRow = questionsByRow(d);
    expect([...byRow.values()].flat().length).toBe(qs.filter((q) => questionRow(d, q)).length);
    expect(questionRow(d, { positionId: p.id, key: "montage_curtains" })).toBe(`${p.id}:m`);
    expect(questionRow(d, { positionId: p.id, key: "delivery" })).toBeNull();
    expect(questionRow(d, { positionId: p.id, key: "panels", item: 1 })).toBe(`${p.id}:${p.blocks[1].id}:fabric`);
    expect(confirmAll(d)).toBe(qs.length);
    expect(questionsOf(d)).toEqual([]);
  });
  it("delivery to Jūrmala (30 €) and a 10 % discount: Kopējā summa, t.sk. PVN, Atlaide −10 % = −x", () => {
    const d = doc437();
    d.delivery = { mode: "company", zone: "near", price: null, place: "Jūrmala" };
    d.discount = 10;
    const r = calcEstimate(d, R, CATALOG);
    expect(r.delivery).toBe(3000);
    expect(r.discount).toBe(Math.round(r.total * 0.1));
    expect(r.totalWithDiscount).toBe(r.total - r.discount);
    expect(r.vat).toBe(Math.round((r.totalWithDiscount * 21) / 121));
  });
  it("a row discount shows the «Atlaide» column; none — hidden", () => {
    const d = doc437();
    const r = calcEstimate(d, R, CATALOG);
    expect(hasRowDiscount(r.positions[0], d.positions[0])).toBe(false);
    d.positions[0].extras[0].discount = 5;
    expect(hasRowDiscount(calcEstimate(d, R, CATALOG).positions[0], d.positions[0])).toBe(true);
  });
  it("the assistant: changes only the «extra» ops make are marked «Заодно»", async () => {
    const d = doc437();
    const env = { rules: R, catalog: CATALOG };
    const pid = d.positions[0].id;
    const ops = [{ op: "setPosition" as const, pos: 1, pid, height: 2.6 }, { op: "setDiscount" as const, percent: 5, extra: true }];
    const after = await applyOps(d, ops, env);
    const ra = calcEstimate(d, R, CATALOG);
    const marked = await markExtras(d, ops, env, diffDocs(d, after, ra, calcEstimate(after, R, CATALOG)), (x) => calcEstimate(x, R, CATALOG), ra);
    expect(marked.find((c) => c.field === "скидка")).toMatchObject({ extra: true });
    expect(marked.find((c) => c.field === "высота")!.extra).toBeUndefined();
    // without marked ops nothing is extra
    const plain = await markExtras(d, [ops[0]], env, diffDocs(d, after, ra, calcEstimate(after, R, CATALOG)), (x) => calcEstimate(x, R, CATALOG), ra);
    expect(plain.some((c) => c.extra)).toBe(false);
  });
});

describe("helpers", () => {
  it("questionText keeps new texts and turns old «— проверьте» into a question with commas", () => {
    expect(questionText("Кронштейнов взято 8 шт на 3.78 м — проверьте")).toBe("Кронштейнов 8 шт на 3,78 м. Верно?");
    expect(questionText("«MV 2282»: взята пара полотен. Одно полотно или пара?")).toBe("«MV 2282»: взята пара полотен. Одно полотно или пара?");
  });
  it("smart input of a hand-typed position has no items to map", () => {
    const p = newPosition({ blocks: [newBlock("tulle")] });
    expect(itemOfBlock(p, 0)).toBeNull();
    expect(smartPositionWithSize(p).input.items.length).toBe(1);
    expect((smartPositionOf(p) as SmartPosition).items[0].type).toBe("curtain");
  });
});
