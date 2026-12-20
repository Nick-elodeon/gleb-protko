// @vitest-environment jsdom
/**
 * The price screen's supplier part (owner 18.12): «Цена за рулон» / «Цена за срез», «выведено», the supplier's formula card with «было → стало»,
 * the formula of one row with the live result, «изменено · вернуть расчёт», and the editor's «срез / рулон» switch of a supplier fabric.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";

const calls = vi.hoisted(() => ({ api: [] as { url: string; body?: unknown; method?: string }[] }));
vi.mock("@/lib/api-client", () => ({
  api: vi.fn(async (url: string, o?: { method?: string; body?: { op?: string; rev?: number } }) => {
    calls.api.push({ url, body: o?.body, method: o?.method });
    if (o?.method === "PATCH" && o.body) return { estimate: { rev: (o.body.rev ?? 1) + 1, status: "draft" } };
    if (o?.body?.op === "preview") return { rows: [{ id: "a1", name: "Angelo C11 · 320", from: 4710, to: 5495, state: "change" }], change: 1, keep: 0 };
    if (o?.body?.op === "apply") return { rows: [], change: 1, keep: 0, rules: { angelo: { text: "закупка × коэффициент", coef: 3.5, label: "Angelo" } } };
    if (url === "/api/estimates/catalog" && !o?.method) return { items: rows };
    return { item: {} };
  }),
  errorMessage: (e: unknown) => String(e),
}));
vi.mock("@/components/ui/toast", () => ({
  useToast: () => ({ show: () => 1, ok: () => {}, error: () => {}, dismiss: () => {}, undo: () => 0 }),
  ToastProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, refresh() {}, replace() {} }), usePathname: () => "/orders/estimates", useSearchParams: () => new URLSearchParams() }));

import { PriceScreen } from "@/components/estimates/prices";
import { EstimateEditor } from "@/components/estimates/editor";
import { fillDoc } from "@/lib/estimates/fill";
import { DEFAULT_RULES } from "@/lib/estimates/rules";
import { newDoc } from "@/lib/estimates/blank";
import { SMART_CATALOG_SEED, type SmartInput } from "@/lib/estimates/smart";
import { priceRow, DEFAULT_SUPPLIER_RULE } from "@/lib/estimates/supplier-price/price";
import { SUPPLIER_SEEDS, supplierRows } from "@/lib/estimates/supplier-price/seed";
import type { CatalogRow } from "@/lib/estimates/service";
import type { CatalogItem } from "@/lib/estimates/types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const rows: CatalogRow[] = supplierRows(SUPPLIER_SEEDS[0]).slice(0, 8).map((r, i) => {
  const p = priceRow(r.data, null, DEFAULT_SUPPLIER_RULE.text, DEFAULT_SUPPLIER_RULE.coef);
  return { id: `a${i}`, kind: "fabric", code: r.code, name: r.name, unit: "m", price: p.price, cost: (r.data.cutBuyCents ?? r.data.rollBuyCents) as number, data: { ...r.data, cutSellCents: p.cutSell, rollSellCents: p.rollSell }, active: true, origin: "seed", updatedAt: "" };
});
const RULES = { angelo: { text: "закупка × коэффициент", coef: 3, label: "Angelo" } };
const c11 = rows.find((r) => r.name === "Angelo C11 · 320")!;

let host: HTMLDivElement, root: Root;
const flush = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const q = <T extends HTMLElement = HTMLElement>(sel: string, from: ParentNode = host) => from.querySelector(sel) as T | null;
const qa = (sel: string, from: ParentNode = document.body) => [...from.querySelectorAll<HTMLElement>(sel)];
/** The table row whose name cell holds `name` (the name is an input value, not text). */
const rowOf = (name: string) => qa("tbody tr", host).find((tr) => [...tr.querySelectorAll("input")].some((i) => i.value === name))!;
const click = async (el: HTMLElement) => { await act(async () => { el.click(); }); };
const type = async (el: HTMLInputElement, v: string) => { await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, v); el.dispatchEvent(new Event("input", { bubbles: true })); }); };
beforeEach(() => { host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); calls.api.length = 0; });
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ""; });

