/** «Расчёт смет»: the editor and the list render on the server with real data (sheet blocks in order, live totals, cost section only when allowed). */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }), usePathname: () => "/orders/estimates", useSearchParams: () => new URLSearchParams() }));

import { EstimateEditor } from "@/components/estimates/editor";
import { EstimatesList } from "@/components/estimates/list";
import { PriceScreen } from "@/components/estimates/prices";
import { NumCell } from "@/components/estimates/fields";
import { FxContext } from "@/components/estimates/fx";
import { buildDoc, buildSmartDoc, roughParse } from "@/lib/estimates/parse";
import { DEFAULT_RULES } from "@/lib/estimates/rules";
import { calcEstimate } from "@/lib/estimates/calc";
import { fmtMoney } from "@/lib/money";
import type { CatalogItem } from "@/lib/estimates/types";
import seed from "@/lib/estimates/seed-catalog.json";

const catalog = (seed as { items: Omit<CatalogItem, "id">[] }).items.map((i) => ({ ...i, id: i.code })) as CatalogItem[];
const doc = buildDoc(roughParse("кухня, окно 2.40×2.60, тюль Yildiz 102, плотные Blek 24, карниз 2.6, монтаж, доставка Юрмала"), DEFAULT_RULES, catalog);
doc.number = "425";
const view = { id: "00000000-0000-4000-8000-000000000001", number: 425, status: "draft" as const, rev: 1, orderId: null, orderNumber: null, quoteId: null, doc, updatedAt: new Date().toISOString() };

