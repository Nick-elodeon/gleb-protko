/**
 * Owner 16.12 (№439): lining, decor, the curtain tape and the bottom fabric are printed and shown UNDER the curtain, not under
 * «Papildus pakalpojumi». Rows stored before `attach` existed are classified at display time (no stored data rewritten); the
 * cornice, rails, montage, end caps and blinds stay extras; totals never change.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { attachedTo, denseTarget, rowKind } from "@/lib/estimates/attach";
import { attachedTo as uiAttachedTo } from "@/lib/estimates/ui";
import { fillDoc } from "@/lib/estimates/fill";
import { calcEstimate } from "@/lib/estimates/calc";
import { newDoc, newExtra } from "@/lib/estimates/blank";
import { DEFAULT_RULES } from "@/lib/estimates/rules";
import { pdfTables, renderEstimatePdf, SHEET_COMPANY } from "@/lib/estimates/pdf";
import { SMART_CATALOG_SEED } from "@/lib/estimates/smart";
import seed from "@/lib/estimates/seed-catalog.json";
import type { CatalogItem, EstimateDoc } from "@/lib/estimates/types";

const CATALOG = [...SMART_CATALOG_SEED.map((x) => ({ ...x, id: x.code })), ...(seed as { items: Omit<CatalogItem, "id">[] }).items.map((i) => ({ ...i, id: i.code }))] as CatalogItem[];
const R = DEFAULT_RULES;

/** №439-like: tulle Serim 28 + dense curtain IKS 968A on KS rails; extras typed by hand before `attach` existed. */
function doc439(opts: { attachOdere?: boolean } = {}): EstimateDoc {
  const d = newDoc({ number: "439" }); d.positions = [];
  const out = fillDoc({ montage: true, positions: [
    { title: "Viesistaba", windows: 1, openings: [{ width: 3, height: 2.6 }], items: [{ type: "curtain", fabric: "Serim 28", role: "tulle", ratio: 2, panels: 1 }, { type: "curtain", fabric: "IKS 968A", ratio: 2, panels: 2 }] },
  ] }, R, CATALOG, d).doc;
  const p = out.positions[0];
  p.extras = [
    newExtra({ name: "Odere BO", variant: "", qty: 6, unit: "m", price: 900 }),
    newExtra({ name: "Sliedes", variant: "KS balts", qty: 6, unit: "m", price: 750 }),
    newExtra({ name: "Dekoratīvā lente", variant: "AT.557B", qty: 6, unit: "m", price: 940 }),
    newExtra({ name: "Montāža", variant: "", qty: 1, unit: "gab.", price: 4000 }),
  ];
  if (opts.attachOdere) p.extras[0].attach = { block: p.blocks[1].id, as: "lining" };
  return out;
}

describe("rowKind: what goes under the curtain", () => {
  it.each([
    ["Odere BO", "", "lining"], ["Подкладка блэкаут", "", "lining"], ["Dekoratīvā lente", "AT.557B", "trim"], ["Бахрома", "", "trim"],
    ["Кисти", "", "trim"], ["Kistes", "", "trim"], ["Тесьма", "", "trim"], ["Шторная лента", "", "trim"], ["Lente", "5 cm", "trim"],
    ["Audums (apakša)", "Magic Velvet", "bottom"], ["Низ из другой ткани", "", "bottom"],
  ] as const)("%s %s → %s", (n, v, k) => expect(rowKind(n, v)).toBe(k));

  it.each([
    ["Montāža", ""], ["Sliedes", "KS balts"], ["Sliedes KS balts", ""], ["Gala uzgalis", ""], ["Наконечники", ""], ["Žalūzijas", "blackout"],
    ["Rullo žalūzijas", ""], ["Kronšteini", "10cm"], ["Карниз", ""], ["Подхваты", ""], ["Āķi sienas", ""], ["Atsēji", ""], ["Piegāde", ""], ["Монтаж", "подкладка"],
  ])("%s %s stays an extra", (n, v) => expect(rowKind(n, v)).toBeNull());
});

