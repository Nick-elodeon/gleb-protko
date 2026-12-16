// @vitest-environment jsdom
/**
 * UX audit 16.12, items 1, 2, 3, 21, 22, 23:
 * 1 — rows without a price never reach the client's PDF (blocked with «Показать»), one number of questions everywhere;
 * 2 — a failed save never downloads an older PDF («Смета не сохранена — повторить»);
 * 3 — supplier transport is «Transports» in the estimate and the PDF, the supplier kept inside the fee;
 * 21 — after the download «Отметить отправленной»; on a phone «Поделиться» shares the file;
 * 22 — Latvian rows in a RU / EN PDF and Russian hand words in a LV one are translated;
 * 23 — one wording: Lenta, Sliedes, Маржа / Marža, «с НДС» on the Russian panel.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const st = vi.hoisted(() => ({ fail: false, patches: 0, posts: [] as unknown[] }));
vi.mock("@/lib/api-client", () => ({
  api: vi.fn(async (_url: string, o?: { method?: string; body?: { doc: unknown; rev: number } }) => {
    if (o?.method === "PATCH" && o.body) {
      st.patches++;
      if (st.fail) throw Object.assign(new Error("offline"), { status: 0 });
      return { estimate: { rev: o.body.rev + 1, status: "draft" } };
    }
    if (o?.method === "POST") { st.posts.push(o.body); return { estimate: { rev: 99 } }; }
    return {};
  }),
  errorMessage: (e: unknown) => String(e),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, refresh() {}, replace() {} }), usePathname: () => "/orders/estimates", useSearchParams: () => new URLSearchParams() }));

import { EstimateEditor } from "@/components/estimates/editor";
import { MarginPanel, openCount, QuestionsPanel } from "@/components/estimates/rail";
import { ToastProvider } from "@/components/ui/toast";
import { fillDoc } from "@/lib/estimates/fill";
import { calcEstimate } from "@/lib/estimates/calc";
import { DEFAULT_RULES } from "@/lib/estimates/rules";
import { newDoc, newExtra } from "@/lib/estimates/blank";
import { checkCount, checkWarnings, missingPrices, pdfBlockers } from "@/lib/estimates/pdf-check";
import { pdfFees } from "@/lib/estimates/pdf";
import { wordIn, wordsIn } from "@/lib/estimates/words";
import { questionsOf } from "@/lib/estimates/ui";
import { SMART_CATALOG_SEED, type SmartInput } from "@/lib/estimates/smart";
import type { CatalogItem, EstimateDoc } from "@/lib/estimates/types";
import { MESSAGES } from "@/i18n/messages";
import seed from "@/lib/estimates/seed-catalog.json";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView ??= function () {};

const CATALOG = [...SMART_CATALOG_SEED.map((x) => ({ ...x, id: x.code })), ...(seed as { items: Omit<CatalogItem, "id">[] }).items.map((i) => ({ ...i, id: i.code }))] as CatalogItem[];
const INPUT: SmartInput = { positions: [{ title: "Viesistaba", openings: [{ width: 4.5, height: 2.7 }], items: [{ type: "curtain", fabric: "Peri Tull", panels: 1, ratio: 2 }] }], montage: false };
/** A filled estimate with its questions answered (so only what a test adds stands before the PDF). */
const filled = (): EstimateDoc => {
  const d = newDoc({}, DEFAULT_RULES); d.positions = [];
  const doc = fillDoc(INPUT, DEFAULT_RULES, CATALOG, d).doc;
  for (const p of doc.positions) if (p.smart) p.smart.assumptions = [];
  return doc;
};
/** The same with a typed row «Atsēji ×2» without a price. */
const noPriceDoc = (): EstimateDoc => { const d = filled(); d.positions[0].extras.push(newExtra({ name: "Atsēji", qty: 2, price: 0, unit: "gab." })); return d; };