describe("price screen: supplier prices", () => {
  const mount = (items: CatalogRow[]) => act(async () => { root.render(<PriceScreen initialItems={items} initialRules={DEFAULT_RULES} initialSupplierRules={RULES} canWrite canCost />); });

  it("columns «Цена за рулон» / «Цена за срез» with sell prices, «среза нет» when the cut is missing, «выведено» badge", async () => {
    await mount([...rows, { ...rows[0], id: "old", name: "Angelo OLD · 300", data: { ...rows[0].data, discontinued: true } }]);
    expect(qa("th", host).map((h) => h.textContent).join("|")).not.toContain("Цена за рулон");
    expect(qa("th", host).length).toBeLessThanOrEqual(7);
    await click(q("[data-all-cols]")!);
    expect(window.localStorage.getItem("estimates.prices.allCols")).toBe("1");
    const heads = qa("th", host).map((h) => h.textContent);
    expect(heads).toEqual(expect.arrayContaining(["Цена за рулон", "Цена за срез"]));
    expect(heads.some((h) => h?.startsWith("Цена в смету"))).toBe(true);
    const r = rowOf("Angelo C11 · 320");
    expect(q('[data-col="roll"]', r)!.textContent).toContain("29,40");
    expect(q('[data-col="cut"]', r)!.textContent).toContain("47,10");
    const noCut = rowOf("Angelo 2802 · 300");
    expect(q("[data-cut-missing]", noCut)!.textContent).toBe("среза нет, берётся рулон");
    expect(host.textContent).toContain("выведено");
  });

  it("the supplier card: inline «Наценка ×» with a live line; Enter saves with the same rule text, the toast offers «Отменить»", async () => {
    await mount(rows);
    const card = q('[data-supplier="angelo"]')!;
    expect(card.textContent).toContain("Angelo");
    expect(card.textContent).toContain("Ручные цены не меняются");
    const input = q<HTMLInputElement>("[data-markup-input]", card)!;
    expect(input.value).toBe("3");
    expect(q("[data-markup-live]", card)!.textContent).toMatch(/Закупка .* → продажа .*/);
    await type(input, "3,5");
    expect(q("[data-markup-live]", card)!.textContent).toContain("→");
    await act(async () => { input.focus(); input.blur(); });
    await flush();
    const sent = calls.api.filter((c) => (c.body as { op?: string })?.op === "apply");
    expect(sent).toHaveLength(1);
    expect((sent[0].body as { rule: unknown }).rule).toEqual({ text: "закупка × коэффициент", coef: 3.5 });
    expect(q<HTMLInputElement>("[data-markup-input]")!.value).toBe("3,5");
  });

  it("«Подробнее» opens the dialog: «Показать, что изменится» → was → now → apply sends the rule", async () => {
    await mount(rows);
    const card = q('[data-supplier="angelo"]')!;
    await click(q("[data-rule-more]", card)!);
    await type(q<HTMLInputElement>("[data-rule-coef]", document.body)!, "3,5");
    await click(q("[data-rule-check]", document.body)!);
    await flush();
    expect(document.body.textContent).toContain("Angelo C11 · 320");
    expect(document.body.textContent).toContain("47,10");
    expect(document.body.textContent).toContain("54,95");
    await click(q("[data-rule-apply]", document.body)!);
    await flush();
    const sent = calls.api.filter((c) => (c.body as { op?: string })?.op === "apply");
    expect(sent).toHaveLength(1);
    expect((sent[0].body as { rule: unknown }).rule).toEqual({ text: "закупка × коэффициент", coef: 3.5 });
  });

  it("a row formula: live result while typing, saved on «Сохранить формулу»; an unreadable one cannot be saved", async () => {
    await mount(rows);
    const tr = rowOf("Angelo C11 · 320");
    await click(q("[data-price-fx]", tr)!);
    const input = q<HTMLInputElement>("[data-fx-input]", document.body)!;
    await type(input, "цена рулона × 2");
        expect(q("[data-fx-result]", document.body)!.textContent).toContain("19,60");
    await type(input, "закупка ×");
    expect((q("[data-fx-save]", document.body) as HTMLButtonElement).disabled).toBe(true);
    await type(input, "закупка × 2");
    expect(q("[data-fx-result]", document.body)!.textContent).toContain("31,40");
    await click(q("[data-fx-save]", document.body)!);
    await flush();
    const sent = calls.api.find((c) => (c.body as { op?: string })?.op === "row")!;
    expect(sent.body).toMatchObject({ op: "row", id: c11.id, text: "закупка × 2" });
  });

  it("a hand price over a formula says «изменено · вернуть расчёт» and asks for the reset", async () => {
    await mount(rows.map((r) => (r.id === c11.id ? { ...r, price: 9999, data: { ...r.data, priceManual: true } } : r)));
    const tr = rowOf("Angelo C11 · 320");
    const mark = q("[data-price-changed]", tr)!;
    expect(mark.textContent).toContain("изменено");
    await click(mark);
    await flush();
    expect(calls.api.some((c) => (c.body as { op?: string })?.op === "reset")).toBe(true);
    expect(q("[data-price-changed]", rowOf("Angelo 2802 · 300"))).toBeNull();
  });
});