describe("attachedTo: the target block, editor and PDF alike", () => {
  it("un-attached Odere / decorative tape → the only dense curtain; rails / montage → extras", () => {
    const p = doc439().positions[0];
    const at = p.extras.map((e) => attachedTo(p, e));
    expect(at).toEqual([1, null, 1, null]);
    expect(p.extras.map((e) => uiAttachedTo(p, e))).toEqual(at); // the editor uses the same helper
    expect(p.extras.every((e) => !e.attach)).toBe(true); // nothing stored is rewritten
  });

  it("several dense curtains: the named one, none named → stays an extra; a rail row or a supplier row never moves", () => {
    const p = doc439().positions[0];
    const two = [...p.blocks, { ...p.blocks[1], id: "b-mv", lines: { ...p.blocks[1].lines, fabric: { ...p.blocks[1].lines.fabric, name: "MV 2282" } } }];
    expect(denseTarget(two, "Odere BO")).toBeNull();
    expect(denseTarget(two, "Odere BO MV 2282")).toBe(2);
    expect(attachedTo({ blocks: two }, newExtra({ name: "Odere BO" }))).toBeNull();
    expect(attachedTo(p, { ...newExtra({ name: "Odere BO" }), rail: true })).toBeNull();
    // a stored attach to a block that is gone → an extra
    expect(attachedTo(p, { ...newExtra({ name: "Odere BO" }), attach: { block: "gone", as: "lining" } })).toBeNull();
  });
});

describe("client PDF: lining and decor inside the curtain block", () => {
  const text = (d: EstimateDoc) => {
    const file = join(mkdtempSync(join(tmpdir(), "est-att-")), "t.pdf");
    writeFileSync(file, renderEstimatePdf(d, calcEstimate(d, R, CATALOG), { company: SHEET_COMPANY, lang: "lv" }));
    try { return execFileSync("pdftotext", ["-layout", file, "-"], { encoding: "utf8" }); } catch { return null; }
  };

  for (const attachOdere of [true, false]) {
    it(`${attachOdere ? "attached" : "un-attached (classified)"} Odere is in the IKS 968A block, not under «Papildus pakalpojumi»`, () => {
      const d = doc439({ attachOdere });
      const r = calcEstimate(d, R, CATALOG);
      const p = d.positions[0], pr = r.positions[0];
      const tb = pdfTables(p, pr);
      const curtain = tb.find((x) => x.block === 1)!;
      const extras = tb.find((x) => x.block === null)!;
      const names = (rows: typeof curtain.rows) => rows.map((x) => ("extra" in x ? x.extra.name : x.line.key));
      expect(names(curtain.rows).slice(-2)).toEqual(["Odere BO", "Dekoratīvā lente"]);
      expect(names(curtain.rows).indexOf("fabric")).toBe(0);
      expect(names(extras.rows)).toEqual(["Sliedes", "Montāža"]);
      // the money is calc's: tables sum to the window, the curtain's KOPĀ includes its rows
      expect(tb.reduce((s, x) => s + x.total, 0)).toBe(pr.blocksTotal + pr.extrasTotal);
      expect(tb.reduce((s, x) => s + x.vat, 0)).toBe(pr.blocks.reduce((s, b) => s + b.vat, 0) + pr.extrasVat);
      expect(curtain.total).toBe(pr.blocks[1].total + 5400 + 5640);

      const txt = text(d);
      if (txt === null) return; // no pdftotext here: the structure above holds
      const [blocks, rest] = txt.split("Papildus pakalpojumi");
      expect(rest).toBeDefined();
      expect(blocks).toContain("IKS 968A");
      expect(blocks).toMatch(/Odere BO/);
      expect(blocks).toMatch(/Dekoratīvā lente/);
      expect(blocks.indexOf("Odere BO")).toBeGreaterThan(blocks.indexOf("IKS 968A"));
      expect(rest).not.toMatch(/Odere|Dekoratīvā/);
      expect(rest).toMatch(/Sliedes/);
      expect(rest).toMatch(/Montāža/);
    });
  }

  it("totals are identical with and without the display grouping / stored attach", () => {
    const a = calcEstimate(doc439({ attachOdere: true }), R, CATALOG);
    const b = calcEstimate(doc439(), R, CATALOG);
    expect(a.total).toBe(b.total);
    expect(a.vat).toBe(b.vat);
    expect(a.positions[0].total).toBe(b.positions[0].total);
    expect(a.positions[0].extrasTotal).toBe(b.positions[0].extrasTotal);
  });

  it("nothing to attach → the PDF tables are the old ones (blocks, then all extras with calc's KOPĀ)", () => {
    const d = doc439();
    d.positions[0].extras = d.positions[0].extras.filter((e) => !rowKind(e.name, e.variant));
    const pr = calcEstimate(d, R, CATALOG).positions[0];
    const ex = pdfTables(d.positions[0], pr).find((x) => x.block === null)!;
    expect(ex.total).toBe(pr.extrasTotal);
    expect(ex.vat).toBe(pr.extrasVat);
  });
});