let host: HTMLDivElement, root: Root;
const tick = async (ms = 0) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T | null;
const byText = (text: string, sel = "button") => [...document.querySelectorAll<HTMLElement>(sel)].find((b) => b.textContent?.trim() === text) ?? null;
const click = async (el: HTMLElement | null) => { expect(el).not.toBeNull(); await act(async () => { el!.click(); }); await tick(); };
const mount = async (doc: EstimateDoc, status: "draft" | "sent" = "draft") => {
  const view = { id: "00000000-0000-4000-8000-000000000777", number: 777, status, rev: 1, orderId: null, orderNumber: null, quoteId: null, doc, updatedAt: new Date().toISOString() };
  await act(async () => { root.render(<ToastProvider><EstimateEditor initial={view} rules={DEFAULT_RULES} catalog={CATALOG} canWrite canCost requisites="SIA X" /></ToastProvider>); });
  await tick();
};

beforeEach(() => { host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); st.fail = false; st.patches = 0; st.posts.length = 0; });
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

describe("1 — rows without a price block the PDF; one number everywhere", () => {
  it("every printed row with price 0 is a blocker (not only the fabric), with its row to show; the delivery «вручную» too", () => {
    const d = noPriceDoc();
    const r = calcEstimate(d, DEFAULT_RULES, CATALOG);
    const miss = missingPrices(d, r);
    expect(miss).toHaveLength(1);
    expect(miss[0]).toMatchObject({ code: "no_price", positionId: d.positions[0].id, text: "Atsēji", row: `${d.positions[0].id}:e:${d.positions[0].extras.at(-1)!.id}` });
    // a price → nothing blocks
    d.positions[0].extras.at(-1)!.price = 500;
    expect(missingPrices(d, calcEstimate(d, DEFAULT_RULES, CATALOG))).toEqual([]);
    // a product line without a price (the fabric) is listed once, not twice (calc's own warning is replaced)
    const f = filled(); f.positions[0].blocks[0].lines.fabric.price = 0;
    const rf = calcEstimate(f, DEFAULT_RULES, CATALOG);
    expect(rf.warnings.filter((w) => w.code === "no_price")).toHaveLength(1);
    expect(checkWarnings(f, rf).filter((w) => w.code === "no_price")).toHaveLength(1);
    // delivery to «another town» without a price blocks too
    const g = filled(); g.delivery.mode = "company"; g.delivery.zone = DEFAULT_RULES.delivery.find((z) => z.price === null)?.key ?? "other"; g.delivery.price = null;
    const rg = calcEstimate(g, DEFAULT_RULES, CATALOG);
    if (rg.warnings.some((w) => w.code === "delivery_manual")) expect(pdfBlockers(checkWarnings(g, rg)).map((w) => w.code)).toContain("delivery_manual");
  });

  it("the rail badge, the panel title and the count before the download are the same number", () => {
    const d = noPriceDoc();
    d.positions[0].smart!.assumptions = [{ key: "ratio", text: "Сборка 1:2?", options: [] } as never];
    const r = calcEstimate(d, DEFAULT_RULES, CATALOG);
    const n = checkCount(d, r);
    expect(n).toBe(questionsOf(d).length + checkWarnings(d, r).length);
    expect(openCount(d, r)).toBe(n);
    const html = renderToStaticMarkup(<QuestionsPanel doc={d} r={{ ...r, warnings: checkWarnings(d, r) }} ro={false} busy={null} onClose={() => {}} onAnswer={() => {}} onKeep={() => {}} onKeepAll={() => {}} onShow={() => {}} onEdit={() => {}} warnText={(w) => w.text ?? w.code} />);
    expect(html).toContain(`Вопросы · ${n}`);
    expect(html).toContain("Atsēji");
  });

  it("«Скачать PDF» with a row without a price: no download, the list with «Показать»; «Показать» goes to the row; with the price the PDF goes", async () => {
    await mount(noPriceDoc());
    await click($("[data-pdf]"));
    const stop = $("[data-pdf-stop]");
    expect(stop?.textContent).toContain("Нет цены у 1 строки");
    expect(stop?.textContent).toContain("Atsēji");
    expect(byText("Всё равно скачать")).toBeNull(); // no way around it
    expect(byText("Отметить отправленной")).toBeNull(); // nothing was downloaded
    await click(stop!.querySelector<HTMLElement>("[data-pdf-show]"));
    await tick(50);
    expect($("[data-pdf-stop]")).toBeNull();
    // the cursor is in the row's price cell
    const cellEl = document.activeElement as HTMLInputElement;
    expect(cellEl.getAttribute("data-row")).toMatch(/:e:/);
    expect(cellEl.getAttribute("data-col")).toBe("3");
    // a price typed → the PDF goes
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(cellEl, "5");
      cellEl.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { cellEl.blur(); });
    await tick();
    await click($("[data-pdf]"));
    await tick();
    expect($("[data-pdf-stop]")).toBeNull();
    expect(byText("Отметить отправленной")).not.toBeNull();
  });
});