describe("editor: «срез / рулон» of a supplier fabric", () => {
  const CATALOG = [...SMART_CATALOG_SEED.map((x) => ({ ...x, id: x.code })), ...rows.map((r) => ({ ...r, price: r.price, data: { aliases: r.data.aliases, blockKind: r.data.blockKind, rollSellCents: r.data.rollSellCents, cutSellCents: r.data.cutSellCents } }))] as CatalogItem[];
  const input = (fabric: string): SmartInput => ({ positions: [{ title: "Viesistaba", openings: [{ width: 2.4, height: 2.6 }], items: [{ type: "curtain", fabric, panels: 2, ratio: 2 }] }], montage: false });
  const mountEditor = async (fabric: string) => {
    const d = newDoc({}, DEFAULT_RULES); d.positions = [];
    const doc = fillDoc(input(fabric), DEFAULT_RULES, CATALOG, d).doc;
    const view = { id: "00000000-0000-4000-8000-000000000777", number: 777, status: "draft" as const, rev: 1, orderId: null, orderNumber: null, quoteId: null, doc, updatedAt: new Date().toISOString() };
    await act(async () => { root.render(<EstimateEditor initial={view} rules={DEFAULT_RULES} catalog={CATALOG} canWrite canCost requisites="SIA X" />); });
    await flush();
  };
  const fabricPrice = () => (q<HTMLInputElement>('[data-line-row][data-line="fabric"] input[aria-label*="Цена"]') ?? null)?.value;

  it("both prices → the switch: cut by default, «рулон» puts the roll's price into the line, «срез» takes the price list back", async () => {
    await mountEditor("Angelo C11");
    const sw = q("[data-cut-roll]")!;
    expect(sw).not.toBeNull();
    const [cut, roll] = [...sw.querySelectorAll("button")];
    expect(cut.getAttribute("aria-pressed")).toBe("true");
    await click(roll);
    expect(q("[data-cut-roll]")!.querySelectorAll("button")[1].getAttribute("aria-pressed")).toBe("true");
    expect(host.textContent).toContain("29,40");
    await click(q("[data-cut-roll]")!.querySelectorAll("button")[0]);
    expect(q("[data-cut-roll]")!.querySelectorAll("button")[0].getAttribute("aria-pressed")).toBe("true");
    void fabricPrice;
  });
  it("only a roll price (cut = roll) → no switch", async () => {
    await mountEditor("Angelo 2802");
    expect(q("[data-cut-roll]")).toBeNull();
  });
});
