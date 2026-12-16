// @vitest-environment jsdom
/**
 * UX batch 16.12 (items 16, 18, 19, 20, 25): «Важно» / «Проверьте» with «Показать»; one place for the PDF language, the blinds price
 * dialog and the product kind; a small mark instead of the second row under a hand-edited cell; «Подобрать строки» and «Обновить цены»
 * visible, «Прайс изменился — обновить?»; the silent failures say what happened.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";

const calls = vi.hoisted(() => ({ api: [] as { url: string; body?: unknown; method?: string }[], toasts: [] as string[], refreshed: undefined as unknown, rules: undefined as unknown }));
vi.mock("@/lib/api-client", () => ({
  api: vi.fn(async (url: string, o?: { method?: string; body?: { doc?: unknown; rev?: number; action?: string; op?: string; name?: string } }) => {
    calls.api.push({ url, body: o?.body, method: o?.method });
    if (o?.method === "PATCH" && o.body) return { estimate: { rev: (o.body.rev ?? 1) + 1, status: "draft" } };
    if (o?.body?.action === "refresh_prices") return { estimate: { doc: calls.refreshed, rev: 9 }, rules: calls.rules, changed: 1 };
    if (o?.body?.op === "create") return { item: { id: "x1", kind: "fabric", code: "x1", name: o.body.name, unit: "m", price: null, cost: null, active: true, data: {} } };
    return {};
  }),
  errorMessage: (e: unknown) => String(e),
}));
vi.mock("@/components/ui/toast", () => ({
  useToast: () => ({ show: (x: { text: string }) => { calls.toasts.push(x.text); return 1; }, ok: (x: string) => { calls.toasts.push(x); }, error: () => {}, dismiss: () => {}, undo: () => 0 }),
  ToastProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, refresh() {}, replace() {} }), usePathname: () => "/orders/estimates", useSearchParams: () => new URLSearchParams() }));

import { EstimateEditor } from "@/components/estimates/editor";
import { EstimatesList } from "@/components/estimates/list";
import { PriceScreen } from "@/components/estimates/prices";
import { fillDoc } from "@/lib/estimates/fill";
import { calcEstimate } from "@/lib/estimates/calc";
import { DEFAULT_RULES } from "@/lib/estimates/rules";
import { newDoc } from "@/lib/estimates/blank";
import { warningRow, rowKey } from "@/lib/estimates/ui";
import { transportBlocked, syncSupplierTransports } from "@/lib/suppliers/transport";
import { SMART_CATALOG_SEED, type SmartInput } from "@/lib/estimates/smart";
import type { CatalogItem, EstimateDoc } from "@/lib/estimates/types";
import seed from "@/lib/estimates/seed-catalog.json";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Object.assign(calls, { refreshed: null as unknown, rules: DEFAULT_RULES });
const C = calls as typeof calls & { refreshed: EstimateDoc | null; rules: typeof DEFAULT_RULES };

const CATALOG = [...SMART_CATALOG_SEED.map((x) => ({ ...x, id: x.code })), ...(seed as { items: Omit<CatalogItem, "id">[] }).items.map((i) => ({ ...i, id: i.code }))] as CatalogItem[];
const INPUT: SmartInput = { positions: [{ title: "Viesistaba", openings: [{ width: 4.5, height: 2.7 }], items: [{ type: "curtain", fabric: "Peri Tull", panels: 1, ratio: 2 }] }], montage: false };
const filled = (): EstimateDoc => { const d = newDoc({}, DEFAULT_RULES); d.positions = []; return fillDoc(INPUT, DEFAULT_RULES, CATALOG, d).doc; };
/** The same estimate with a fabric the price list does not know: the line has no price (a «Важно» warning). */
const unpriced = (): EstimateDoc => { const d = filled(); const f = d.positions[0].blocks[0].lines.fabric; f.price = 0; f.snap = null; f.name = "Nezināms 77"; return d; };

