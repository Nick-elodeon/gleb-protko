/** Acceptance fixes of wave 1 (07-acceptance): pure parts. */
import { describe, it, expect } from "vitest";
import { blockedLine } from "@/lib/decisions/blocked-line";
import { categoryLabel } from "@/lib/copy/terms";
import { modeLabelRu } from "@/lib/reports/pnl";
import { CREATE_ACTIONS_V2 } from "@/components/nav-config";
import { PHOTO_TEXT } from "@/lib/content/photo-texts";
import { FILE_PICK_TEXT } from "@/components/ui/file-pick";
import { resolveRange } from "@/lib/numbers/period";

describe("defect 10: one line instead of a list of old drafts", () => {
  it("none → no line; only drafts without files → «N черновиков без фото»", () => {
    expect(blockedLine([])).toBeNull();
    const b = (reason: string, id = "x") => ({ id, title: `Подпись к посту ${id}`, reason, href: `/content/posts/${id}` });
    expect(blockedLine([b("нет файлов", "1")])!.text).toBe("1 черновик без фото");
    expect(blockedLine([b("нет файлов", "1"), b("нет файлов", "2")])!.text).toBe("2 черновика без фото");
    expect(blockedLine([1, 2, 3, 4, 5].map((i) => b("нет файлов", String(i))))!.text).toBe("5 черновиков без фото");
    expect(blockedLine([b("нет файлов"), b("нет подписи")])!.text).not.toMatch(/Подпись к посту/);
  });
});

describe("defect 9: report words", () => {
  it("no Cash / Accrual / supplies on the owner's first screen", () => {
    expect(modeLabelRu("cash")).toBe("По поступлениям");
    expect(modeLabelRu("accrual")).toBe("По выставленным счетам");
    expect(categoryLabel("supplies", "supplies")).toBe("Материалы и расходники");
    expect(categoryLabel("supplies", "Расходники")).toBe("Расходники");
    expect(categoryLabel("zzz")).toBe("Другое");
  });
});

describe("defect 7: photo post without a key", () => {
  it("«+» offers «Карусель из фото» first", () => {
    expect(CREATE_ACTIONS_V2[0]).toMatchObject({ label: "Карусель из фото", href: "/content/studio?from=upload" });
  });
  it("the no-key text says «ИИ», never «AI», and does not call the result an empty draft", () => {
    for (const t of [PHOTO_TEXT.noKey, PHOTO_TEXT.readyTemplate, PHOTO_TEXT.lead]) { expect(t).not.toMatch(/\bAI\b/); expect(t).not.toMatch(/пуст/i); }
  });
});

describe("defect 8: no system English in the file field", () => {
  it("own button text", () => {
    expect(FILE_PICK_TEXT.pick).toBe("Выбрать файл");
    expect(JSON.stringify(FILE_PICK_TEXT)).not.toMatch(/Choose File|No file chosen/);
  });
});

describe("defect 6: one default period of ad money", () => {
  it("14 days by yesterday, with the same label on every screen", () => {
    const r = resolveRange("14d", "2026-11-20", "yesterday");
    expect(r).toMatchObject({ from: "2026-11-06", to: "2026-11-19", days: 14, label: "06.11–19.11" });
  });
});

import { renderToStaticMarkup } from "react-dom/server";
import { assemblePnl, type PnlInput } from "@/lib/reports/pnl";
import { ReportBody } from "@/components/money/report-view";

