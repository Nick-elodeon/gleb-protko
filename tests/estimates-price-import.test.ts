/**
 * «Загрузить прайс (PDF / фото)» — the pure part: the reader's answer (schema), cleaning, matching with the catalog («новая» / «уже есть»),
 * «было → стало», the plan of «Добавить» (only what is ticked, no duplicates, nothing removed), the split of a document into parts.
 */
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import {
  ApplyRow, ReadOutput, ReadRow as ReadRowSchema, cleanRows, dominantPriceType, matchCatalog, mergeRows, planApply, priceStatus, textHasPrice, fold,
  type CatalogLike, type ReadRow,
} from "@/lib/estimates/price-import-core";
import { makePdf } from "./pdf-fixture";

const row = (o: Partial<ReadRow> & { name: string }): ReadRow => ReadRowSchema.parse({ kind: "fabric", ...o });
const cat = (o: Partial<CatalogLike> & { name: string }): CatalogLike => ({ id: crypto.randomUUID(), kind: "fabric", code: `fabric:${o.name}`, price: null, cost: null, active: true, data: {}, ...o });
const create = (o: Record<string, unknown>) => ApplyRow.parse({ action: "create", kind: "fabric", ...o });

describe("the reader's answer", () => {
  it("is parsed with defaults; only the kinds of the price tabs are allowed", () => {
    const out = ReadOutput.parse({ rows: [{ kind: "fabric", name: "Yildiz 102", price: 12.5, priceType: "sell", rollWidth: 1.4, blockKind: "tulle", aliases: ["YLD 102"] }, { kind: "tape", name: "Lente 1:2" }] });
    expect(out.readable).toBe(true);
    expect(out.rows[1]).toMatchObject({ price: null, priceType: "unknown", aliases: [], rollWidth: null, section: null });
    expect(() => ReadOutput.parse({ rows: [{ kind: "montage", name: "x" }] })).toThrow();
    expect(() => ReadOutput.parse({ rows: [{ kind: "fabric", name: "x", price: -1 }] })).toThrow();
    expect(() => ReadOutput.parse({ rows: [{ kind: "fabric", name: "x", blockKind: "sofa" }] })).toThrow();
  });
});

describe("cleanRows", () => {
  it("drops empty names, merges the same name twice, keeps other spellings apart from the name, never invents fields", () => {
    const rows = cleanRows([
      row({ name: "  Yildiz  102 ", price: 12.499, aliases: ["YLD 102", "yildiz 102", "  "], rollWidth: 1.4, blockKind: "tulle" }),
      row({ name: "YILDIZ 102", price: 99 }),
      row({ name: "Lente", kind: "tape", price: 2.5, blockKind: "tulle", rollWidth: 3 }),
    ], "a.pdf");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ name: "Yildiz 102", price: 12.5, aliases: ["YLD 102"], rollWidth: 1.4, blockKind: "tulle", file: "a.pdf", warn: null });
    // fabric-only fields never leak to a tape
    expect(rows[1]).toMatchObject({ kind: "tape", blockKind: null, rollWidth: null, rollHeight: null });
  });
  it("removes a price the text of the document never prints (no guessed numbers), keeps the line", () => {
    const text = "Yildiz 102   12,50 EUR\nMV 12    24.00";
    const rows = cleanRows([row({ name: "Yildiz 102", price: 12.5 }), row({ name: "MV 12", price: 24 }), row({ name: "Blek 24", price: 18.9 })], "p.pdf", text);
    expect(rows.map((r) => [r.name, r.price, r.warn])).toEqual([["Yildiz 102", 12.5, null], ["MV 12", 24, null], ["Blek 24", null, "price"]]);
  });
  it("textHasPrice reads the common ways a price is written and not a part of a longer number", () => {
    expect(textHasPrice("cena 12,50 €", 12.5)).toBe(true);
    expect(textHasPrice("12.5", 12.5)).toBe(true);
    expect(textHasPrice("price: 40,00", 40)).toBe(true);
    expect(textHasPrice("code 112,50", 12.5)).toBe(false);
    expect(textHasPrice("1 12,5", 12.5)).toBe(true);
    expect(textHasPrice("2400", 24)).toBe(false);
  });
  it("mergeRows keeps one line per name across files; the price type is the one most lines say", () => {
    const a = cleanRows([row({ name: "A", price: 1, priceType: "cost" }), row({ name: "B", price: 2, priceType: "cost" })], "1");
    const b = cleanRows([row({ name: "a", price: 5 }), row({ name: "C", price: 3, priceType: "sell" })], "2");
    const all = mergeRows([a, b]);
    expect(all.map((r) => r.name)).toEqual(["A", "B", "C"]);
    expect(dominantPriceType(all)).toBe("cost");
    expect(dominantPriceType([])).toBe("sell");
  });
});

