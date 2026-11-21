/** W3-fx п.2: версия 2 КП и текстов сверяет числа из комментария по значению, а не по склеенным цифрам (перенесено из audit/review_w3/quote-ops). */
import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/db", () => ({ db: () => { throw new Error("no db"); }, schema: {} }));
import { applyQuoteOps, QuoteReviseOutput } from "@/lib/approvals/revisions/quote";
import { numbersOf, hasNumber, validateRevision } from "@/lib/approvals/revisions/text";

const work = { lines: [{ title: "Штора", qty: 2, unit: "шт", price: 100 }, { title: "Карниз", qty: 1, unit: "шт", price: 50 }, { title: "Монтаж", qty: 1, unit: "шт", price: 40 }], discountPercent: 0, prepayPercent: 50 };
const o = { catalog: new Map(), vat: { mode: "off" as const, rate: 0 }, allowPriceEdit: true };
const run = (comment: string, out: Partial<QuoteReviseOutput>) => applyQuoteOps(work, QuoteReviseOutput.parse({ changes: "x", ...out }), comment, o);

describe("числа из комментария", () => {
  it("разбираются как числа: запятая и точка — дробь, пробел и неразрывный пробел — тысячи", () => {
    expect([...numbersOf("Убери позицию 2, 15 % скидка")]).toEqual(["2", "15"]);
    expect([...numbersOf("скидка 12,5%")]).toEqual(["12.5"]);
    expect([...numbersOf("скидка 12.5%")]).toEqual(["12.5"]);
    expect([...numbersOf("итог 1 500 €")]).toEqual(["1500"]);
    expect([...numbersOf("итог 1 500,50 €")]).toEqual(["1500.5"]);
    expect([...numbersOf("15 000 и 3 шт")]).toEqual(["15000", "3"]);
    expect([...numbersOf("позиции 2 15")]).toEqual(["2", "15"]);
    expect([...numbersOf("в 14:00, код 007")]).toEqual(["14", "00", "007"]);
  });
  it("сравниваются по значению", () => {
    expect(hasNumber("Убери позицию 2, 15 % скидка", 21.5)).toBe(false);
    expect(hasNumber("Убери позицию 2, 15 % скидка", 215)).toBe(false);
    expect(hasNumber("Убери позицию 2, 15 % скидка", 15)).toBe(true);
    expect(hasNumber("скидка 12,5%", 1.25)).toBe(false);
    expect(hasNumber("скидка 12,5%", 125)).toBe(false);
    expect(hasNumber("скидка 12,5%", 12.5)).toBe(true);
    expect(hasNumber("итог 1 500", 1500)).toBe(true);
    expect(hasNumber("поставь 3 шт, скидку 5", 35)).toBe(false);
  });
});

describe("applyQuoteOps: числа ИИ обязаны быть в комментарии", () => {
  it("«15 % скидка» даёт 15 и не может дать 21.5", () => {
    const ok = run("Убери позицию 2, 15 % скидка", { remove_lines: [2], discount_percent: 15 });
    expect(ok.ok).toBe(true);
    if (ok.ok) { expect(ok.work.discountPercent).toBe(15); expect(ok.work.lines.map((l) => l.title)).toEqual(["Штора", "Монтаж"]); }
    expect(run("Убери позицию 2, 15 % скидка", { remove_lines: [2], discount_percent: 21.5 }).ok).toBe(false);
  });
  it("«12,5%» даёт 12.5 и не может дать 1.25", () => {
    const ok = run("скидка 12,5%", { discount_percent: 12.5 });
    expect(ok.ok && ok.work.discountPercent).toBe(12.5);
    expect(run("скидка 12,5%", { discount_percent: 1.25 }).ok).toBe(false);
  });
  it("«3 шт, скидку 5» не даёт количество 35", () => {
    expect(run("поставь 3 шт, скидку 5", { set_qty: [{ line: 1, qty: 35 }] }).ok).toBe(false);
    expect(run("поставь 3 шт, скидку 5", { set_qty: [{ line: 1, qty: 3 }] }).ok).toBe(true);
  });
  it("сумма «под 1 500 €» читается как 1500", () => {
    const big = { ...work, lines: [{ title: "Шторы", qty: 1, unit: "шт", price: 2000 }] };
    const r = applyQuoteOps(big, QuoteReviseOutput.parse({ changes: "x", target_total_eur: 1500 }), "сделай итог 1 500 €", o);
    expect(r.ok).toBe(true);
  });
});

describe("версия 2 текста: новые числа по значению", () => {
  it("переформатирование того же числа — не новое; склейка цифр — новое", () => {
    expect(validateRevision({ text: "Итог 1500 €, ждём вас", changes: "x" }, "Итог 1 500 €", "мягче")).toEqual([]);
    expect(validateRevision({ text: "Скидка 21.5 %", changes: "x" }, "Скидка 2 %", "поставь 15 %")).not.toEqual([]);
    expect(validateRevision({ text: "Скидка 15 %", changes: "x" }, "Скидка 2 %", "поставь 15 %")).toEqual([]);
  });
});