describe("2 — a failed save never downloads an older PDF", () => {
  it("offline: «Смета не сохранена — PDF не скачан», «Повторить» saves and downloads", async () => {
    await mount(filled());
    await click($('[data-bar-edit="Atlaide"]'));
    await click(byText("5 %"));
    st.fail = true;
    await click($("[data-pdf]"));
    await tick();
    expect(st.patches).toBeGreaterThan(0);
    expect(document.body.textContent).toContain("Смета не сохранена — PDF не скачан");
    expect(byText("Отметить отправленной")).toBeNull();
    st.fail = false;
    await click(byText("Повторить"));
    await tick();
    expect(byText("Отметить отправленной")).not.toBeNull();
  });
});

describe("21 — after the PDF: «Отметить отправленной»; «Поделиться» on a phone", () => {
  it("the download offers the status «Отправлена» in one tap (a sent estimate is not asked again)", async () => {
    await mount(filled());
    await click($("[data-pdf]"));
    expect(document.body.textContent).toContain("PDF скачан. Смета ушла клиенту?");
    await click(byText("Отметить отправленной"));
    expect(st.posts).toContainEqual({ action: "status", status: "sent" });
    act(() => root.unmount()); root = createRoot(host);
    await mount(filled(), "sent");
    await click($("[data-pdf]"));
    expect(byText("Отметить отправленной")).toBeNull();
  });

  it("«Поделиться» only where the browser shares files; it sends the saved PDF as a file", async () => {
    await mount(filled());
    expect($("[data-pdf-share]")).toBeNull();
    act(() => root.unmount()); root = createRoot(host);
    const share = vi.fn(async (_d: { files: File[] }) => {});
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { share, canShare: () => true, clipboard: undefined }));
    const fetchMock = vi.fn(async () => ({ ok: true, blob: async () => new Blob(["%PDF-1.4"], { type: "application/pdf" }) }));
    vi.stubGlobal("fetch", fetchMock);
    await mount(filled());
    await click($("[data-pdf-share]"));
    await tick();
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("/api/estimates/00000000-0000-4000-8000-000000000777/pdf?lang="));
    expect(share).toHaveBeenCalledTimes(1);
    const f = share.mock.calls[0][0].files[0];
    expect(f.name).toMatch(/^Tame_777_(lv|ru|en)\.pdf$/);
    expect(f.type).toBe("application/pdf");
    expect(byText("Отметить отправленной")).not.toBeNull();
  });

  it("«Поделиться» is gated like the download: rows without a price stop it", async () => {
    const share = vi.fn(async () => {});
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { share, canShare: () => true, clipboard: undefined }));
    vi.stubGlobal("fetch", vi.fn());
    await mount(noPriceDoc());
    await click($("[data-pdf-share]"));
    expect($("[data-pdf-stop]")).not.toBeNull();
    expect(share).not.toHaveBeenCalled();
  });
});