describe("defect 3 + 9: the report shows ONE «Нам должны» with the figure of «Сегодня», owner words, no Cash/Accrual/supplies", () => {
  const period = { key: "2026-11", kind: "month", label: "Ноябрь 2026", months: ["2026-11"], from: "2026-11-01", to: "2026-11-30" } as never;
  const input = (): PnlInput => ({
    period, mode: "cash", business: "both", today: "2026-11-20", payments: [], invoices: [], orders: [],
    expenses: [{ id: "e1", spentOn: "2026-11-05", business: "polar", amountCents: 5_000, vatCents: 0, supplier: "Поставщик", category: "supplies", note: "" }],
    open: [{ id: "i1", number: "A-1", business: "polar", party: "Клиент", issueDay: "2026-11-01", dueDate: "2026-11-10", totalCents: 108_900, creditsCents: 0, paidCents: 0 }],
    categories: [],
  });
  const cmp = () => { const r = assemblePnl(input()); return { current: r, previous: r, prevLabel: "Октябрь" }; };
  const owed = { value: 218_000, unit: "eur", period: { from: "2026-11-20", to: "2026-11-20", label: "на 20.11" }, source: "заказы HomeStory: остаток к оплате", scope: "homestory", parts: [], lateCents: 102_000, orders: 4 } as never;
  const norm = (t: string) => t.replace(/\s/g, " ");
  it("v2: «Нам должны» = the Today figure (2 180 €), invoices only as a detail line", () => {
    const h = norm(renderToStaticMarkup(<ReportBody cmp={cmp()} notes={{ period: "ноябрь", adSpend: null, altegio: null, v2: true, owed }} />));
    expect(h).toContain("Нам должны");
    expect(h).toContain("2 180");
    expect(h).toContain("из них просрочено");
    expect(h).toContain("Выставленные счета без оплаты");
    expect(h).not.toContain("Дебиторка");
    expect(h).not.toContain("PVN начисленный");
    expect(h).not.toContain("supplies");
    expect(h).toContain("Материалы и расходники");
  });
  it("without the flag the old report is unchanged", () => {
    const h = norm(renderToStaticMarkup(<ReportBody cmp={cmp()} notes={{ period: "ноябрь", adSpend: null, altegio: null }} />));
    expect(h).toContain("Дебиторка и непогашенные счета");
    expect(h).toContain("PVN начисленный");
  });
});

describe("report «Нам должны»: opens in place into the debtors, one definition with /finance", () => {
  const period = { key: "2026-11", kind: "month", label: "Ноябрь 2026", months: ["2026-11"], from: "2026-11-01", to: "2026-11-30" } as never;
  const r = assemblePnl({ period, mode: "cash", business: "both", today: "2026-11-20", payments: [], invoices: [], orders: [], expenses: [], open: [], categories: [] });
  const item = (o: object) => ({ kind: "order", id: "o1", number: "№12", business: "homestory", contactId: "c1", name: "Анна Берзиня", phone: "+37120000000", language: "ru", totalCents: 100_000, paidCents: 0, debtCents: 100_000, stage: "ready", ready: true, ageDays: 9, dueDate: null, overdue: false, href: "/orders/o1", ...o });
  const owed = { value: 130_000, unit: "eur", period: { from: "2026-11-20", to: "2026-11-20", label: "на 20.11" }, source: "заказы и счета", scope: "homestory", parts: [], lateCents: 130_000, orders: 1,
    items: [item({}), item({ kind: "invoice", id: "i1", number: "A-7", name: "ООО Тест", debtCents: 30_000, ready: false, dueDate: "2026-11-10", overdue: true, href: "/finance/invoices/i1" })] } as never;
  const h = renderToStaticMarkup(<ReportBody cmp={{ current: r, previous: r, prevLabel: "Октябрь" }} notes={{ period: "ноябрь", adSpend: null, altegio: null, v2: true, owed, today: "2026-11-20", debtText: "{имя}, долг {сумма}" }} />).replace(/\s/g, " ");
  it("the list is inside the block, the reminder is only for orders, link to all payments", () => {
    expect(h).toContain("Анна Берзиня");
    expect(h).toContain("счёт просрочен на 10 дн.");
    expect(h).toContain("заказ готов, оплаты нет");
    expect(h.match(/>Напомнить</g)?.length).toBe(1);
    expect(h).toContain('href="/finance"');
    expect(h).toContain("Все платежи");
  });
});