let host: HTMLDivElement, root: Root;
const flush = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const q = <T extends HTMLElement = HTMLElement>(sel: string) => host.querySelector(sel) as T | null;
const qa = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)];
const click = async (el: HTMLElement) => { await act(async () => { el.click(); }); };
const type = async (el: HTMLInputElement, v: string) => { await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, v); el.dispatchEvent(new Event("input", { bubbles: true })); }); };
const focus = async (el: HTMLElement) => { await act(async () => { el.focus(); }); };
const blur = async (el: HTMLElement) => { await act(async () => { el.blur(); }); };
const mount = async (doc: EstimateDoc, extra: Partial<React.ComponentProps<typeof EstimateEditor>> = {}) => {
  const view = { id: "00000000-0000-4000-8000-000000000601", number: 601, status: "draft" as const, rev: 1, orderId: null, orderNumber: null, quoteId: null, doc, updatedAt: new Date().toISOString() };
  await act(async () => { root.render(<EstimateEditor initial={view} rules={DEFAULT_RULES} catalog={CATALOG} canWrite canCost requisites="SIA X" {...extra} />); });
  await flush();
};

beforeEach(() => {
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  calls.api.length = 0; calls.toasts.length = 0; C.refreshed = null;
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe("16 · «Важно» and «Проверьте», each with «Показать»", () => {
  it("warningRow points at the fabric line without a price, the montage, the window; delivery / no windows → the bar (null)", () => {
    const d = unpriced();
    const r = calcEstimate(d, DEFAULT_RULES, CATALOG);
    const w = r.warnings.find((x) => x.code === "no_price")!;
    expect(w).toBeTruthy();
    const p = d.positions[0];
    expect(warningRow(d, w)).toBe(rowKey.line(p, p.blocks[0], "fabric"));
    expect(warningRow(d, { code: "blinds_min", positionId: p.id })).toBe(rowKey.montage(p));
    expect(warningRow(d, { code: "no_size", positionId: p.id })).toBe(rowKey.window(p));
    expect(warningRow(d, { code: "delivery_manual" })).toBeNull();
  });

  it("the panel splits «Важно» (calculation warnings) from «Проверьте» (defaults), and «Показать» scrolls to the line", async () => {
    await mount(unpriced());
    await click(q('[data-rail="questions"]')!);
    const imp = q("[data-q-important]")!;
    expect(imp).not.toBeNull();
    expect(imp.textContent).toContain("Важно · 1");
    expect(imp.textContent).toContain("Нет цены — впишите цену");
    const show = imp.querySelector<HTMLButtonElement>("[data-warning] button")!;
    expect(show.textContent).toBe("Показать");
    expect(qa("[data-line-row]").length).toBeGreaterThan(0);
    const scroll = Element.prototype.scrollIntoView as ReturnType<typeof vi.fn>;
    scroll.mockClear();
    await click(show);
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(scroll).toHaveBeenCalled();
  });

  it("a clean estimate has no «Важно» block", async () => {
    await mount(filled());
    await click(q('[data-rail="questions"]')!);
    expect(q("[data-q-important]")).toBeNull();
  });
});

describe("18 · one place for each", () => {
  it("the PDF language is only on the PDF button (not in «Ещё поля»); choosing it there is stored in the estimate", async () => {
    await mount(filled());
    await click(qa("button").find((b) => b.getAttribute("aria-expanded") !== null && /Ещё поля|Меньше/.test(b.textContent ?? ""))!);
    expect(q('[role="radiogroup"]')).toBeNull();
    // the PDF menu: RU
    await click(q('[aria-label="Язык PDF"]')!);
    const ru = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((b) => /RU/.test(b.textContent ?? ""))!;
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    await act(async () => { ru.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 900)); });
    const patch = calls.api.filter((c) => c.method === "PATCH").at(-1);
    expect((patch?.body as { doc: EstimateDoc }).doc.language).toBe("ru");
    open.mockRestore();
  });

  it("the blinds price dialog: the rail button and «+ жалюзи» in the window — not a third way in «⋯»", async () => {
    await mount(filled());
    await click(qa("button").find((b) => b.getAttribute("aria-haspopup") === "menu" && !!b.closest("section[id^='win-']"))!);
    const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((b) => b.textContent ?? "");
    expect(items.length).toBeGreaterThan(2);
    expect(items.some((x) => /жалюзи/i.test(x) && /цен/i.test(x))).toBe(false);
    expect(items.some((x) => /Подобрать/.test(x))).toBe(false);
    expect(q('[data-rail="blinds"]')).not.toBeNull();
  });

  it("«Изделие» of the whole estimate is in «Ещё поля»; the window keeps its own", async () => {
    await mount(filled());
    expect(host.textContent).not.toContain("Izstrādājuma veids");
    await click(qa("button").find((b) => /Ещё поля/.test(b.textContent ?? ""))!);
    expect(host.textContent).toContain("Izstrādājuma veids");
    expect(qa("section[id^='win-'] label").some((l) => /Изделие/.test(l.textContent ?? ""))).toBe(true);
  });
});

