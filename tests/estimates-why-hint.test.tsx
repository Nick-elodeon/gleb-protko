/**
 * The «почему» card of a line (owner 16.12, №439 window 1, tulle «Audums Peri Tull»): a line typed over (9,20 м × 18,00 €) said
 * «… → 9.3 м; цены нет — впишите». Now: what the line holds first, then the system's value («вернуть расчёт») with its explanation;
 * never «цены нет» on a line with a price; untouched lines as before; «по правилам на момент создания сметы» when the rules in force
 * would suggest another number (the estimate itself is not recalculated).
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }), usePathname: () => "/orders/estimates", useSearchParams: () => new URLSearchParams() }));

import { EstimateEditor } from "@/components/estimates/editor";
import { lineHint, stripPriceMissing } from "@/lib/estimates/why-hint";
import { oldRuleRows } from "@/lib/estimates/why-rules";
import { fillDoc } from "@/lib/estimates/fill";
import { calcEstimate } from "@/lib/estimates/calc";
import { rowKey } from "@/lib/estimates/ui";
import { DEFAULT_RULES } from "@/lib/estimates/rules";
import { newDoc } from "@/lib/estimates/blank";
import { SMART_CATALOG_SEED, type SmartInput } from "@/lib/estimates/smart";
import type { CatalogItem, EstimateRules } from "@/lib/estimates/types";
import seed from "@/lib/estimates/seed-catalog.json";

const CATALOG = [...SMART_CATALOG_SEED.map((x) => ({ ...x, id: x.code })), ...(seed as { items: Omit<CatalogItem, "id">[] }).items.map((i) => ({ ...i, id: i.code }))] as CatalogItem[];
/** Money is printed with a no-break space before «€». */
const sp = (s: string) => s.replace(/[\u00a0\u202f]/g, " ");
const WHY_439 = "4.5×2 + 0.26 припуск на подгибы и срез = 9.26, вверх до 0.1 → 9.3 м (кроим по ширине рулона: высота 2.7 ≤ 3.09 м); цены нет — впишите";
const decode = (s: string) => sp(s).replace(/&quot;/g, "\"").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");

describe("lineHint", () => {
  it("№439 tulle: hand qty + price → starts with the hand values, then the system's value; no «цены нет»", () => {
    const h = sp(lineHint({ why: WHY_439, qty: 9.2, price: 1800, discount: 50, total: 8280, qtyHand: true, priceHand: true, sysQty: 9.3, sysPrice: 0, unit: "м", metres: true })!);
    expect(h.startsWith("Вписано вручную: 9,20 м × 18,00 € − 50% = 82,80 €.")).toBe(true);
    expect(h).toContain("Расчёт системы (его вернёт «вернуть расчёт»): 9,30 м — 4.5×2 + 0.26 припуск на подгибы и срез = 9.26, вверх до 0.1 → 9.3 м (кроим по ширине рулона: высота 2.7 ≤ 3.09 м)");
    expect(h).not.toMatch(/цены нет|впишите/);
  });
  it("an untouched line: the stored explanation as it was", () => {
    const why = "ткань 5.1 + 0.1 на заправку концов = 5.2 м";
    expect(lineHint({ why, qty: 5.2, price: 120, total: 624, qtyHand: false, priceHand: false, sysQty: 5.2, sysPrice: 120, unit: "м", metres: true })).toBe(why);
    // a value equal to the suggestion is not «hand» either
    expect(lineHint({ why, qty: 5.2, price: 120, total: 624, qtyHand: true, priceHand: true, sysQty: 5.2, sysPrice: 120, unit: "м", metres: true })).toBe(why);
    // no price yet: the request stays
    expect(lineHint({ why: WHY_439, qty: 9.3, price: 0, total: 0, qtyHand: false, priceHand: false, sysQty: 9.3, sysPrice: 0, unit: "м", metres: true })).toBe(WHY_439);
    expect(lineHint({ why: null, qty: 1, price: 0, total: 0, qtyHand: false, priceHand: false, unit: "м", metres: true })).toBeNull();
  });
  it("a price that came later (catalog) cuts «цены нет — впишите» / «— цену впишите» from an untouched line", () => {
    expect(lineHint({ why: WHY_439, qty: 9.3, price: 1800, total: 16740, qtyHand: false, priceHand: false, sysQty: 9.3, sysPrice: 1800, unit: "м", metres: true }))
      .toBe("4.5×2 + 0.26 припуск на подгибы и срез = 9.26, вверх до 0.1 → 9.3 м (кроим по ширине рулона: высота 2.7 ≤ 3.09 м)");
    expect(stripPriceMissing("Pierīga: другой город — цену впишите")).toBe("Pierīga: другой город");
  });
  it("only the price typed: the system's quantity and price; a sum line (montage) in euros; the formula when there is no text", () => {
    const h = sp(lineHint({ why: "x", qty: 9.3, price: 1800, total: 16740, qtyHand: false, priceHand: true, sysQty: 9.3, sysPrice: 1500, unit: "м", metres: true })!);
    expect(h.split("\n")[1]).toBe("Расчёт системы (его вернёт «вернуть расчёт»): 9,30 м × 15,00 € — x");
    const m = sp(lineHint({ why: null, qty: 1, price: 15000, total: 15000, qtyHand: false, priceHand: true, sysPrice: 12096, fx: { t: "{M} × {r}", v: { M: 7.56, r: 16 } }, unit: "", metres: false, sum: true })!);
    expect(m).toBe("Вписано вручную: 150,00 €.\nРасчёт системы (его вернёт «вернуть расчёт»): 120,96 € — 7.56 × 16 = 120,96");
  });
  it("by the rules of the estimate's day: said on an untouched and on a typed line", () => {
    expect(lineHint({ why: "a", qty: 1, price: 1, total: 1, qtyHand: false, priceHand: false, sysQty: 1, unit: "м", metres: true, oldRules: true })).toBe("a — посчитано по правилам на момент создания сметы — в новых сметах формула другая");
    expect(lineHint({ why: "a", qty: 2, price: 1, total: 2, qtyHand: true, priceHand: false, sysQty: 1, unit: "м", metres: true, oldRules: true })!.split("\n")[2]).toBe("(посчитано по правилам на момент создания сметы — в новых сметах формула другая)");
  });
});

