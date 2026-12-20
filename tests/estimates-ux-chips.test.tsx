// @vitest-environment jsdom
/**
 * UX batch 16.12, items 11–15: «Сохранить в прайс» at a hand-typed fabric price; the work rate chips «3,00 · 3,50 · 4,00» (never picked by
 * themselves); «−50 %» on tulle and the group discount in the price list; «рисунок +0,50» at the fabric and «С рисунком» in the price
 * list; «Кронштейны отдельной строкой: да / нет» in «Правила» (default no).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";

const calls = vi.hoisted(() => ({ list: [] as { url: string; method?: string; body?: Record<string, unknown> }[] }));
vi.mock("@/lib/api-client", () => ({
  api: vi.fn(async (url: string, o?: { method?: string; body?: Record<string, unknown> & { doc?: unknown; rev?: number } }) => {
    calls.list.push({ url, method: o?.method, body: o?.body });
    if (o?.method === "PATCH" && o.body) return { estimate: { rev: (o.body.rev ?? 1) + 1, status: "draft" } };
    if (url === "/api/estimates/catalog" && o?.body?.op === "create") return { item: { id: "new-1", kind: "fabric", code: "fabric:manual:x", name: o.body.name, unit: "m", price: o.body.price, cost: null, data: o.body.data ?? {}, active: true, origin: "manual", updatedAt: "" } };
    if (url === "/api/estimates/catalog" && o?.body?.op === "update") return { item: { id: o.body.id, kind: "fabric", code: String(o.body.id), name: String(o.body.id), unit: "m", price: 1000, cost: null, data: o.body.data ?? {}, active: true, origin: "manual", updatedAt: "" } };
    if (url === "/api/estimates/formulas" && o?.body?.op === "brackets") return { bracketsLine: o.body.on };
    return {};
  }),
  errorMessage: (e: unknown) => String(e),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, refresh() {}, replace() {} }), usePathname: () => "/orders/estimates", useSearchParams: () => new URLSearchParams() }));

import { EstimateEditor } from "@/components/estimates/editor";
import { PriceScreen } from "@/components/estimates/prices";
import { RulesScreen } from "@/components/estimates/rules";
import { applyChoice, fillDoc, smartPositionOf } from "@/lib/estimates/fill";
import { DEFAULT_RULES } from "@/lib/estimates/rules";
import { newBlock, newDoc, newExtra, newPosition } from "@/lib/estimates/blank";
import { SMART_CATALOG_SEED, suggestLines, type SmartInput } from "@/lib/estimates/smart";
import { DEFAULT_SMART_RULES } from "@/lib/estimates/smart/rules";
import { patternOf, priceToSave } from "@/lib/estimates/ux-chips";
import type { CatalogItem, EstimateDoc } from "@/lib/estimates/types";
import type { CatalogRow } from "@/lib/estimates/service";
import seed from "@/lib/estimates/seed-catalog.json";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CATALOG = [...SMART_CATALOG_SEED.map((x) => ({ ...x, id: x.code })), ...(seed as { items: Omit<CatalogItem, "id">[] }).items.map((i) => ({ ...i, id: i.code }))] as CatalogItem[];
const ON = { ...DEFAULT_RULES, smart: { ...DEFAULT_SMART_RULES, bracketsLine: true } };
const fill = (input: SmartInput, catalog = CATALOG): EstimateDoc => { const d = newDoc({}, DEFAULT_RULES); d.positions = []; return fillDoc(input, DEFAULT_RULES, catalog, d).doc; };
const CURTAINS: SmartInput = { montage: false, positions: [{ title: "Viesistaba", openings: [{ width: 3, height: 2.6 }], items: [{ type: "curtain", fabric: "Peri Tull", role: "tulle", panels: 1, ratio: 2 }, { type: "curtain", fabric: "Blek 24", panels: 2, ratio: 2 }] }] };

let host: HTMLDivElement, root: Root;
const flush = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const q = <T extends HTMLElement = HTMLElement>(sel: string) => host.querySelector(sel) as T | null;
const all = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)];
const click = async (el: HTMLElement) => { await act(async () => { el.click(); }); await flush(); };
const mountEditor = async (doc: EstimateDoc, catalog = CATALOG) => {
  const view = { id: "00000000-0000-4000-8000-000000000601", number: 601, status: "draft" as const, rev: 1, orderId: null, orderNumber: null, quoteId: null, doc, updatedAt: new Date().toISOString() };
  await act(async () => { root.render(<EstimateEditor initial={view} rules={DEFAULT_RULES} catalog={catalog} canWrite canCost requisites="SIA X" />); });
  await flush();
};
const lastSaved = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 900)); }); return calls.list.filter((c) => c.method === "PATCH").at(-1)?.body?.doc as EstimateDoc | undefined; };

beforeEach(() => { host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); calls.list.length = 0; vi.spyOn(window, "confirm").mockReturnValue(true); });
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); });

// ------------------------------------------------------------------------------------------------ 15. brackets
describe("15. «Кронштейны отдельной строкой» (default no)", () => {
  const input: SmartInput = { positions: [{ openings: [{ width: 3.78, height: 2.6 }], items: [{ type: "curtain", fabric: "Blek 24" }, { type: "cornice", profile: "KS balts", rows: 1 }] }] };
  it("default: a KS cornice brings no «Kronšteini» row and no question about them; the rail and montage stay", () => {
    const r = suggestLines(input, CATALOG, DEFAULT_RULES);
    expect(r.positions[0].lines.map((l) => l.kind)).not.toContain("bracket");
    expect(r.positions[0].lines.map((l) => l.kind)).toContain("rail");
    expect(r.assumptions.map((a) => a.key)).not.toContain("brackets");
  });
  it("«да»: the row and its question come back", () => {
    const r = suggestLines(input, CATALOG, ON);
    expect(r.positions[0].lines.find((l) => l.kind === "bracket")?.veids).toBe("10cm, balts");
    expect(r.assumptions.map((a) => a.key)).toContain("brackets");
  });
  it("brackets named in the input always stay, whatever the setting", () => {
    const said: SmartInput = structuredClone(input);
    said.positions[0].items[1] = { type: "cornice", profile: "KS balts", rows: 1, brackets: { qty: 6 } };
    expect(suggestLines(said, CATALOG, DEFAULT_RULES).positions[0].lines.find((l) => l.kind === "bracket")?.qty).toBe(6);
  });
  it("a «Kronšteini» row typed in a hand window survives «Подобрать строки»", () => {
    const p = newPosition({ width: 2, height: 2.5, extras: [newExtra({ name: "Sliede", variant: "KS balts", qty: 2, unit: "m", price: 2000, rail: true }), newExtra({ name: "Kronšteini", qty: 4, price: 220 })] });
    const cornice = smartPositionOf(p).items.find((i) => i.type === "cornice");
    expect(cornice).toMatchObject({ brackets: {} });
    const p2 = newPosition({ width: 2, height: 2.5, extras: [newExtra({ name: "Sliede", qty: 2, unit: "m", price: 2000, rail: true })] });
    expect(smartPositionOf(p2).items.find((i) => i.type === "cornice")).not.toHaveProperty("brackets");
  });
  it("«Правила»: Да / Нет saves the setting for new estimates", async () => {
    await act(async () => { root.render(<RulesScreen initialSlots={[]} initialRequests={[]} golden={[]} canEdit />); });
    expect(q("[data-brackets-setting]")?.getAttribute("data-brackets-setting")).toBe("off");
    expect(q("[data-brackets-setting]")?.textContent).toContain("Кронштейны отдельной строкой");
    const yes = all("[data-brackets-setting] button").find((b) => b.textContent === "Да")!;
    await click(yes);
    expect(calls.list.at(-1)).toMatchObject({ url: "/api/estimates/formulas", body: { op: "brackets", on: true } });
    expect(q("[data-brackets-setting]")?.getAttribute("data-brackets-setting")).toBe("on");
  });
});

// ------------------------------------------------------------------------------------------------ 14. pattern
describe("14. «рисунок +0,50»", () => {
  const plain: SmartInput = { positions: [{ openings: [{ width: 2.4, height: 2.6 }], items: [{ type: "curtain", fabric: "Blek 24", panels: 2, ratio: 2 }] }] };
  const fabricQty = (input: SmartInput, catalog = CATALOG) => suggestLines(input, catalog, DEFAULT_RULES).positions[0].lines.find((l) => l.kind === "fabric")!.qty;
  it("the price list's «С рисунком» adds the repeat; unticked wins over the IKS 968A family; said on the item wins over both", () => {
    const base = fabricQty(plain);
    const marked = CATALOG.map((c) => (c.kind === "fabric" && c.name === "Blek 24" ? { ...c, data: { ...c.data, patterned: true } } : c));
    expect(fabricQty(plain, marked)).toBeCloseTo(base + 0.5, 6);
    const iks: SmartInput = { positions: [{ openings: [{ width: 2.4, height: 2.6 }], items: [{ type: "curtain", fabric: "IKS 968A", panels: 2, ratio: 2, price: 3000 }] }] };
    const iksQty = fabricQty(iks);
    const iksPlain = [...CATALOG, { id: "iks", kind: "fabric", code: "iks", name: "IKS 968A", unit: "m", price: 3000, cost: null, data: { patterned: false } } as CatalogItem];
    expect(fabricQty(iks, iksPlain)).toBeCloseTo(iksQty - 0.5, 6);
    const said = structuredClone(plain); (said.positions[0].items[0] as { patterned?: boolean }).patterned = false;
    expect(fabricQty(said, marked)).toBeCloseTo(base, 6);
  });
  it("the chip choice sets the item; patternOf reads it (and what the fill did)", () => {
    const pos = plain.positions[0];
    expect((applyChoice(pos, { key: "patterned", item: 0 }, "1").items[0] as { patterned?: boolean }).patterned).toBe(true);
    expect((applyChoice(pos, { key: "patterned", item: 0 }, "0").items[0] as { patterned?: boolean }).patterned).toBe(false);
    const d = fill({ positions: [{ openings: [{ width: 2.4, height: 2.6 }], items: [{ type: "curtain", fabric: "IKS 968A", panels: 2, price: 3000 }] }] });
    expect(patternOf(d.positions[0], 0)).toBe(true);
    expect(patternOf(fill(plain).positions[0], 0)).toBe(false);
    expect(patternOf(newPosition({ blocks: [newBlock("curtain")] }), 0)).toBeNull();
  });
  it("in the editor: the chip at the fabric asks the fill again with «patterned»", async () => {
    await mountEditor(fill(CURTAINS));
    const chips = all('[data-chip="pattern"]');
    expect(chips).toHaveLength(2);
    expect(chips[1].textContent).toBe("рисунок +0,50");
    expect(chips[1].getAttribute("aria-pressed")).toBe("false");
    await click(chips[1]);
    const post = calls.list.find((c) => c.body && (c.body as { action?: string }).action === "suggest");
    expect(post?.body).toMatchObject({ action: "suggest", choice: { key: "patterned", item: 1, value: "1" } });
  });
  it("in the price list: «С рисунком» saves on the fabric row; IKS 968A shows its family's mark", async () => {
    const rows: CatalogRow[] = [
      { id: "11111111-1111-4111-8111-111111111111", kind: "fabric", code: "a", name: "Blek 24", unit: "m", price: 2000, cost: null, data: {}, active: true, origin: "seed", updatedAt: "" },
      { id: "22222222-2222-4222-8222-222222222222", kind: "fabric", code: "b", name: "IKS 968A", unit: "m", price: 3000, cost: null, data: {}, active: true, origin: "seed", updatedAt: "" },
    ];
    await act(async () => { root.render(<PriceScreen initialItems={rows} initialRules={DEFAULT_RULES} canWrite canCost />); });
    const box = (n: string) => q<HTMLInputElement>(`input[aria-label="С рисунком: ${n}"]`)!;
    expect(box("Blek 24").checked).toBe(false);
    expect(box("IKS 968A").checked).toBe(true);
    await click(box("Blek 24"));
    expect(calls.list.at(-1)).toMatchObject({ url: "/api/estimates/catalog", body: { op: "update", id: rows[0].id, data: { patterned: true } } });
  });
});

// ------------------------------------------------------------------------------------------------ 13. tulle −50 %
describe("13. «−50 %» on tulle", () => {
  it("the chip is on tulle only; it sets the fabric line's discount and takes it off again", async () => {
    const d = fill(CURTAINS);
    d.positions[0].blocks[0].lines.fabric.discount = 0; // whatever the price list says: start without
    await mountEditor(d);
    const chips = all('[data-chip="half"]');
    expect(chips).toHaveLength(1);
    expect(chips[0].getAttribute("aria-pressed")).toBe("false");
    await click(chips[0]);
    expect((await lastSaved())!.positions[0].blocks[0].lines.fabric.discount).toBe(50);
    expect(q('[data-chip="half"]')!.getAttribute("aria-pressed")).toBe("true");
    // the discount column shows itself
    expect(q('input[aria-label="Audums · Atlaide"]')).not.toBeNull();
    await click(q('[data-chip="half"]')!);
    expect((await lastSaved())!.positions[0].blocks[0].lines.fabric.discount).toBe(0);
  });
  it("price list: −50 % to every fabric the search found (a group), with a confirmation", async () => {
    const rows: CatalogRow[] = ["Peri Tull 1", "Peri Tull 2", "Blek 24"].map((name, i) => ({ id: `0000000${i}-0000-4000-8000-000000000000`, kind: "fabric", code: name, name, unit: "m", price: 1000, cost: null, data: {}, active: true, origin: "seed", updatedAt: "" }));
    await act(async () => { root.render(<PriceScreen initialItems={rows} initialRules={DEFAULT_RULES} canWrite canCost />); });
    expect(q("[data-group-discount]")).toBeNull();
    const search = q<HTMLInputElement>('input[type="search"]')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "peri"); search.dispatchEvent(new Event("input", { bubbles: true })); });
    const btn = all("[data-group-discount] button")[0];
    expect(btn.textContent).toBe("−50 % всем найденным (2)");
    await click(btn);
    expect(calls.list.filter((c) => c.body?.op === "update")).toHaveLength(0); // nothing until the dialog is confirmed
    await click(document.querySelector<HTMLElement>('[data-testid="confirm-ok"]')!);
    const ups = calls.list.filter((c) => c.body?.op === "update");
    expect(ups.map((c) => c.body!.id).sort()).toEqual([rows[0].id, rows[1].id]);
    expect(ups.every((c) => (c.body!.data as { discount: number }).discount === 50)).toBe(true);
  });
});

// ------------------------------------------------------------------------------------------------ 12. work rate chips
describe("12. work rate chips «3,00 · 3,50 · 4,00»", () => {
  it("only on the curtain's work line; nothing picked by itself; one click puts 4,00 into the price", async () => {
    const d = fill(CURTAINS);
    const before = d.positions[0].blocks[1].lines.work.price;
    await mountEditor(d);
    const groups = all("[data-rate-chips]");
    expect(groups).toHaveLength(1); // tulle has none
    expect(groups[0].textContent).toBe("3,003,504,00");
    const four = [...groups[0].querySelectorAll("button")].find((b) => b.textContent === "4,00")!;
    await click(four);
    const saved = await lastSaved();
    expect(saved!.positions[0].blocks[1].lines.work.price).toBe(400);
    expect(before).not.toBe(400);
    expect(four.getAttribute("aria-pressed")).toBe("true");
    // the default rate was not changed by itself: a fresh fill still uses the price list's rate
    expect(fill(CURTAINS).positions[0].blocks[1].lines.work.price).toBe(before);
  });
});

// ------------------------------------------------------------------------------------------------ 11. «Сохранить в прайс»
describe("11. «Сохранить в прайс» next to a hand-typed fabric price", () => {
  it("offered only for a fabric the price list has no price for, once a price is typed", () => {
    const b = newBlock("curtain", { fabric: "IKS 968A" });
    expect(priceToSave(b, CATALOG)).toBeNull();
    b.lines.fabric.price = 3900;
    expect(priceToSave(b, CATALOG)).toEqual({ name: "IKS 968A", price: 3900 });
    const known = newBlock("curtain", { fabric: "Blek 24" }); known.lines.fabric.price = 1;
    expect(priceToSave(known, CATALOG)).toBeNull();
  });
  it("in the editor: one click creates the fabric with that price; the chip goes away", async () => {
    const d = fill({ montage: false, positions: [{ openings: [{ width: 2.4, height: 2.6 }], items: [{ type: "curtain", fabric: "Zzz Neredzets 7", panels: 2 }] }] });
    d.positions[0].blocks[0].lines.fabric.price = 3900; d.positions[0].blocks[0].lines.fabric.needs = null;
    await mountEditor(d);
    const chip = q('[data-chip="to-prices"]')!;
    expect(chip.textContent).toBe("Сохранить в прайс");
    await click(chip);
    expect(calls.list.find((c) => c.body?.op === "create")?.body).toMatchObject({ op: "create", kind: "fabric", name: "Zzz Neredzets 7", price: 3900, data: { blockKind: "curtain" } });
    expect(q('[data-chip="to-prices"]')).toBeNull();
  });
});