describe("19 · a hand-edited cell: a mark in the cell, not a second row", () => {
  it("typing a price puts the mark, no «изменено · вернуть расчёт» row under the cell; the way back is in the formula bar", async () => {
    await mount(filled());
    const c = q<HTMLInputElement>('input[aria-label="Darbs · Cena"]')!;
    const before = c.value;
    await focus(c);
    await type(c, "9,99");
    await blur(c);
    expect(c.value).toBe("9,99");
    expect(before).not.toBe("9,99");
    const cell = c.closest("span.relative")!;
    expect(cell.querySelector("[data-hand-mark]")).not.toBeNull();
    expect(cell.querySelector("[data-reset]")).toBeNull();
    await focus(c);
    expect(q("[data-fx-bar-reset]")?.textContent).toContain("вернуть расчёт");
    await click(q("[data-fx-bar-reset]")!);
    expect(q<HTMLInputElement>('input[aria-label="Darbs · Cena"]')!.closest("span.relative")!.querySelector("[data-hand-mark]")).toBeNull();
  });
});

describe("20 · visible actions, «Прайс изменился»", () => {
  it("«Подобрать строки» is a button in the window and «Обновить цены из прайса» is in the head, not hidden", async () => {
    await mount(filled());
    expect(q("[data-suggest]")?.textContent).toBe("Подобрать строки");
    expect(q("[data-refresh-prices]")?.textContent).toContain("Обновить цены из прайса");
    await click(qa("button").find((b) => /Ещё поля/.test(b.textContent ?? ""))!);
    expect(qa("button").filter((b) => /Обновить цены из прайса/.test(b.textContent ?? "")).length).toBe(1);
  });

  it("the note «Прайс изменился — обновить?» only when the server says so; «Обновить цены» refreshes and the note goes", async () => {
    await mount(filled());
    expect(q("[data-price-note]")).toBeNull();
    act(() => root.unmount()); root = createRoot(host);
    const d = filled();
    C.refreshed = d;
    await mount(d, { pricesChanged: true });
    const note = q("[data-price-note]")!;
    expect(note.textContent).toContain("Прайс изменился");
    await click(qa("button").find((b) => b.textContent === "Обновить цены")!);
    expect(calls.api.some((c) => (c.body as { action?: string } | undefined)?.action === "refresh_prices")).toBe(true);
    expect(q("[data-price-note]")).toBeNull();
  });

  it("«Не сейчас» hides the note without calling the server", async () => {
    await mount(filled(), { pricesChanged: true });
    await click(qa("button").find((b) => b.textContent === "Не сейчас")!);
    expect(q("[data-price-note]")).toBeNull();
    expect(calls.api.some((c) => (c.body as { action?: string } | undefined)?.action === "refresh_prices")).toBe(false);
  });
});