describe("matching with the catalog", () => {
  const items = [
    cat({ name: "Yildiz 102", price: 1250, data: { aliases: ["YLD 102"] } }),
    cat({ name: "MV", price: 2400, data: { aliases: ["Magic Velvet", "MV 2200"] } }),
    cat({ name: "Sliede/šina", kind: "rail", code: "rail:sliede", price: 2000 }),
    cat({ name: "Old", active: false, price: 100 }),
    cat({ name: "Darbs", kind: "service", code: "work:dense", price: 1000 }),
    cat({ name: "Kr 05", kind: "tkalns", code: "tkalns:kr05|balts", price: 111, cost: 46, data: { variant: "Balts" } }),
  ];
  it("finds the row by name (marks, case, spaces do not matter) or by «другие написания» of either side", () => {
    expect(matchCatalog({ kind: "fabric", name: "yildiz  102", aliases: [], variant: null }, items)?.name).toBe("Yildiz 102");
    expect(matchCatalog({ kind: "fabric", name: "Magic Velvet", aliases: [], variant: null }, items)?.name).toBe("MV");
    expect(matchCatalog({ kind: "fabric", name: "Something", aliases: ["mv 2200"], variant: null }, items)?.name).toBe("MV");
    expect(matchCatalog({ kind: "fabric", name: "YLD 102", aliases: [], variant: null }, items)?.name).toBe("Yildiz 102");
    expect(matchCatalog({ kind: "fabric", name: "Blek 24", aliases: [], variant: null }, items)).toBeNull();
  });
  it("is per tab: the same words on another tab are another row; a service kind finds the rail; rates rows are never a target", () => {
    expect(matchCatalog({ kind: "tape", name: "Yildiz 102", aliases: [], variant: null }, items)).toBeNull();
    expect(matchCatalog({ kind: "hardware", name: "sliede šina", aliases: ["Sliede/šina"], variant: null }, items)?.name).toBe("Sliede/šina");
    expect(matchCatalog({ kind: "service", name: "Darbs", aliases: [], variant: null }, items)).toBeNull();
  });
  it("finds a removed row too (so it is not added twice) and tkalns lines must agree on the variant", () => {
    expect(matchCatalog({ kind: "fabric", name: "old", aliases: [], variant: null }, items)?.active).toBe(false);
    expect(matchCatalog({ kind: "tkalns", name: "Kr 05", aliases: [], variant: "Balts" }, items)?.name).toBe("Kr 05");
    expect(matchCatalog({ kind: "tkalns", name: "Kr 05", aliases: [], variant: "Krāsains" }, items)).toBeNull();
  });
  it("«было → стало» in the chosen type of price", () => {
    const m = items[0];
    expect(priceStatus({ price: 14 }, m, "sell")).toEqual({ status: "changed", was: 1250 });
    expect(priceStatus({ price: 12.5 }, m, "sell")).toEqual({ status: "same", was: 1250 });
    expect(priceStatus({ price: 12.5 }, m, "cost")).toEqual({ status: "changed", was: null });
    expect(priceStatus({ price: null }, m, "sell")).toEqual({ status: "noprice", was: 1250 });
    expect(priceStatus({ price: 3 }, null, "sell")).toEqual({ status: "new", was: null });
  });
  it("fold", () => expect(fold("  Žalūzija-MV/22 ")).toBe("zaluzija mv 22"));
});

