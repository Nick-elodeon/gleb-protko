// @vitest-environment jsdom
/**
 * The formula bar of the estimate editor (owner 16.12, «как в Excel»): the selected cell's formula whole in a wide input pinned at the
 * top; Enter applies it through the cell's own commit (qty + `qf`, autosave), Esc cancels, a broken formula says why and saves nothing,
 * «вернуть расчёт» brings the system value back. Empty state: «Нажмите на число — здесь появится его формула».
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";

const saved = vi.hoisted(() => ({ bodies: [] as { doc: unknown; rev: number }[] }));
vi.mock("@/lib/api-client", () => ({
  api: vi.fn(async (_url: string, o?: { method?: string; body?: { doc: unknown; rev: number } }) => {
    if (o?.method === "PATCH" && o.body) { saved.bodies.push(o.body); return { estimate: { rev: o.body.rev + 1, status: "draft" } }; }
    return {};
  }),
  errorMessage: (e: unknown) => String(e),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, refresh() {}, replace() {} }), usePathname: () => "/orders/estimates", useSearchParams: () => new URLSearchParams() }));

import { EstimateEditor } from "@/components/estimates/editor";
import { fillDoc } from "@/lib/estimates/fill";
import { calcEstimate } from "@/lib/estimates/calc";
import { DEFAULT_RULES } from "@/lib/estimates/rules";
import { newDoc } from "@/lib/estimates/blank";
import { evalFormula, renderFx } from "@/lib/estimates/formula";
import { barFormulaText, handFormulaText, sysFormulaText } from "@/lib/estimates/formula-bar";
import { SMART_CATALOG_SEED, type SmartInput } from "@/lib/estimates/smart";
import type { CatalogItem, EstimateDoc } from "@/lib/estimates/types";
import seed from "@/lib/estimates/seed-catalog.json";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CATALOG = [...SMART_CATALOG_SEED.map((x) => ({ ...x, id: x.code })), ...(seed as { items: Omit<CatalogItem, "id">[] }).items.map((i) => ({ ...i, id: i.code }))] as CatalogItem[];
const INPUT: SmartInput = { positions: [{ title: "Viesistaba", openings: [{ width: 4.5, height: 2.7 }], items: [{ type: "curtain", fabric: "Peri Tull", panels: 1, ratio: 2 }] }], montage: false };
const filled = (): EstimateDoc => { const d = newDoc({}, DEFAULT_RULES); d.positions = []; return fillDoc(INPUT, DEFAULT_RULES, CATALOG, d).doc; };

let host: HTMLDivElement, root: Root;
const flush = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const q = <T extends HTMLElement = HTMLElement>(sel: string) => host.querySelector(sel) as T | null;
const bar = () => q<HTMLInputElement>("[data-fx-bar-input]")!;
const cell = (label: string) => q<HTMLInputElement>(`input[aria-label="${label}"]`)!;
/** Typing as a person does (React sees an input event). */
const type = async (el: HTMLInputElement, v: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const key = async (el: HTMLElement, k: string) => { await act(async () => { el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })); }); };
const focus = async (el: HTMLElement) => { await act(async () => { el.focus(); }); };
const mount = async (doc: EstimateDoc) => {
  const view = { id: "00000000-0000-4000-8000-000000000501", number: 501, status: "draft" as const, rev: 1, orderId: null, orderNumber: null, quoteId: null, doc, updatedAt: new Date().toISOString() };
  await act(async () => { root.render(<EstimateEditor initial={view} rules={DEFAULT_RULES} catalog={CATALOG} canWrite canCost requisites="SIA X" />); });
  await flush();
};
/** The document the autosave sent last (0.8 s after the change). */
const lastSaved = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 900)); }); return saved.bodies.at(-1)?.doc as EstimateDoc | undefined; };

beforeEach(() => { host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); saved.bodies.length = 0; });
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe("formula text in the bar", () => {
  it("the system formula with its numbers, comma decimals, rounding in words — and it reads back to the same value", () => {
    const fx = { t: "⌈({W} × {k} + {a})⌉₀.₁", v: { W: 4.5, k: 2, a: 0.26 } };
    const s = sysFormulaText(fx);
    expect(s).toBe("=округлить_вверх((4,5 × 2 + 0,26); 0,1)");
    expect(evalFormula(s)).toBe(evalFormula(renderFx(fx)));
    expect(sysFormulaText({ t: "({a} × {b} + {c} × {d}) × {e}", v: { a: 2.7, b: 4, c: 9.4, d: 7, e: 1.5 } })).toBe("=(2,7 × 4 + 9,4 × 7) × 1,5");
    expect(handFormulaText("высота*12+0.3")).toBe("=высота × 12 + 0,3");
    expect(barFormulaText(null, "9,3")).toBe("9,3");
  });
});