describe("25 · silent failures say what happened", () => {
  it("a dropped non-image says so", async () => {
    await mount(filled());
    const zone = q("[data-est-root]")!;
    const ev = new Event("drop", { bubbles: true, cancelable: true });
    Object.assign(ev, { dataTransfer: { files: [new File(["x"], "a.pdf", { type: "application/pdf" })], types: ["Files"] } });
    await act(async () => { zone.dispatchEvent(ev); });
    expect(calls.toasts.some((x) => /не фото/.test(x))).toBe(true);
  });

  it("6 extras / 6 payments: the «+» is replaced by a line saying the limit", async () => {
    const d = filled();
    d.fees = Array.from({ length: 6 }, (_, i) => ({ name: `F${i}`, price: 100 }));
    d.payments = Array.from({ length: 6 }, () => ({ label: "x", date: "", amount: null }));
    await mount(d);
    expect(q('[data-limit="fees"]')?.textContent).toContain("Не больше 6 дополнительных услуг");
    expect(q('[data-limit="payments"]')?.textContent).toContain("Не больше 6 платежей");
  });

  it("supplier transport that cannot be added (6 fee lines) is reported, and not reported when it is added", () => {
    const mk = (n: number, blinds: number) => ({
      positions: [{ extras: Array.from({ length: blinds }, () => ({ supplier: { supplier: "anwis" } })) }],
      fees: Array.from({ length: n }, (_, i) => ({ name: `F${i}`, price: 1 })),
    });
    const before = mk(6, 0), after = mk(6, 1);
    syncSupplierTransports(before, after, { anwis: 1500 });
    expect(after.fees.length).toBe(6);
    expect(transportBlocked(before, after, { anwis: 1500 })).toBe(1);
    const b2 = mk(2, 0), a2 = mk(2, 1);
    syncSupplierTransports(b2, a2, { anwis: 1500 });
    expect(a2.fees.length).toBe(3);
    expect(transportBlocked(b2, a2, { anwis: 1500 })).toBe(0);
    expect(transportBlocked(before, after, { anwis: 0 })).toBe(0);
  });

  it("the list says when only the newest 200 are shown, and uses the same status colours as the header", async () => {
    const item = (i: number, status: "draft" | "sent") => ({ id: `id${i}`, number: i, status, clientName: `K${i}`, title: "t", totalCents: 100, updatedAt: new Date().toISOString(), source: "manual" });
    const many = Array.from({ length: 200 }, (_, i) => item(i + 1, i === 0 ? "sent" : "draft"));
    await act(async () => { root.render(<EstimatesList initial={many as never} canWrite={false} />); });
    expect(q("[data-list-limit]")?.textContent).toContain("200");
    expect(q('[data-tone="waiting"]')?.textContent).toContain("Отправлена");
    act(() => root.unmount()); root = createRoot(host);
    await act(async () => { root.render(<EstimatesList initial={many.slice(0, 5) as never} canWrite={false} />); });
    expect(q("[data-list-limit]")).toBeNull();
  });

  it("prices: «+ Добавить» asks the name first and creates nothing until it is given", async () => {
    await act(async () => { root.render(<PriceScreen initialItems={[]} initialRules={DEFAULT_RULES} canWrite canCost />); });
    await click(qa("button").find((b) => /\+ Добавить/.test(b.textContent ?? ""))!);
    expect(calls.api.some((c) => (c.body as { op?: string } | undefined)?.op === "create")).toBe(false);
    const form = q("[data-new-item]")!;
    const create = [...form.querySelectorAll("button")].find((b) => b.textContent === "Создать") as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    await type(form.querySelector("input")!, "Peri Tull 3");
    await act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await flush();
    const made = calls.api.find((c) => (c.body as { op?: string } | undefined)?.op === "create");
    expect((made?.body as { name: string }).name).toBe("Peri Tull 3");
    expect(q("[data-new-item]")).toBeNull();
  });
});
