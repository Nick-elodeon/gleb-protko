/** «Расчёт смет»: the editor and the list render on the server with real data (the Tāme structure in order, live totals, cost only when allowed, panels, formula cards). */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }), usePathname: () => "/orders/estimates", useSearchParams: () => new URLSearchParams() }));

import { EstimateEditor } from "@/components/estimates/editor";
import { EstimatesList } from "@/components/estimates/list";
import { PriceScreen } from "@/components/estimates/prices";
import { NumCell } from "@/components/estimates/fields";
import { FxCard, FxContext } from "@/components/estimates/fx";
import { MarginPanel, QuestionsPanel } from "@/components/estimates/rail";
import { ProposalCard } from "@/components/estimates/assistant";
import { questionsOf } from "@/lib/estimates/ui";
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
  it("editor: the Tāme structure, cleaner — head, windows, «Papildus pakalpojumi», notes, payments, the bar; totals equal the calculator", () => {
    const html = renderToStaticMarkup(<EstimateEditor initial={view} rules={DEFAULT_RULES} catalog={catalog} canWrite canCost requisites="SIA X" />);
    const order = ["Смета №425", "Pasūtītājs", "Izstrādājuma veids", "Logs 1", "Помещение", "Изделие", "Ширина окна", "Высота", "Карниз", "Кол-во окон", "Ткань и работа",
      "Nosaukums", "Skaits", "Kopā, €", "Карниз и монтаж", "Montāža", "Papildus pakalpojumi", "Stāvu skaits", "Piezīmes", "Оплаты", "Kopējā summa", "t.sk. PVN", "Atlaide", "Montāža", "Piegāde", "Скачать PDF"]
      .reduce<number[]>((out, x) => [...out, html.indexOf(x, (out[out.length - 1] ?? 0) + 1)], []);
    expect(order.every((i) => i > 0), JSON.stringify(order)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const r = calcEstimate(doc, DEFAULT_RULES, catalog);
    expect(html).toContain(fmtMoney(r.totalWithDiscount, { decimals: "always" }).replace(/ /g, " ").split(" ")[0]);
    expect(html).toContain("Yildiz 102");
    expect(html).not.toMatch(/Claude|Anthropic/);
    const bar = html.slice(html.indexOf('data-bar=""'));
    // Atlaide / Montāža / Piegāde: real buttons with a chevron; Montāža and Piegāde are parts of the total («в т. ч.»)
    for (const x of ["Atlaide", "Piegāde", "Montāža"]) expect(bar, x).toMatch(new RegExp(`data-bar-edit="${x}" class="[^"]*min-h-11[^"]*"`));
    expect(bar.indexOf("в т. ч.")).toBeLessThan(bar.indexOf('data-bar-edit="Montāža"'));
    expect(bar).toContain("Kopējā summa <span");
    // one primary «Скачать PDF ▾» (LV by default) instead of «PDF LV» + «Скачать для клиента»
    expect(bar).toMatch(/Скачать PDF <span[^>]*>LV<\/span>/);
    for (const x of ["PDF LV", "Скачать для клиента"]) expect(html, x).not.toContain(x);
    // one line of add-actions under the window (distinct: a product row, a rail row, a row for the whole estimate), the right-edge buttons
    for (const x of ["+ строка", "+ тюль", "+ портьеры", "+ римская", "+ жалюзи", "+ в карниз и монтаж", "+ на всю смету (замер, выезд)", "Помощник", "Вопросы", "Жалюзи", "Маржа"]) expect(html, x).toContain(x);
    // gone: the old separate boxes, the formulas printed under the cells, the floating «ƒ», the always-on hints
    for (const x of ["Смета из описания", "Что не так?", "Показать формулы", "data-fx-line", "Pasūtījuma parametri", ">ƒ<", "Размер поменяли", "Tab и Enter", "Skaits/metri"]) expect(html, x).not.toContain(x);
    // column names once per window (the first table), no «Atlaide» column without a row discount
    const win = html.slice(html.indexOf('id="win-'), html.indexOf("Papildus pakalpojumi"));
    expect(win.match(/>Nosaukums</g)).toHaveLength(1);
    expect(win).not.toContain(">Atlaide<");
    // the window's sum as its parts, the montage row read like the others, units in the quantity cells
    expect(win).toMatch(/data-win-sum=""><span[^>]*>Ткань и работа [\d  ]+,\d\d<\/span> \+ <span[^>]*>Карниз и монтаж [\d  ]+,\d\d<\/span> =/);
    expect(win).toMatch(/data-montage-qty="">\d+,\d\d <span[^>]*>м<\/span>/);
    expect(win).toMatch(/data-montage-rate="">16,00 <span[^>]*>€\/м<\/span>/);
    for (const u of [">м строчки<", ">шт.<"]) expect(win, u).toContain(u);
    // «Сборка 1:2 ▾» in the product line; the tape row shows the ratio only as a label
    expect(win).toMatch(/data-fold=""/);
    expect(win).toMatch(/data-ratio-label="">1:2</);
    // the client field is the one place for the client (no separate «Привязать клиента» on the right)
    expect(html).not.toContain("Привязать клиента");
    expect(html).toContain("Ещё поля");
    // payments are collapsed and marked as not printed
    expect(html).toMatch(/<details[^>]*>(?:(?!<\/details>)[\s\S])*Оплаты(?:(?!<\/details>)[\s\S])*в PDF клиенту не печатается/);
    // the keyboard grid: cells carry their row and column
    expect((html.match(/data-row="[^"]+" data-col="\d"/g) ?? []).length).toBeGreaterThan(20);
  });
  it("editor without the cost right has no «Маржа»; read-only has no add-actions, no assistant, no window menu", () => {
    const html = renderToStaticMarkup(<EstimateEditor initial={view} rules={DEFAULT_RULES} catalog={catalog} canWrite={false} canCost={false} requisites="SIA X" />);
    expect(html).not.toContain("Pašizmaksas aprēķins");
    expect(html).not.toContain('data-rail="margin"');
    expect(html).not.toContain('data-rail="assistant"');
    expect(html).not.toContain("+ тюль");
    expect(html).not.toContain("Действия с окном");
    expect(renderToStaticMarkup(<EstimateEditor initial={view} rules={DEFAULT_RULES} catalog={catalog} canWrite canCost requisites="SIA X" />)).toContain('data-rail="margin"');
  });
  it("margin panel: the internal cost section", () => {
    const r = calcEstimate(doc, DEFAULT_RULES, catalog);
    const html = renderToStaticMarkup(<MarginPanel doc={doc} r={r} ro={false} onClose={() => {}} setCostOther={() => {}} />);
    expect(html).toContain("Pašizmaksas aprēķins");
    expect(html).toContain("Только для своих");
  });
  it("list renders rows and the empty state", () => {
    const row = { id: view.id, number: 425, status: "draft" as const, title: "Virtuve · Aizkari", clientName: "Jānis", totalCents: 94061, orderId: null, contactId: null, quoteId: null, source: "telegram", updatedAt: new Date().toISOString(), createdAt: new Date().toISOString() };
    expect(renderToStaticMarkup(<EstimatesList initial={[row]} canWrite />)).toContain("№425");
    expect(renderToStaticMarkup(<EstimatesList initial={[]} canWrite={false} />)).toContain("Смет пока нет");
  });
  it("smart fill: questions live in «Вопросы» (badge), not in the windows; «Подобрать строки» in the window menu; every «why» is in its number's card", () => {
    const sd = buildSmartDoc(roughParse("кухня, окно 2.40×2.60, тюль Yildiz 102, плотные Blek 24, карниз 2.6, монтаж, доставка в юрмалу"), DEFAULT_RULES, catalog).doc;
    const html = renderToStaticMarkup(<EstimateEditor initial={{ ...view, doc: sd }} rules={DEFAULT_RULES} catalog={catalog} canWrite canCost requisites="SIA X" />);
    expect(html).not.toContain("Взято по умолчанию");
    const qs = questionsOf(sd);
    expect(qs.length).toBeGreaterThan(0);
    const r = calcEstimate(sd, DEFAULT_RULES, catalog);
    expect(html).toContain(`Вопросы: открыто ${qs.length + r.warnings.length}`);
    // the windows show an amber dot at the row, the text only on pointing (title), never as text
    const text = html.replace(/ title="[^"]*"/g, "");
    for (const q of qs) expect(text).not.toContain(q.text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;"));
    expect(html).toContain('data-qdot=""');
    const panel = renderToStaticMarkup(<QuestionsPanel doc={sd} r={r} ro={false} busy={null} onClose={() => {}} onAnswer={() => {}} onKeep={() => {}} onKeepAll={() => {}} onShow={() => {}} onEdit={() => {}} warnText={(w) => w.code} />);
    expect(panel).toContain("Пара");
    expect(panel).toContain("Logs 1");
    expect(panel).toContain(`Подтвердить все (${qs.length})`);
    expect(panel).not.toContain("Понятно");
    // a question without options: «Верно» / «Изменить…»
    if (qs.some((q) => !q.options.length)) { expect(panel).toContain("Верно"); expect(panel).toContain("Изменить…"); }
    const none = renderToStaticMarkup(<QuestionsPanel doc={{ ...sd, positions: [] }} r={{ ...r, warnings: [] }} ro={false} busy={null} onClose={() => {}} onAnswer={() => {}} onKeep={() => {}} onKeepAll={() => {}} onShow={() => {}} onEdit={() => {}} warnText={(w) => w.code} />);
    expect(none).toContain("Всё проверено ✓");
    // a card for every line kind: curtain lines, extras (rails, brackets), montage and delivery
    const whys: string[] = [];
    for (const p of sd.positions) {
      for (const b of p.blocks) for (const k of ["fabric", "work", "tape", "hooks"] as const) if (b.lines[k].why) whys.push(b.lines[k].why!);
      for (const e of p.extras) if (e.why) whys.push(e.why);
      if (p.montage.why) whys.push(p.montage.why);
    }
    expect(sd.delivery.why).toBeTruthy();
    expect(sd.positions[0].montage.why).toBeTruthy();
    expect(sd.positions[0].extras.every((e) => e.why)).toBe(true);
    const esc = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");
    const tips = [...html.matchAll(/<span data-why-text="">([\s\S]*?)<\/span>/g)].map((m) => m[1]);
    for (const w of whys) expect(tips, w).toContain(esc(w));
    // the delivery «why» is in the bar's delivery card (opened on click) — the number cell there carries it
    const bar = renderToStaticMarkup(<NumCell label="d" value={null} why={sd.delivery.why} onChange={() => {}} />);
    expect(bar).toContain(esc(sd.delivery.why!));
    expect(html).toMatch(/aria-describedby="[^"]+"/);
  });
  it("assistant proposal card: Итого before → after (+diff), changes by window in short, «Проверьте», «Заодно», «Запомнить для всех смет», Применить / Не надо with a status", () => {
    const p = { id: "p1", summary: "Высота первого окна 2,79 и двойной подгиб", changes: [{ where: "Logs 1", field: "Augstums", before: "2,494", after: "2,79" },
      { where: "Logs 1", field: "Tills · пошив", before: "20,79 × 3,00 € = 62,36 €", after: "21,38 × 3,00 € = 64,14 €" }, { where: "Logs 2", field: "Atsēji", before: "4", after: null },
      { where: "Logs 1", field: "Kronšteini 10cm, balts", before: null, after: "8 gab. × 2,20 € = 17,60 €", extra: true }],
      totalBefore: 219505, totalAfter: 228740, rule: { text: "двойной подгиб = +3 шва" }, questions: ["Какая лента на тюле?"], checks: ["взял окно 1 — гостиная"], rev: 3, status: "proposed" as const, at: "2026-12-15T10:00:00Z", note: "Заполнено простыми правилами" };
    const html = renderToStaticMarkup(<ProposalCard p={p} busy={false} remember onRemember={() => {}} onApply={() => {}} onDismiss={() => {}} />);
    expect(html).toMatch(/data-total-line="">Итого 2\s195,05\s€ → <b>2\s287,40\s€<\/b> <span[^>]*>\(\+92,35\s€\)<\/span>/);
    expect(html).toMatch(/>Logs 1<\/div><ul[^>]*><li[^>]*>Augstums: <s[^>]*>2,494<\/s> → <b>2,79<\/b>/);
    expect(html).toMatch(/Tills · пошив: <s[^>]*>62,36\s€<\/s> → <b>64,14\s€<\/b>/);
    expect(html).toContain("подробнее ▸");
    expect(html).toContain("Проверьте: взял окно 1 — гостиная");
    expect(html).toMatch(/data-extra="">[\s\S]*Заодно:[\s\S]*Kronšteini 10cm, balts: <b>17,60 €<\/b>/);
    expect(html).toContain("Ждёт подтверждения");
    expect(html).toMatch(/data-actions="" [^>]*|class="[^"]*sticky bottom-0[^"]*" data-actions=""/);
    expect(html).toContain("Запомнить для всех смет: «двойной подгиб = +3 шва»");
    expect(html).toContain("Какая лента на тюле?");
    expect(html).toContain("Заполнено простыми правилами");
    expect(html).toMatch(/Atsēji: <s[^>]*>4<\/s> → <span[^>]*>убрано<\/span>/);
    expect(html).toMatch(/type="checkbox"[^>]*checked/);
    expect(html).toContain("Применить");
    expect(html).toContain("Не надо");
    const done = renderToStaticMarkup(<ProposalCard p={p} status="applied" busy={false} remember onRemember={() => {}} onApply={() => {}} onDismiss={() => {}} onUndo={() => {}} />);
    expect(done).not.toContain("Применить");
    expect(done).toMatch(/Применено · <button[^>]*>Отменить<\/button>/);
    expect(renderToStaticMarkup(<ProposalCard p={p} status="dismissed" busy={false} remember onRemember={() => {}} onApply={() => {}} onDismiss={() => {}} />)).toContain("Отклонено");
  });
  it("price screen renders the fabrics tab; purchase column only with the cost right", () => {
    const rows = catalog.map((c) => ({ ...c, active: true, origin: "seed", updatedAt: new Date().toISOString() }));
    const html = renderToStaticMarkup(<PriceScreen initialItems={rows} initialRules={DEFAULT_RULES} canWrite canCost />);
    expect(html).toContain("Peri Tull");
    expect(html).toContain("Закупка");
    expect(renderToStaticMarkup(<PriceScreen initialItems={rows} initialRules={DEFAULT_RULES} canWrite={false} canCost={false} />)).not.toContain("Закупка");
  });
  it("formulas: the cell shows the number (computed: dotted underline); its card says it in words, then the formula; hand formulas marked; no «Формулы расчёта» tab", () => {
    const sd = buildSmartDoc(roughParse("кухня, окно 2.40×2.60, тюль Yildiz 102, плотные Blek 24, карниз 2.6, монтаж, доставка Рига"), DEFAULT_RULES, catalog).doc;
    sd.positions[0].blocks[1].lines.fabric.qty = 5.6;
    sd.positions[0].blocks[1].lines.fabric.qf = "2.4 × 2 + 0.8";
    const html = renderToStaticMarkup(<EstimateEditor initial={{ ...view, doc: sd }} rules={DEFAULT_RULES} catalog={catalog} canWrite canCost requisites="SIA X" />);
    expect(html).not.toContain("Показать формулы");
    expect(html).toContain('data-formula="⌈2.4 × 2 + 0.18⌉₀.₁ = 5"');
    expect(html).toMatch(/data-formula="⌈2\.4 × 15⌉ = 36"/);
    expect((html.match(/data-fx="auto"/g) ?? []).length).toBeGreaterThanOrEqual(10);
    expect((html.match(/data-fx="hand"/g) ?? []).length).toBe(1);
    expect(html).toContain('data-formula="2.4 × 2 + 0.8 = 5,6"');
    expect(html).toMatch(/data-hand-formula=""/);
    // the value, not the formula, is in the cell; the formula is in the (hidden until pointed) card text
    expect(html).toMatch(/data-formula="2.4 × 2 \+ 0.8 = 5,6"[^>]*value="5,60"/); // metres with 2 decimals; the exact value in the card
    expect(html).toContain('<span data-fx-text="">⌈2.4 × 2 + 0.18⌉₀.₁ = 5</span>');
    expect(html).not.toContain("data-fx-line");
    const card = renderToStaticMarkup(<FxContext.Provider value={{ canDefault: true, saveDefault: async () => true }}>
      <FxCard title="Darbs" f={{ text: "⌈2.4 × 2 + 0.18⌉₀.₁", hand: false, fx: { t: "⌈{W} × {k} + {a}⌉₀.₁", v: { W: 2.4, k: 2, a: 0.18 }, k: { a: "smart:allowance.light" } } }} value={5} why="H × 2 края" onApply={() => {}} /></FxContext.Provider>);
    expect(card).toMatch(/data-fx-plain="">Darbs: <!-- -->ширина окна × 2 сборка \+ 0,18 припуск \(вверх до 0,1 м\)|data-fx-plain="">Darbs: ширина окна × 2 сборка \+ 0,18 припуск \(вверх до 0,1 м\)/);
    expect(card.indexOf("data-fx-plain")).toBeLessThan(card.indexOf("data-fx-formula"));
    expect(card).toMatch(/⌈2.4 × 2 \+ 0.18⌉₀.₁ = <b[^>]*>5<\/b>/);
    expect(card).toContain("H × 2 края");
    expect(card).toContain("Правило для новых смет…"); // owner 15.12: two clear actions, no «Изменить правило для всех смет»
    expect(card).not.toContain("Изменить правило");
    expect(card).toContain("Esc — закрыть");
    expect(html).not.toContain(">ƒ<");
    expect(html).toMatch(/underline decoration-muted decoration-dotted/);
    const money = renderToStaticMarkup(<NumCell label="m" money value={10680} f={{ text: "4.8 × 16 + 30", hand: true, fx: null }} onChange={() => {}} />);
    expect(money).toContain("4.8 × 16 + 30 = 106,80");
    const rows = catalog.map((c) => ({ ...c, active: true, origin: "seed", updatedAt: new Date().toISOString() }));
    const prices = renderToStaticMarkup(<PriceScreen initialItems={rows} initialRules={DEFAULT_RULES} canWrite canCost />);
    expect(prices).not.toContain("Формулы");
  });
});