describe("planApply: only what is ticked, no duplicates, nothing removed", () => {
  const items = [cat({ name: "Yildiz 102", price: 1250, cost: 600 }), cat({ name: "Gone", active: false, price: 5 })];
  it("creates new lines, skips a name the catalog already has (even if added meanwhile) and a name that comes twice", () => {
    const plan = planApply([
      create({ name: "Blek 24", price: 1890 }), create({ name: "blek 24", price: 1 }), create({ name: "YLD", aliases: ["yildiz 102"] }), create({ name: "Gone" }),
    ], items, true);
    expect(plan.steps.map((s) => s.op)).toEqual(["create"]);
    expect(plan.skipped.map((s) => [s.name, s.why])).toEqual([["blek 24", "repeat"], ["YLD", "exists"], ["Gone", "exists"]]);
  });
  it("updates only the rows named, keeps cost out without the cost right, restores a removed row it updates, never touches the rest", () => {
    const [a, b] = items;
    const plan = planApply([
      ApplyRow.parse({ action: "update", id: a.id, price: 1400, cost: 700 }), ApplyRow.parse({ action: "update", id: a.id, price: 1 }),
      ApplyRow.parse({ action: "update", id: b.id, price: 9 }), ApplyRow.parse({ action: "update", id: crypto.randomUUID(), price: 9 }),
    ], items, false);
    expect(plan.steps).toEqual([{ op: "update", id: a.id, price: 1400, restore: false }, { op: "update", id: b.id, price: 9, restore: true }]);
    expect(plan.skipped.map((s) => s.why)).toEqual(["repeat", "gone"]);
  });
  it("an update that names no price changes nothing but the flag it was given; unknown fields are refused", () => {
    expect(planApply([ApplyRow.parse({ action: "update", id: items[0].id })], items, true).steps).toEqual([{ op: "update", id: items[0].id, restore: false }]);
    expect(() => ApplyRow.parse({ action: "delete", id: items[0].id })).toThrow();
    expect(() => ApplyRow.parse({ action: "create", kind: "roman_mech", name: "x" })).toThrow();
  });
  it("purchase prices of a new line are dropped without the cost right", () => {
    const plan = planApply([create({ name: "New", price: 100, cost: 50 })], [], false);
    expect(plan.steps[0]).toMatchObject({ op: "create", row: { price: 100, cost: null } });
  });
});

describe("a PDF is read with poppler (skipped where it is not installed)", () => {
  const have = (() => { try { execFileSync("pdftotext", ["-v"], { stdio: "ignore" }); return true; } catch { return false; } })();
  it.skipIf(!have)("text pages become text parts, blank pages (scans) become picture parts, the cut is announced", async () => {
    const { pdfPages, planParts } = await import("@/lib/estimates/price-import");
    const pages = await pdfPages(makePdf([["Yildiz 102   12,50", "MV 12   24,00 EUR", "Blek 24   18,90 EUR"], [], ["Tape 1:2   2,50"]]));
    expect(pages).toHaveLength(3);
    expect(pages[0]).toContain("Yildiz 102");
    expect(pages[1].trim()).toBe("");
    const stored = { assetId: "a", kind: "pdf" as const, name: "p.pdf" };
    const plan = planParts([{ file: "p.pdf", stored, pages }, { file: "photo.jpg", stored: { assetId: "b", kind: "image" as const, name: "photo.jpg" }, pages: null }]);
    expect(plan.truncated).toBe(false);
    expect(plan.parts[0].text).toContain("Blek 24");
    expect(plan.parts[0].text).toContain("Tape 1:2");
    expect(plan.parts[0].images).toEqual([]);
    expect(plan.parts[1].images).toEqual([{ assetId: "a", page: 2 }, { assetId: "b", page: null }]);
    const many = planParts([{ file: "x.pdf", stored, pages: Array.from({ length: 40 }, () => "") }]);
    expect(many.parts).toHaveLength(12);
    expect(many.truncated).toBe(true);
  });
});