const TULLE: SmartInput = { positions: [{ title: "Viesistaba", openings: [{ width: 4.5, height: 2.7 }], items: [{ type: "curtain", fabric: "Peri Tull", panels: 1, ratio: 2 }] }], montage: false };
const withF = (f: EstimateRules["formulas"]): EstimateRules => ({ ...DEFAULT_RULES, formulas: f });
/** The tulle of №439 filled by the system (a fresh document: only the filled window). */
const filled = () => { const d = newDoc({}, DEFAULT_RULES); d.positions = []; return fillDoc(TULLE, DEFAULT_RULES, CATALOG, d).doc; };

describe("the editor card and the rows by the old rules", () => {
  it("editor: the typed tulle line's card starts with the hand values; an untouched line keeps its text", () => {
    const doc = filled();
    const b = doc.positions[0].blocks[0];
    const work = b.lines.work.why!;
    expect(work).toBeTruthy();
    Object.assign(b.lines.fabric, { why: WHY_439, needs: "price", qty: 9.2, price: 1800, sv: { ...b.lines.fabric.sv!, qty: 9.3, price: 0 } });
    const view = { id: "00000000-0000-4000-8000-000000000439", number: 439, status: "draft" as const, rev: 1, orderId: null, orderNumber: null, quoteId: null, doc, updatedAt: new Date().toISOString() };
    const html = decode(renderToStaticMarkup(<EstimateEditor initial={view} rules={DEFAULT_RULES} catalog={CATALOG} canWrite canCost requisites="SIA X" />));
    const texts = [...html.matchAll(/data-why-text="">([^<]*)</g)].map((m) => m[1]);
    const fabric = texts.find((x) => x.includes("9.26"))!;
    expect(fabric.startsWith("Вписано вручную: 9,20 м × 18,00 €")).toBe(true);
    expect(fabric).toContain("Расчёт системы");
    expect(fabric).not.toMatch(/цены нет|впишите/);
    expect(texts).toContain(work);
    // the total in the card is the line's total
    const l = calcEstimate(doc, DEFAULT_RULES, CATALOG).positions[0].blocks[0].lines[0];
    expect(fabric).toContain(`= ${(l.total / 100).toFixed(2).replace(".", ",")} €`);
  });
  it("oldRuleRows: a row whose suggestion the current rules would change is listed; the same rules → none", () => {
    const doc = filled();
    const p = doc.positions[0], b = p.blocks[0];
    expect(oldRuleRows(doc, DEFAULT_RULES, DEFAULT_RULES, CATALOG)).toEqual([]);
    const cur = withF({ "curtain.hooks": { text: "полотна × (округлить_вверх(ширина ÷ полотна × крючков_на_метр) + 2)", version: 2 } });
    const rows = oldRuleRows(doc, DEFAULT_RULES, cur, CATALOG);
    expect(rows).toContain(rowKey.line(p, b, "hooks"));
    expect(rows).not.toContain(rowKey.line(p, b, "fabric"));
    // a value not explained by the frozen rules (an older code) is not claimed to be theirs
    b.lines.hooks.sv!.qty += 1;
    expect(oldRuleRows(doc, DEFAULT_RULES, cur, CATALOG)).not.toContain(rowKey.line(p, b, "hooks"));
  });
});
