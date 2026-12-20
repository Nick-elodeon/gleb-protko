// @vitest-environment jsdom
/**
 * UX batch 16.12, item 10: the estimate on a phone (< 640 px). The layout is CSS (`max-sm:` classes), so these tests check that the
 * narrow-mode classes and attributes are there and that the wide layout keeps its own classes: the rail as a bottom row, the panels
 * as full-screen sheets, the tables as cards with column names, a compact bar «Итого · ▴ · PDF · Поделиться» with the rest behind ▴,
 * ✕ visible on touch, the number keyboard in number cells, the window's fields above the tables, the formula bar pinned.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";

vi.mock("@/lib/api-client", () => ({
  api: vi.fn(async (_url: string, o?: { method?: string; body?: { rev?: number } }) => (o?.method === "PATCH" && o.body ? { estimate: { rev: (o.body.rev ?? 1) + 1, status: "draft" } } : {})),
  errorMessage: (e: unknown) => String(e),
}));
vi.mock("@/components/ui/toast", () => ({
  useToast: () => ({ show: () => 1, ok: () => {}, error: () => {}, dismiss: () => {}, undo: () => 0 }),
  ToastProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, refresh() {}, replace() {} }), usePathname: () => "/orders/estimates", useSearchParams: () => new URLSearchParams() }));

import { EstimateEditor } from "@/components/estimates/editor";
import { fillDoc } from "@/lib/estimates/fill";
import { DEFAULT_RULES } from "@/lib/estimates/rules";
import { newDoc } from "@/lib/estimates/blank";
import { SMART_CATALOG_SEED, type SmartInput } from "@/lib/estimates/smart";
import type { CatalogItem, EstimateDoc } from "@/lib/estimates/types";
import seed from "@/lib/estimates/seed-catalog.json";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CATALOG = [...SMART_CATALOG_SEED.map((x) => ({ ...x, id: x.code })), ...(seed as { items: Omit<CatalogItem, "id">[] }).items.map((i) => ({ ...i, id: i.code }))] as CatalogItem[];
const INPUT: SmartInput = { positions: [{ title: "Viesistaba", openings: [{ width: 4.5, height: 2.7 }], items: [{ type: "curtain", fabric: "Peri Tull", role: "tulle", panels: 1, ratio: 2 }, { type: "curtain", fabric: "Blek 24", panels: 2, ratio: 2 }, { type: "cornice", profile: "KS balts", rows: 1 }] }], montage: true };
const filled = (): EstimateDoc => { const d = newDoc({}, DEFAULT_RULES); d.positions = []; return fillDoc(INPUT, DEFAULT_RULES, CATALOG, d).doc; };

let host: HTMLDivElement, root: Root;
const flush = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const q = <T extends HTMLElement = HTMLElement>(sel: string) => host.querySelector(sel) as T | null;
const qa = <T extends HTMLElement = HTMLElement>(sel: string) => [...host.querySelectorAll<T>(sel)];
const cls = (el: Element | null) => (el?.getAttribute("class") ?? "").split(/\s+/);
const click = async (el: HTMLElement) => { await act(async () => { el.click(); }); };
/** Hidden on a phone: the element or one of its parents has `max-sm:hidden`. */
const phoneHidden = (el: Element | null) => { for (let x = el; x && x !== host; x = x.parentElement) if (cls(x).includes("max-sm:hidden")) return true; return false; };
const mount = async (doc: EstimateDoc) => {
  const view = { id: "00000000-0000-4000-8000-000000000610", number: 610, status: "draft" as const, rev: 1, orderId: null, orderNumber: null, quoteId: null, doc, updatedAt: new Date().toISOString() };
  await act(async () => { root.render(<EstimateEditor initial={view} rules={DEFAULT_RULES} catalog={CATALOG} canWrite canCost requisites="SIA X" />); });
  await flush();
};