describe("the formula bar in the editor", () => {
  it("empty state, then selecting a cell shows its name, the whole formula and the result", async () => {
    await mount(filled());
    expect(q("[data-fx-bar]")).not.toBeNull();
    expect(q("[data-fx-bar-empty]")?.textContent).toContain("Нажмите на число — здесь появится его формула");
    await focus(cell("Darbs · Skaits"));
    expect(q("[data-fx-bar-name]")?.textContent).toBe("Logs 1 · Tills Peri Tull · Darbs · Skaits");
    const doc = filled();
    const f = calcEstimate(doc, DEFAULT_RULES, CATALOG).positions[0].blocks[0].lines.find((l) => l.key === "work")!.f;
    expect(f?.fx).toBeTruthy();
    expect(bar().value).toBe(sysFormulaText(f!.fx!));
    expect(q("[data-fx-bar-result]")?.textContent).toMatch(/^= \d/);
    // the explanation folds out, several lines
    const tg = q("[data-fx-bar-why-toggle]");
    if (tg) { await act(async () => { tg.click(); }); expect(q("[data-fx-bar-why]")?.textContent?.length).toBeGreaterThan(5); }
    // Tab to the next cell: the bar follows
    await focus(cell("Darbs · Cena"));
    expect(q("[data-fx-bar-name]")?.textContent).toBe("Logs 1 · Tills Peri Tull · Darbs · Cena");
    // owner 17.12: a click on an empty place hides the formula, the hint comes back
    await act(async () => { document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
    expect(q("[data-fx-bar-name]")).toBeNull();
    expect(q("[data-fx-bar-empty]")?.textContent).toContain("Нажмите на число");
    // a click into the bar itself keeps the cell (in the browser the empty click blurs the cell; here blur it by hand)
    cell("Darbs · Cena").blur();
    await focus(cell("Darbs · Cena"));
    await act(async () => { q("[data-fx-bar]")!.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
    expect(q("[data-fx-bar-name]")?.textContent).toBe("Logs 1 · Tills Peri Tull · Darbs · Cena");
  });

  it("typing a formula previews it live (bar and cell); Enter updates the qty and stores qf; «вернуть расчёт» restores the system value", async () => {
    const doc0 = filled();
    const sys = doc0.positions[0].blocks[0].lines.work.qty ?? calcEstimate(doc0, DEFAULT_RULES, CATALOG).positions[0].blocks[0].lines.find((l) => l.key === "work")!.qty;
    await mount(doc0);
    const c = cell("Darbs · Skaits");
    await focus(c);
    await focus(bar()); // clicking the bar keeps the selected cell
    expect(q("[data-fx-bar-name]")?.textContent).toContain("Darbs · Skaits");
    await type(bar(), "=(2,7*4+9,4*7)*1,5");
    expect(q("[data-fx-bar-result]")?.textContent).toBe("= 114,90 м строчки");
    expect(c.hasAttribute("data-preview")).toBe(true);
    expect(c.value).toBe("114,90");
    await key(bar(), "Enter");
    expect(c.value).toBe("114,90");
    expect(c.getAttribute("data-hand-formula")).toBe("");
    const d = await lastSaved();
    const work = d!.positions[0].blocks[0].lines.work;
    expect(work.qty).toBeCloseTo(114.9, 6);
    expect(work.qf).toBe("(2.7 × 4 + 9.4 × 7) × 1.5");
    // the bar now shows the hand formula and offers «вернуть расчёт»
    expect(bar().value).toBe("=(2,7 × 4 + 9,4 × 7) × 1,5");
    const reset = q("[data-fx-bar-reset]")!;
    expect(reset).not.toBeNull();
    await act(async () => { reset.click(); });
    const d2 = await lastSaved();
    expect(d2!.positions[0].blocks[0].lines.work.qf ?? null).toBeNull();
    expect(d2!.positions[0].blocks[0].lines.work.qty ?? sys).toBeCloseTo(sys as number, 6);
    expect(q("[data-fx-bar-reset]")).toBeNull();
  });

  it("Esc cancels: the bar and the cell go back, nothing saved", async () => {
    await mount(filled());
    const c = cell("Darbs · Skaits");
    await focus(c);
    const before = bar().value, cellBefore = c.value;
    await focus(bar());
    await type(bar(), "=1+1");
    expect(c.value).toBe("2,00");
    await key(bar(), "Escape");
    expect(bar().value).toBe(before);
    expect(c.value).toBe(cellBefore);
    expect(c.hasAttribute("data-preview")).toBe(false);
    expect(await lastSaved()).toBeUndefined();
  });

  it("a broken formula says why in plain words and saves nothing; plain numbers and dot decimals work too", async () => {
    await mount(filled());
    const c = cell("Darbs · Skaits");
    await focus(c);
    await type(bar(), "=высотта*2");
    expect(q("[data-fx-bar-error]")?.textContent).toContain("высота");
    await key(bar(), "Enter");
    expect(q("[data-fx-bar-error]")).not.toBeNull();
    expect(c.getAttribute("data-hand-formula")).toBeNull();
    expect(await lastSaved()).toBeUndefined();
    await type(bar(), "=(2+");
    expect(q("[data-fx-bar-error]")?.textContent?.length).toBeGreaterThan(3);
    // a plain number: the line takes it, no formula
    await type(bar(), "12.5");
    await key(bar(), "Enter");
    const d = await lastSaved();
    expect(d!.positions[0].blocks[0].lines.work.qty).toBe(12.5);
    expect(d!.positions[0].blocks[0].lines.work.qf ?? null).toBeNull();
  });

  it("a price cell: a formula in the bar gives the price (euros → cents)", async () => {
    await mount(filled());
    const c = cell("Darbs · Cena");
    await focus(c);
    await type(bar(), "=4*2,5");
    expect(q("[data-fx-bar-result]")?.textContent).toBe("= 10,00 €");
    await key(bar(), "Enter");
    const d = await lastSaved();
    expect(d!.positions[0].blocks[0].lines.work.price).toBe(1000);
  });
});
