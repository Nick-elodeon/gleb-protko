/** «Расчёт смет»: the editor and the list render on the server with real data (sheet blocks in order, live totals, cost section only when allowed). */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }), usePathname: () => "/orders/estimates", useSearchParams: () => new URLSearchParams() }));

import { EstimateEditor } from "@/components/estimates/editor";
import { EstimatesList } from "@/components/estimates/list";
import { PriceScreen } from "@/components/estimates/prices";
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
    const order = ["Pasūtījuma parametri", "Detalizēti parametri", "Papildus pakalpojumi", "Montāžas maksa", "Piegāde uz adresi", "Piezīmes", "Priekšapmaksa", "Pašizmaksas aprēķins"].map((s) => html.indexOf(s));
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
    const sd = buildSmartDoc(roughParse("кухня, окно 2.40×2.60, тюль Yildiz 102, плотные Blek 24, карниз 2.6"), DEFAULT_RULES, catalog).doc;
    const html = renderToStaticMarkup(<EstimateEditor initial={{ ...view, doc: sd }} rules={DEFAULT_RULES} catalog={catalog} canWrite canCost requisites="SIA X" />);
    expect(html).toContain("Подобрать строки");
    expect(html).toContain("Взято по умолчанию");
    expect(html).toContain("Пара");
    expect(html).toMatch(/aria-label="Почему так: [^"]*0\.18/);
  });
  it("price screen renders the fabrics tab; purchase column only with the cost right", () => {
    const rows = catalog.map((c) => ({ ...c, active: true, origin: "seed", updatedAt: new Date().toISOString() }));
    const html = renderToStaticMarkup(<PriceScreen initialItems={rows} initialRules={DEFAULT_RULES} canWrite canCost />);
    expect(html).toContain("Peri Tull");
    expect(html).toContain("Закупка");
    expect(renderToStaticMarkup(<PriceScreen initialItems={rows} initialRules={DEFAULT_RULES} canWrite={false} canCost={false} />)).not.toContain("Закупка");
  });
});
