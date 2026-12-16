// @vitest-environment jsdom
/**
 * UX audit 16.12 in the editor:
 *  №4 — the kind / fabric changed in the table of a filled window recounts it on the server (the same call as a new size);
 *  №5 — hand edits the recount could not carry are said: «Ручные правки не перенесены: N…» with «Вернуть как было» (one undo step);
 *  №17 — the add-row menu under the products says where the row goes: «+ в карниз и монтаж ▾».
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";

const api = vi.hoisted(() => ({ calls: [] as { method?: string; body?: Record<string, unknown> }[], lost: 0 }));
vi.mock("@/lib/api-client", () => ({
  api: vi.fn(async (_url: string, o?: { method?: string; body?: Record<string, unknown> }) => {
    api.calls.push(o ?? {});
    const body = o?.body ?? {};
    if (o?.method === "PATCH") return { estimate: { rev: (body.rev as number) + 1, status: "draft" } };
    if (body.action === "suggest") {
      // the server's recount: the window as sent (kind changed), with how many hand edits did not carry
      const doc = (api.calls.filter((c) => c.method === "PATCH").at(-1)?.body?.doc ?? null) as EstimateDoc | null;
      return { estimate: { rev: (body.rev as number) + 1, doc }, assumptions: [], lost: api.lost };
    }
    return {};
  }),
  errorMessage: (e: unknown) => String(e),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, refresh() {}, replace() {} }), usePathname: () => "/orders/estimates", useSearchParams: () => new URLSearchParams() }));

import { EstimateEditor } from "@/components/estimates/editor";
import { ToastProvider } from "@/components/ui/toast";
import { fillDoc } from "@/lib/estimates/fill";
import { DEFAULT_RULES } from "@/lib/estimates/rules";
import { newDoc } from "@/lib/estimates/blank";
import { SMART_CATALOG_SEED, type SmartInput } from "@/lib/estimates/smart";
import type { CatalogItem, EstimateDoc } from "@/lib/estimates/types";
import seed from "@/lib/estimates/seed-catalog.json";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CATALOG = [...SMART_CATALOG_SEED.map((x) => ({ ...x, id: x.code })), ...(seed as { items: Omit<CatalogItem, "id">[] }).items.map((i) => ({ ...i, id: i.code }))] as CatalogItem[];
const INPUT: SmartInput = { positions: [{ title: "Zāle", openings: [{ width: 3, height: 2.6 }], items: [{ type: "curtain", fabric: "Serim", role: "tulle", ratio: 2 }, { type: "cornice", profile: "KS balts" }] }], montage: true };
const filled = (): EstimateDoc => { const d = newDoc({}, DEFAULT_RULES); d.positions = []; return fillDoc(INPUT, DEFAULT_RULES, CATALOG, d).doc; };

let host: HTMLDivElement, root: Root;
const wait = async (ms: number) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
const mount = async (doc: EstimateDoc) => {
  const view = { id: "00000000-0000-4000-8000-000000000777", number: 777, status: "draft" as const, rev: 1, orderId: null, orderNumber: null, quoteId: null, doc, updatedAt: new Date().toISOString() };
  await act(async () => { root.render(<ToastProvider><EstimateEditor initial={view} rules={DEFAULT_RULES} catalog={CATALOG} canWrite canCost requisites="SIA X" /></ToastProvider>); });
  await wait(0);
};
const kindSelect = () => host.querySelector<HTMLSelectElement>('select[aria-label="Вид полотна"]')!;
const pick = async (el: HTMLSelectElement, v: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(el, v);
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
};

beforeEach(() => { host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); api.calls.length = 0; api.lost = 0; });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

describe("№17: the add-row menu says where the row goes", () => {
  it("«+ в карниз и монтаж ▾», its hint names the section", async () => {
    await mount(filled());
    const btn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("в карниз и монтаж"));
    expect(btn).toBeTruthy();
    expect(btn!.textContent).toContain("+ в карниз и монтаж");
    expect(host.textContent).not.toMatch(/\+ строка/);
    expect(host.querySelector('[aria-label^="Строка в «Карниз и монтаж»"], [title^="Строка в «Карниз и монтаж»"]')).toBeTruthy();
  });
});

describe("№4 + №5: a kind changed in the table recounts the window; lost hand edits are said with «Вернуть как было»", () => {
  it("kind select → the server recount (resize call); nothing lost → no warning", async () => {
    await mount(filled());
    const sel = kindSelect();
    expect(sel.value).toBe("tulle");
    await pick(sel, "curtain");
    await wait(1600);
    const s = api.calls.find((c) => c.body?.action === "suggest");
    expect(s?.body).toMatchObject({ action: "suggest", resize: true });
    expect(host.ownerDocument.body.textContent).not.toContain("Ручные правки не перенесены");
  });

  it("a fabric typed over the suggested one (Serim → Peri Tull) recounts the window too", async () => {
    await mount(filled());
    const cell = host.querySelector<HTMLInputElement>('input[aria-label$="· Veids"]')!;
    expect(cell.value).toBe("Serim");
    await act(async () => { cell.focus(); });
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(cell, "Peri Tull");
      cell.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { cell.blur(); });
    await wait(1600);
    const patch = api.calls.filter((c) => c.method === "PATCH").at(-1)?.body?.doc as EstimateDoc;
    expect(patch.positions[0].blocks[0].lines.fabric.name).toBe("Peri Tull");
    expect(api.calls.find((c) => c.body?.action === "suggest")?.body).toMatchObject({ resize: true });
  });

  it("lost edits → the warning with the count; «Вернуть как было» undoes the change", async () => {
    api.lost = 2;
    await mount(filled());
    await pick(kindSelect(), "curtain");
    await wait(1600);
    expect(document.body.textContent).toContain("Ручные правки не перенесены: 2");
    const back = [...document.body.querySelectorAll("button")].find((b) => b.textContent === "Вернуть как было");
    expect(back).toBeTruthy();
    await act(async () => { back!.click(); });
    await wait(0);
    expect(kindSelect().value).toBe("tulle");
  });
});