beforeEach(() => {
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

describe("10 · the estimate on a phone", () => {
  it("the right rail: a fixed column on a wide screen, a compact row over the bottom navigation on a phone; no right padding there", async () => {
    await mount(filled());
    const c = cls(q("[data-est-root]"));
    expect(c).toEqual(expect.arrayContaining(["pr-[76px]", "max-sm:pr-0"]));
    const nav = cls(q("[data-rail-nav]"));
    // wide: as before
    expect(nav).toEqual(expect.arrayContaining(["fixed", "right-3", "top-28", "flex-col"]));
    // phone: a row at the bottom, the full width
    expect(nav).toEqual(expect.arrayContaining(["max-sm:flex-row", "max-sm:inset-x-0", "max-sm:top-auto", "max-sm:h-14"]));
    expect(nav.some((x) => x.startsWith("max-sm:bottom-[calc(4rem"))).toBe(true);
    for (const id of ["assistant", "questions", "blinds", "margin"]) {
      const b = q(`[data-rail="${id}"]`);
      expect(b, id).not.toBeNull();
      expect(cls(b)).toEqual(expect.arrayContaining(["h-[52px]", "max-sm:h-8"]));
    }
    // the bar stands on the rail's row on a phone
    expect(cls(q("[data-bar]")).some((x) => x.startsWith("max-sm:bottom-[calc(7.5rem"))).toBe(true);
    expect(cls(q("[data-bar]"))).toEqual(expect.arrayContaining(["bottom-16", "lg:bottom-0"]));
  });

  it("a panel opens as a full-screen sheet on a phone, as the floating panel on a wide screen", async () => {
    await mount(filled());
    for (const id of ["questions", "margin", "assistant"]) {
      await click(q(`[data-rail="${id}"]`)!);
      const p = cls(q(`[data-panel="${id}"]`));
      expect(p, id).toEqual(expect.arrayContaining(["fixed", "right-[84px]", "top-20", "max-sm:inset-x-0", "max-sm:top-14", "max-sm:w-auto", "max-sm:max-h-none", "max-sm:rounded-none"]));
      expect(p.some((x) => x.startsWith("max-sm:bottom-[calc(4rem"))).toBe(true);
      await click(q(`[data-rail="${id}"]`)!);
      expect(q(`[data-panel="${id}"]`)).toBeNull();
    }
  });

  it("every row of a product table is a card on a phone: name and variant on top, the numbers with their column names; the table stays on a wide screen", async () => {
    await mount(filled());
    const tables = qa("section[id^='win-'] table");
    expect(tables.length).toBeGreaterThan(1);
    for (const tb of tables) {
      expect(cls(tb)).toEqual(expect.arrayContaining(["table-fixed", "max-sm:block"]));
      expect(cls(tb.querySelector("colgroup"))).toContain("max-sm:hidden");
      expect(cls(tb.querySelector("tbody"))).toContain("max-sm:block");
    }
    expect(cls(q("section[id^='win-'] thead"))).toContain("max-sm:hidden");
    const rows = qa("tr[data-line-row]");
    expect(rows.length).toBeGreaterThan(4);
    for (const tr of rows) {
      expect(cls(tr), tr.dataset.lineRow).toEqual(expect.arrayContaining(["max-sm:flex", "max-sm:flex-wrap"]));
      const [name, kind] = [...tr.children];
      expect(cls(name)).toContain("max-sm:w-[38%]");
      expect(cls(kind)).toContain("max-sm:w-[62%]");
      const labels = [...tr.querySelectorAll("td[data-label]")].map((td) => td.getAttribute("data-label"));
      expect(labels, tr.dataset.lineRow).toEqual(expect.arrayContaining(["Skaits", "Cena, €", "Kopā, €"]));
      for (const td of tr.querySelectorAll("td[data-label]")) expect(cls(td)).toContain("max-sm:before:content-[attr(data-label)]");
    }
  });

  it("✕ of a row is visible on a phone and on touch screens (hover-only on a wide screen with a mouse)", async () => {
    await mount(filled());
    const dels = qa("[data-del]");
    expect(dels.length).toBeGreaterThan(0);
    for (const d of dels) expect(cls(d)).toEqual(expect.arrayContaining(["opacity-0", "group-hover:opacity-100", "max-sm:opacity-100", "[@media(hover:none)]:opacity-100"]));
  });

  it("number cells open the number keyboard (inputMode decimal); text cells and the formula bar keep the full keyboard", async () => {
    await mount(filled());
    const nums = qa<HTMLInputElement>("tr[data-line-row] td[data-label] input");
    expect(nums.length).toBeGreaterThan(5);
    for (const i of nums) expect(i.getAttribute("inputmode"), i.getAttribute("aria-label") ?? "").toBe("decimal");
    for (const l of ["Ширина окна", "Высота"]) {
      const i = qa<HTMLInputElement>("section[id^='win-'] input").find((x) => (x.closest("label")?.textContent ?? "").startsWith(l));
      expect(i?.getAttribute("inputmode"), l).toBe("decimal");
    }
    const name = q<HTMLInputElement>('input[list="est-fabrics"]')!;
    expect(name.getAttribute("inputmode")).not.toBe("decimal");
    const bar = q("[data-fx-bar]")!;
    expect(cls(bar)).toEqual(expect.arrayContaining(["sticky", "top-14"]));
    const fxIn = q("[data-fx-bar-input]");
    if (fxIn) expect(fxIn.getAttribute("inputmode")).toBe("text");
  });

  it("the window's fields stand above the tables below 1024 px, beside them from 1024 px", async () => {
    await mount(filled());
    const sec = q("section[id^='win-']")!;
    expect(cls(sec)).toContain("lg:grid-cols-[220px_minmax(0,1fr)]");
    expect(cls(sec).some((x) => x.startsWith("md:grid-cols"))).toBe(false);
    const side = sec.children[0];
    expect(side.querySelector("[data-suggest]")).not.toBeNull();
    expect(cls(side)).toEqual(expect.arrayContaining(["border-b", "lg:border-b-0", "lg:border-r"]));
  });

  it("all the controls stay reachable on a phone: rate chips, −50 %, «Подобрать строки», add rows", async () => {
    await mount(filled());
    for (const sel of ["[data-rate-chips]", '[data-chip="half"]', "[data-suggest]", "[data-product-line]"]) {
      const el = q(sel);
      expect(el, sel).not.toBeNull();
      expect(phoneHidden(el), sel).toBe(false);
    }
  });

  it("the bar on a phone: «Итого · ▴ · PDF · Поделиться» in one row, the rest (PVN, Atlaide, Montāža, Piegāde, undo) behind ▴", async () => {
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { share: vi.fn(async () => {}), canShare: () => true }));
    await mount(filled());
    const bar = q("[data-bar]")!;
    const toggle = q("[data-bar-toggle]")!;
    expect(toggle).not.toBeNull();
    expect(cls(toggle)).toContain("sm:hidden");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(phoneHidden(q("[data-total]"))).toBe(false);
    expect(phoneHidden(q("[data-pdf]"))).toBe(false);
    expect(phoneHidden(q("[data-pdf-share]"))).toBe(false);
    expect(q("[data-pdf-share]")!.getAttribute("aria-label")).toBe("Поделиться");
    // a wide screen keeps «PDF для клиента · Язык: LV»; a phone says «PDF»
    expect(q("[data-pdf]")!.innerHTML).toMatch(/PDF для клиента <span[^>]*>Язык: LV<\/span>/);
    const rest = () => [...qa("[data-bar-rest]"), ...qa("[data-bar-edit]")];
    expect(rest().length).toBe(5);
    for (const el of rest()) expect(phoneHidden(el), el.dataset.barEdit ?? "rest").toBe(true);
    await click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(bar.hasAttribute("data-bar-details")).toBe(true);
    for (const el of rest()) {
      expect(phoneHidden(el), el.dataset.barEdit ?? "rest").toBe(false);
      expect(cls(el)).toContain("max-sm:order-1");
    }
    await click(toggle);
    for (const el of rest()) expect(phoneHidden(el)).toBe(true);
  });
});
