/** 5C: invoice arithmetic (golden cases, cents, rounding), number format, status from paid, expense rules. Pure: no database. */
import { describe, it, expect } from "vitest";
import { invoiceTotals, negateTotals, formatInvoiceNumber, cleanSeries, statusFromPaid } from "@/lib/billing/totals";
import { quoteTotals } from "@/lib/money";
import { expenseIssues } from "@/lib/billing/expense-rules";

const inc = { mode: "included", rate: 21 } as const;
const exc = { mode: "excluded", rate: 21 } as const;
const off = { mode: "off", rate: 21 } as const;

describe("invoice totals: VAT and cent rounding (golden)", () => {
  it("prices with VAT: total as entered, net + VAT = total", () => {
    const t = invoiceTotals({ lines: [{ qty: 1, priceCents: 12100 }], vat: inc });
    expect(t).toMatchObject({ total: 12100, net: 10000, vat: 2100 });
  });
  it("prices without VAT: VAT on top", () => {
    const t = invoiceTotals({ lines: [{ qty: 1, priceCents: 10000 }], vat: exc });
    expect(t).toMatchObject({ net: 10000, vat: 2100, total: 12100 });
  });
  it("half a cent rounds away from zero: 10.50 + 21 % = 2.205 → 2.21", () => {
    const t = invoiceTotals({ lines: [{ qty: 1, priceCents: 1050 }], vat: exc });
    expect(t.vat).toBe(221);
    expect(t.total).toBe(1271);
  });
  it("3 × 33.33 with VAT included: 99.99 → VAT 17.35 (not 17.36), net 82.64", () => {
    const t = invoiceTotals({ lines: [{ qty: 3, priceCents: 3333 }], vat: inc });
    expect(t).toMatchObject({ total: 9999, vat: 1735, net: 8264 });
    expect(t.net + t.vat).toBe(t.total);
  });
  it("discount once from the subtotal, VAT once from the total", () => {
    const t = invoiceTotals({ lines: [{ qty: 3, priceCents: 3333 }], discountPercent: 10, vat: inc });
    expect(t).toMatchObject({ subtotal: 9999, discount: 1000, total: 8999, vat: 1562, net: 7437 });
  });
  it("fractional quantity: 0.5 × 3.33 = 1.665 → 1.67", () => {
    expect(invoiceTotals({ lines: [{ qty: 0.5, priceCents: 333 }], vat: off }).lines).toEqual([167]);
  });
  it("VAT off: net = total, VAT 0", () => {
    expect(invoiceTotals({ lines: [{ qty: 2, priceCents: 5000 }], vat: off })).toMatchObject({ total: 10000, net: 10000, vat: 0 });
  });
  it("the same numbers as the quote (one source of arithmetic)", () => {
    for (const vat of [inc, exc, off]) {
      const lines = [{ qty: 2.5, priceCents: 12345 }, { qty: 1, priceCents: 777 }, { qty: 7, priceCents: 1 }];
      const q = quoteTotals({ lines: lines.map((l) => ({ qty: l.qty, price: l.priceCents })), discountPercent: 7.5, vat });
      const t = invoiceTotals({ lines, discountPercent: 7.5, vat });
      expect(t.total).toBe(q.total); expect(t.subtotal).toBe(q.subtotal); expect(t.discount).toBe(q.discount);
      expect(t.vat).toBe(q.vat ? q.vat.vat : 0);
    }
  });
  it("a credit note is the exact negation", () => {
    const t = invoiceTotals({ lines: [{ qty: 3, priceCents: 3333 }], discountPercent: 10, vat: inc });
    const n = negateTotals(t);
    expect(n.total).toBe(-t.total); expect(n.vat).toBe(-t.vat); expect(n.net).toBe(-t.net);
  });
});

describe("number, series, status", () => {
  it("format and series cleaning", () => {
    expect(formatInvoiceNumber("HS", 2026, 7)).toBe("HS-2026-0007");
    expect(formatInvoiceNumber("PR", 2026, 12345)).toBe("PR-2026-12345");
    expect(cleanSeries("hs-1!", "XX")).toBe("HS1");
    expect(cleanSeries("  ", "XX")).toBe("XX");
    expect(cleanSeries("abcdefghij", "XX")).toBe("ABCDEF");
  });
  it("status follows the paid sum", () => {
    expect(statusFromPaid(10000, 0)).toBe("issued");
    expect(statusFromPaid(10000, 1)).toBe("partial");
    expect(statusFromPaid(10000, 10000)).toBe("paid");
    expect(statusFromPaid(10000, 12000)).toBe("paid");
  });
});

describe("expense rules", () => {
  const cats = ["other"];
  const ok = { spentOn: "2026-03-01", amountCents: 1250, vatCents: 217, supplier: "Maxima", category: "other", method: "card" };
  it("a normal expense has no issues", () => expect(expenseIssues(ok, cats, "2026-03-02", true)).toEqual([]));
  it("amount must be positive, VAT not above the amount, date not in the future, category from the dictionary", () => {
    expect(expenseIssues({ ...ok, amountCents: 0 }, cats, "2026-03-02", true).length).toBeGreaterThan(0);
    expect(expenseIssues({ ...ok, vatCents: 5000 }, cats, "2026-03-02", true).length).toBeGreaterThan(0);
    expect(expenseIssues({ ...ok, spentOn: "2026-04-01" }, cats, "2026-03-02", true).length).toBeGreaterThan(0);
    expect(expenseIssues({ ...ok, category: "nope" }, cats, "2026-03-02", true).length).toBeGreaterThan(0);
  });
});
