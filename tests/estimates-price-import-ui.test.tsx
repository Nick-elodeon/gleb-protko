// @vitest-environment jsdom
/**
 * «Загрузить прайс (PDF / фото)» on the price screen: one button next to «+ Добавить» (not for a reader), a file → the window
 * «Проверьте перед добавлением» (nothing added yet), new lines ticked, a changed price of an existing row only with its own tick,
 * «Добавить N строк» sends only what is ticked, «Отменить» sends the stamps back.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";

const calls = vi.hoisted(() => ({ list: [] as { url: string; method?: string; body?: unknown }[] }));
const READ = {
  rows: [
    { key: "0:a", kind: "fabric", name: "Yildiz Ui 1", aliases: ["YU 1"], blockKind: "tulle", unit: null, price: 13, priceType: "sell", rollWidth: 2.8, rollHeight: null, section: null, variant: null, file: "p.pdf", warn: null },
    { key: "1:b", kind: "fabric", name: "Existing Ui", aliases: [], blockKind: null, unit: null, price: 15, priceType: "sell", rollWidth: null, rollHeight: null, section: null, variant: null, file: "p.pdf", warn: null },
  ],
  files: [{ name: "p.pdf", ok: true, rows: 2, error: null }], priceType: "sell", truncated: false, notes: [], canCost: false,
};
const row = (o: Record<string, unknown>) => ({ id: "i1", kind: "fabric", code: "fabric:x", name: "x", unit: "m", price: 1000, cost: null, data: {}, active: true, origin: "manual", updatedAt: "2026-12-18T10:00:00.000Z", ...o });
vi.mock("@/lib/api-client", () => ({
  api: vi.fn(async (url: string, o?: { method?: string; body?: unknown }) => {
    calls.list.push({ url, method: o?.method, body: o?.body });
    if (url === "/api/estimates/catalog/import" && o?.method === "POST") return READ;
    const b = o?.body as { op?: string } | undefined;
    if (b?.op === "apply") return { created: [{ id: "n1", stamp: "s1" }], updated: [], skipped: [], items: [row({ id: "i1", name: "Existing Ui", price: 1000 }), row({ id: "n1", name: "Yildiz Ui 1", price: 1300 })] };
    if (b?.op === "undo") return { removed: 1, restored: 0, kept: 0, items: [row({ id: "i1", name: "Existing Ui", price: 1000 })] };
    return {};
  }),
  errorMessage: (e: unknown) => String(e),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, refresh() {}, replace() {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));

import { PriceScreen } from "@/components/estimates/prices";
import { DEFAULT_RULES } from "@/lib/estimates/rules";
import type { CatalogRow } from "@/lib/estimates/service";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement; let root: Root;
const flush = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
beforeEach(() => { host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); calls.list.length = 0; });
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ""; });
const rows = [row({ id: "i1", name: "Existing Ui", price: 1000 })] as CatalogRow[];
const mount = async (canWrite = true) => { await act(async () => { root.render(<PriceScreen initialItems={rows} initialRules={DEFAULT_RULES} canWrite={canWrite} canCost={false} />); }); await flush(); };
const pick = async () => {
  const input = document.querySelector<HTMLInputElement>("[data-price-input]")!;
  const file = new File([new Uint8Array([37, 80, 68, 70])], "p.pdf", { type: "application/pdf" });
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await flush();
};
const btn = (re: RegExp) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => re.test(b.textContent ?? ""))!;

describe("price import on the price screen", () => {
  it("a reader of the price (no write right) has no upload button", async () => {
    await mount(false);
    expect(document.querySelector("[data-price-import]")).toBeNull();
  });

  it("file → review: new line ticked, existing row's price change off; «Добавить» sends only the ticked", async () => {
    await mount();
    expect(btn(/Загрузить прайс \(PDF \/ фото\)/)).toBeTruthy();
    await pick();
    expect(document.body.textContent).toContain("Проверьте перед добавлением");
    expect(calls.list.filter((c) => c.url.includes("/import")).map((c) => c.method)).toEqual(["POST"]);
    const rowsEl = [...document.querySelectorAll<HTMLElement>("[data-import-row]")];
    expect(rowsEl.map((r) => r.dataset.importRow)).toEqual(["new", "exists"]);
    const boxes = [...document.querySelectorAll<HTMLInputElement>("[data-import-row] input[type=checkbox]")];
    expect(boxes.map((b) => b.checked)).toEqual([true, false]);
    expect(document.body.textContent).toContain("10,00");
    expect(btn(/Добавить 1 строк/)).toBeTruthy();
    await act(async () => { btn(/Добавить 1 строк/).click(); });
    await flush();
    const apply = calls.list.find((c) => (c.body as { op?: string } | undefined)?.op === "apply")!;
    expect(apply.method).toBe("PUT");
    expect((apply.body as { rows: Record<string, unknown>[] }).rows).toEqual([expect.objectContaining({ action: "create", name: "Yildiz Ui 1", price: 1300, cost: null, aliases: ["YU 1"], blockKind: "tulle", rollWidth: 2.8 })]);
    expect(document.body.textContent).toContain("Добавлено строк: 1");
    // «Отменить» sends the stamps of this add
    await act(async () => { btn(/^Отменить$/).click(); });
    await flush();
    expect(calls.list.at(-1)!.body).toEqual({ op: "undo", created: [{ id: "n1", stamp: "s1" }], updated: [] });
    expect(document.body.textContent).toContain("Возвращено как было");
  });

  it("ticking the price change of the existing row adds an update to the same «Добавить»", async () => {
    await mount();
    await pick();
    const upd = document.querySelector<HTMLInputElement>("[data-import-row=exists] input[type=checkbox]")!;
    await act(async () => { upd.click(); });
    expect(btn(/Добавить 2 строк/)).toBeTruthy();
    await act(async () => { btn(/Добавить 2 строк/).click(); });
    await flush();
    const apply = calls.list.find((c) => (c.body as { op?: string } | undefined)?.op === "apply")!;
    expect((apply.body as { rows: unknown[] }).rows).toEqual([expect.objectContaining({ action: "create" }), { action: "update", id: "i1", price: 1500 }]);
  });
});