describe("estimate screens", () => {
  it("editor: sheet blocks in the sheet's order, totals equal the calculator", () => {
    const html = renderToStaticMarkup(<EstimateEditor initial={view} rules={DEFAULT_RULES} catalog={catalog} canWrite canCost requisites="SIA X" />);
    const order = ["Pasūtījuma parametri", "Detalizēti parametri", "Papildus pakalpojumi", "Montāžas maksa", "Piezīmes", "Piegāde uz adresi", "Priekšapmaksa", "Pašizmaksas aprēķins"].map((s) => html.indexOf(s));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const r = calcEstimate(doc, DEFAULT_RULES, catalog);
    expect(html).toContain(fmtMoney(r.totalWithDiscount, { decimals: "always" }).replace(/ /g, " ").split(" ")[0]);
    expect(html).toContain("Yildiz 102");
    expect(html).not.toMatch(/Claude|Anthropic/);
  });
  it("editor without the cost right hides «Pašizmaksas aprēķins»; read-only has no add buttons", () => {
    const html = renderToStaticMarkup(<EstimateEditor initial={view} rules={DEFAULT_RULES} catalog={catalog} canWrite={false} canCost={false} requisites="SIA X" />);
    expect(html).not.toContain("Pašizmaksas aprēķins");
    expect(html).not.toContain("Окно / комната");
  });
  it("list renders rows and the empty state", () => {
    const row = { id: view.id, number: 425, status: "draft" as const, title: "Virtuve · Aizkari", clientName: "Jānis", totalCents: 94061, orderId: null, contactId: null, quoteId: null, source: "telegram", updatedAt: new Date().toISOString(), createdAt: new Date().toISOString() };
    expect(renderToStaticMarkup(<EstimatesList initial={[row]} canWrite />)).toContain("№425");
    expect(renderToStaticMarkup(<EstimatesList initial={[]} canWrite={false} />)).toContain("Смет пока нет");
  });
  it("smart fill: «Подобрать строки», «why» marks and assumption chips are shown", () => {
    const sd = buildSmartDoc(roughParse("кухня, окно 2.40×2.60, тюль Yildiz 102, плотные Blek 24, карниз 2.6, монтаж, доставка в юрмалу"), DEFAULT_RULES, catalog).doc;
    const html = renderToStaticMarkup(<EstimateEditor initial={{ ...view, doc: sd }} rules={DEFAULT_RULES} catalog={catalog} canWrite canCost requisites="SIA X" />);
    expect(html).toContain("Подобрать строки");
    expect(html).toContain("Взято по умолчанию");
    expect(html).toContain("Пара");
    // a «?» popover for every line kind: curtain lines, extras (rails, brackets), montage and delivery
    const whys: string[] = [];
    for (const p of sd.positions) {
      for (const b of p.blocks) for (const k of ["fabric", "work", "tape", "hooks"] as const) if (b.lines[k].why) whys.push(b.lines[k].why!);
      for (const e of p.extras) if (e.why) whys.push(e.why);
      if (p.montage.why) whys.push(p.montage.why);
    }
    if (sd.delivery.why) whys.push(sd.delivery.why);
    expect(sd.delivery.why).toBeTruthy();
    expect(sd.positions[0].montage.why).toBeTruthy();
    expect(sd.positions[0].extras.every((e) => e.why)).toBe(true);
    const esc = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");
    const tips = [...html.matchAll(/<div[^>]*role="tooltip"[^>]*>([\s\S]*?)<\/div>/g)].map((m) => m[1]);
    for (const w of whys) expect(tips, w).toContain(esc(w));
    expect(html).toMatch(/aria-expanded="false"[^>]*aria-describedby="[^"]+"/);
  });
  it("price screen renders the fabrics tab; purchase column only with the cost right", () => {
    const rows = catalog.map((c) => ({ ...c, active: true, origin: "seed", updatedAt: new Date().toISOString() }));
    const html = renderToStaticMarkup(<PriceScreen initialItems={rows} initialRules={DEFAULT_RULES} canWrite canCost />);
    expect(html).toContain("Peri Tull");
    expect(html).toContain("Закупка");
    expect(renderToStaticMarkup(<PriceScreen initialItems={rows} initialRules={DEFAULT_RULES} canWrite={false} canCost={false} />)).not.toContain("Закупка");
  });
  it("formulas: «ƒ» on every automatic number, the formula in the cell's title, hand formulas marked; no «Формулы расчёта» tab", () => {
    const sd = buildSmartDoc(roughParse("кухня, окно 2.40×2.60, тюль Yildiz 102, плотные Blek 24, карниз 2.6, монтаж, доставка Рига"), DEFAULT_RULES, catalog).doc;
    sd.positions[0].blocks[1].lines.fabric.qty = 5.6;
    sd.positions[0].blocks[1].lines.fabric.qf = "2.4 × 2 + 0.8";
    const html = renderToStaticMarkup(<EstimateEditor initial={{ ...view, doc: sd }} rules={DEFAULT_RULES} catalog={catalog} canWrite canCost requisites="SIA X" />);
    expect(html).toContain("ƒ Показать формулы");
    expect(html).toContain("title=\"⌈2.4 × 2 + 0.18⌉₀.₁ = 5\"");
    expect(html).toMatch(/title="2\.4 × 15 = 36"/);
    expect((html.match(/data-fx="auto"/g) ?? []).length).toBeGreaterThanOrEqual(10);
    expect((html.match(/data-fx="hand"/g) ?? []).length).toBe(1);
    expect(html).toContain("title=\"2.4 × 2 + 0.8 = 5,6\"");
    expect(html).toMatch(/data-hand-formula=""/);
    // formulas under the cells only while the toggle is on
    expect(html).not.toContain("data-fx-line");
    const f = { text: "⌈2.4 × 2 + 0.18⌉₀.₁", hand: false, fx: { t: "⌈{W} × {k} + {a}⌉₀.₁", v: { W: 2.4, k: 2, a: 0.18 }, k: { a: "smart:allowance.light" } } };
    const on = renderToStaticMarkup(<FxContext.Provider value={{ show: true, canDefault: true, saveDefault: async () => true }}><NumCell label="x" value={5} f={f} onChange={() => {}} onFormula={() => {}} /></FxContext.Provider>);
    expect(on).toMatch(/data-fx-line=""[^>]*>⌈2\.4 × 2 \+ 0\.18⌉₀\.₁ = 5</);
    const money = renderToStaticMarkup(<FxContext.Provider value={{ show: true, canDefault: false, saveDefault: async () => true }}><NumCell label="m" money value={10680} f={{ text: "4.8 × 16 + 30", hand: true, fx: null }} onChange={() => {}} /></FxContext.Provider>);
    expect(money).toContain("4.8 × 16 + 30 = 106,80");
    const rows = catalog.map((c) => ({ ...c, active: true, origin: "seed", updatedAt: new Date().toISOString() }));
    const prices = renderToStaticMarkup(<PriceScreen initialItems={rows} initialRules={DEFAULT_RULES} canWrite canCost />);
    expect(prices).not.toContain("Формулы");
  });
});