describe("3 — supplier transport is «Transports» for the client", () => {
  it("PDF fees: the old «Transports (ZALUZI.LV)» and a linked fee print as one «Transports» in the PDF language; other fees as typed", () => {
    const fees = [{ name: "Transports (ZALUZI.LV)", price: 2500 }, { name: "Transports", price: 1500, supplier: "anwis" as const }, { name: "Uzmērīšana", price: 1000 }, { name: "Nulle", price: 0 }];
    expect(pdfFees({ fees }, "lv")).toEqual([{ name: "Transports", price: 4000 }, { name: "Uzmērīšana", price: 1000 }]);
    expect(pdfFees({ fees }, "ru")).toEqual([{ name: "Транспорт", price: 4000 }, { name: "Замер", price: 1000 }]);
    expect(pdfFees({ fees }, "en")[0]).toEqual({ name: "Transport", price: 4000 });
  });

  it("the editor names the supplier next to the fee (internal, not printed)", async () => {
    const d = filled(); d.fees = [{ name: "Transports", price: 2500, supplier: "zaluzi" }];
    await mount(d);
    expect($('[data-fee-supplier="zaluzi"]')?.textContent).toBe("поставщик: ZALUZI.LV · в PDF не печатается");
  });
});

describe("22 — the PDF language for rows and their «Veids»", () => {
  it("Latvian rows in RU / EN, Russian hand words in LV, codes stay", () => {
    for (const [lv, ru, en] of [
      ["Dekoratīvā lente", "Декоративная лента", "Decorative trim"], ["Audums (apakša)", "Ткань (низ)", "Fabric (bottom)"], ["šūšana ar oderi", "пошив с подкладкой", "sewing with lining"],
      ["Atsēji", "Подхваты", "Tiebacks"], ["Āķi sienas", "Настенные крючки", "Wall hooks"], ["Kistes", "Кисти", "Tassels"], ["Transports", "Транспорт", "Transport"],
    ]) {
      expect(wordIn(lv, "ru")).toBe(ru);
      expect(wordIn(lv, "en")).toBe(en);
      expect(wordIn(ru, "lv")).toBe(lv);
    }
    expect(wordIn("подхват", "lv")).toBe("Atsēji");
    expect(wordIn("крючки на стену", "lv")).toBe("Āķi sienas");
    expect(wordsIn("KS, balts", "ru")).toBe("KS, белый");
    expect(wordsIn("KS, черный", "lv")).toBe("KS, melns");
    expect(wordIn("Peri Tull", "ru")).toBe("Peri Tull");
    expect(wordIn("Lente", "ru")).toBe("Лента");
  });
});

describe("23 — one wording", () => {
  it("cost rows say Lenta / Sliedes (as the lines), RU «Маржа» = LV «Marža», «с НДС» on the Russian panel", () => {
    const d = filled();
    d.positions[0].extras.push(newExtra({ name: "Sliedes", variant: "KS, balts", qty: 4.5, unit: "m", price: 2000, rail: true }));
    const r = calcEstimate(d, DEFAULT_RULES, CATALOG);
    const html = renderToStaticMarkup(<MarginPanel doc={d} r={r} ro onClose={() => {}} setCostOther={() => {}} />);
    expect(html).not.toContain("Lente");
    expect(html).not.toContain("Stanga");
    if (r.cost.rows.some((c) => c.key === "rail")) expect(html).toContain("Sliedes");
    expect(r.cost.missing.join(" ")).not.toMatch(/Lente|Stanga/);
    expect(MESSAGES.lv["estimates.rail.margin"]).toBe("Marža");
    expect(MESSAGES.lv["estimates.ui.margin"]).toBe("Marža");
    expect(MESSAGES.ru["estimates.rail.margin"]).toBe("Маржа");
    expect(MESSAGES.ru["estimates.bar.withVat"]).toBe("с НДС");
  });
});
