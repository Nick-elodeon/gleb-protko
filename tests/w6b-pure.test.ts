/** 6B, pure parts (no database): periods, accountant CSV (format and formula guard), P&L assembly on a tiny hand-made data set, summary rows. */
import { describe, it, expect } from "vitest";
import { parsePeriod, neighbour, lastDay } from "@/lib/reports/period";
import { accountantCsv, cell, fmtDecimal, money } from "@/lib/reports/csv";
import { assemblePnl, type PnlInput } from "@/lib/reports/pnl";
import { summaryRows } from "@/lib/reports/summary";

describe("periods", () => {
  it("month, quarter, year: bounds, labels, previous period of the same length", () => {
    expect(parsePeriod("2026-10")).toMatchObject({ kind: "month", from: "2026-10-01", to: "2026-11-01", prev: "2026-09", months: ["2026-10"] });
    expect(parsePeriod("2026-12")).toMatchObject({ to: "2027-01-01" });
    expect(parsePeriod("2026-Q4")).toMatchObject({ kind: "quarter", from: "2026-10-01", to: "2027-01-01", prev: "2026-Q3", months: ["2026-10", "2026-11", "2026-12"] });
    expect(parsePeriod("2026-Q1")?.prev).toBe("2025-Q4");
    expect(parsePeriod("2026")).toMatchObject({ kind: "year", from: "2026-01-01", to: "2027-01-01", prev: "2025" });
    expect(parsePeriod("2026")?.months).toHaveLength(12);
  });
  it("garbage is null; arrows step by the kind; last day", () => {
    for (const bad of ["", "2026-13", "2026-00", "2026-Q5", "abc", "26-10", null, undefined]) expect(parsePeriod(bad as never)).toBeNull();
    expect(neighbour(parsePeriod("2026-Q1")!, -1)).toBe("2025-Q4");
    expect(neighbour(parsePeriod("2026-Q4")!, 1)).toBe("2027-Q1");
    expect(neighbour(parsePeriod("2026-01")!, -1)).toBe("2025-12");
    expect(lastDay(parsePeriod("2026-02")!)).toBe("2026-02-28");
    expect(lastDay(parsePeriod("2028-02")!)).toBe("2028-02-29");
  });
});

describe("accountant CSV", () => {
  it("`;`, BOM, CRLF, decimal comma with two decimals, a negative amount stays a number", () => {
    const out = accountantCsv(["Сумма", "Текст"], [[money(-123456), "a;b"], [money(5), "x"], [money(0), 'say "hi"']]);
    expect(out.charCodeAt(0)).toBe(0xfeff);
    expect(out).toBe('﻿Сумма;Текст\r\n-1234,56;"a;b"\r\n0,05;x\r\n0,00;"say ""hi"""\r\n');
    expect(fmtDecimal(-5)).toBe("-0,05");
    expect(fmtDecimal(100000)).toBe("1000,00");
  });
  it("formula guard: text cells starting with = + - @ tab CR get an apostrophe, money does not", () => {
    for (const t of ["=SUM(A1)", "+371 2000000", "-1+1", "@cmd", "\tx", "\rx"]) expect(cell(t).startsWith("'") || cell(t).startsWith('"\'')).toBe(true);
    expect(cell("=HYPERLINK(\"http://x\")")).toBe(`"'=HYPERLINK(""http://x"")"`);
    expect(cell(money(-100))).toBe("-1,00");
    expect(cell("обычный текст")).toBe("обычный текст");
    expect(cell(null)).toBe("");
  });
});

const P = parsePeriod("2026-10")!;
const base: Omit<PnlInput, "mode" | "business"> = {
  period: P, today: "2026-11-17", categories: [{ key: "materials", label: "Материалы" }, { key: "software", label: "Программы" }],
  payments: [
    // payment on invoice A (net 10000 of total 12100): half paid
    { id: "p1", paidDay: "2026-10-20", business: "homestory", amountCents: 6050, kind: "payment", note: "", contactId: "c1", party: "Анна", orderId: null, orderNumber: null, orderKind: null, bookingId: null, passId: null,
      invoice: { id: "iA", number: "HS-2026-0001", netCents: 10000, totalCents: 12100, orderKind: "sewing", business: "homestory" } },
    // polar session paid on the spot
    { id: "p2", paidDay: "2026-10-12", business: "polar", amountCents: 2000, kind: "payment", note: "", contactId: "c2", party: "Пётр", orderId: null, orderNumber: null, orderKind: null, bookingId: "b1", passId: null, invoice: null },
    // payment against an order without an invoice
    { id: "p3", paidDay: "2026-10-16", business: "homestory", amountCents: 3000, kind: "payment", note: "", contactId: "c3", party: "Лиза", orderId: "o2", orderNumber: 2, orderKind: "cleaning", bookingId: null, passId: null, invoice: null },
    // refund of a session
    { id: "p4", paidDay: "2026-10-13", business: "polar", amountCents: -500, kind: "refund", note: "", contactId: "c2", party: "Пётр", orderId: null, orderNumber: null, orderKind: null, bookingId: "b1", passId: null, invoice: null },
  ],
  invoices: [
    { id: "iA", kind: "invoice", number: "HS-2026-0001", issueDay: "2026-10-05", business: "homestory", party: "Анна", netCents: 10000, vatCents: 2100, totalCents: 12100, vat: { mode: "included", rate: 21 }, orderKind: "sewing", status: "partial" },
    { id: "iB", kind: "invoice", number: "HS-2026-0002", issueDay: "2026-10-10", business: "homestory", party: "Ян", netCents: 5000, vatCents: 1050, totalCents: 6050, vat: { mode: "included", rate: 21 }, orderKind: null, status: "issued" },
    { id: "cr", kind: "credit", number: "HS-2026-0003", issueDay: "2026-10-25", business: "homestory", party: "Ян", netCents: -1000, vatCents: -210, totalCents: -1210, vat: { mode: "included", rate: 21 }, orderKind: null, status: "issued" },
  ],
  orders: [{ id: "o2", number: 2, completedDay: "2026-10-15", totalCents: 8000, kind: "cleaning", party: "Лиза" }],
  expenses: [
    { id: "e1", spentOn: "2026-10-08", business: "homestory", amountCents: 6050, vatCents: 1050, supplier: "Ткани SIA", category: "materials", note: "" },
    { id: "e2", spentOn: "2026-10-09", business: null, amountCents: 2420, vatCents: 420, supplier: "Cloud", category: "software", note: "" },
  ],
  open: [
    { id: "iA", number: "HS-2026-0001", business: "homestory", party: "Анна", issueDay: "2026-10-05", dueDate: "2026-10-12", totalCents: 12100, creditsCents: 0, paidCents: 6050 },
    { id: "iB", number: "HS-2026-0002", business: "homestory", party: "Ян", issueDay: "2026-10-10", dueDate: "2026-11-30", totalCents: 6050, creditsCents: -1210, paidCents: 0 },
    { id: "iC", number: "HS-2026-0009", business: "homestory", party: "Закрытый", issueDay: "2026-09-01", dueDate: "2026-09-08", totalCents: 1000, creditsCents: 0, paidCents: 1000 },
  ],
};
const run = (mode: "cash" | "accrual", business: "both" | "polar" | "homestory") => assemblePnl({ ...base, mode, business });
const lineMap = (r: ReturnType<typeof run>, side: "revenue" | "expenses") => Object.fromEntries(r[side].lines.map((l) => [l.key, l.cents]));

describe("P&L golden numbers", () => {
  it("cash: payments by day; invoice payments split to net; refunds subtract; no-invoice payments kept as is", () => {
    const r = run("cash", "both");
    expect(lineMap(r, "revenue")).toEqual({ hs_sewing: 5000, hs_cleaning: 3000, polar_session: 1500 });
    expect(r.revenue.totalCents).toBe(9500);
    expect(r.revenue.withoutVatSplitCents).toBe(4500); // 3000 + 2000 - 500
    expect(r.vatInPaymentsCents).toBe(1050);
    expect(lineMap(r, "expenses")).toEqual({ materials: 5000, software: 2000 });
    expect(r.expenses.totalCents).toBe(7000);
    expect(r.resultCents).toBe(2500);
  });
  it("accrual: invoices (credit note subtracts) + done orders without invoice + on-the-spot payments; payments on invoices and orders are not revenue", () => {
    const r = run("accrual", "both");
    expect(lineMap(r, "revenue")).toEqual({ hs_sewing: 10000, hs_cleaning: 8000, hs_other: 4000, polar_session: 1500 });
    expect(r.revenue.totalCents).toBe(23500);
    expect(r.revenue.withoutVatSplitCents).toBe(8000 + 1500);
    expect(r.resultCents).toBe(23500 - 7000);
  });
  it("drill-down: every line equals the sum of its documents, in every mode and scope", () => {
    for (const mode of ["cash", "accrual"] as const) for (const biz of ["both", "polar", "homestory"] as const) {
      const r = run(mode, biz);
      for (const l of [...r.revenue.lines, ...r.expenses.lines]) expect(l.docs.reduce((a, d) => a + d.cents, 0)).toBe(l.cents);
      expect(r.revenue.lines.reduce((a, l) => a + l.cents, 0)).toBe(r.revenue.totalCents);
      expect(r.expenses.lines.reduce((a, l) => a + l.cents, 0)).toBe(r.expenses.totalCents);
      expect(r.vat.outputDocs.reduce((a, d) => a + d.cents, 0)).toBe(r.vat.outputCents);
      expect(r.vat.inputDocs.reduce((a, d) => a + d.cents, 0)).toBe(r.vat.inputCents);
      expect(r.receivables.docs.reduce((a, d) => a + d.cents, 0)).toBe(r.receivables.totalCents);
      expect(r.resultCents).toBe(r.revenue.totalCents - r.expenses.totalCents);
    }
  });
  it("single business: the other business and shared expenses are left out, shared ones are shown aside", () => {
    const hs = run("cash", "homestory");
    expect(lineMap(hs, "revenue")).toEqual({ hs_sewing: 5000, hs_cleaning: 3000 });
    expect(lineMap(hs, "expenses")).toEqual({ materials: 5000 });
    expect(hs.sharedExpenses?.cents).toBe(2000);
    expect(hs.resultCents).toBe(3000);
    const pl = run("cash", "polar");
    expect(lineMap(pl, "revenue")).toEqual({ polar_session: 1500 });
    expect(pl.expenses.totalCents).toBe(0);
    expect(run("cash", "both").sharedExpenses).toBeNull();
  });
  it("PVN: output from invoices and credit notes by date (21 %), input from expenses; balance; rates", () => {
    const r = run("accrual", "both");
    expect(r.vat.outputCents).toBe(2100 + 1050 - 210);
    expect(r.vat.inputCents).toBe(1470);
    expect(r.vat.balanceCents).toBe(2940 - 1470);
    expect(r.vat.outputRates).toEqual([{ rate: 21, baseCents: 14000, vatCents: 2940, docs: 3 }]);
    expect(r.vat.inputRates).toEqual([{ rate: 21, baseCents: 7000, vatCents: 1470, docs: 2 }]);
    expect(run("cash", "both").vat.outputCents).toBe(2940); // VAT follows the invoice date in both methods
  });
  it("receivables at the end of the period: total minus credit notes minus payments; overdue by due date; fully paid ones are not listed", () => {
    const r = run("accrual", "both");
    expect(r.receivables.asOf).toBe("2026-10-31");
    expect(r.receivables.docs.map((d) => [d.id, d.cents, d.overdue])).toEqual([["iA", 6050, true], ["iB", 4840, false]]);
    expect(r.receivables.totalCents).toBe(10890);
    expect(r.receivables.overdueCents).toBe(6050);
  });
  it("summary rows carry both methods side by side", () => {
    const rows = summaryRows(run("cash", "both"), run("accrual", "both"));
    expect(rows.find((x) => x.label === "Итого выручка")).toMatchObject({ cash: 9500, accrual: 23500 });
    expect(rows.find((x) => x.label.startsWith("Результат"))).toMatchObject({ cash: 2500, accrual: 16500 });
    expect(rows.find((x) => x.label === "HomeStory · Прочее")).toMatchObject({ cash: 0, accrual: 4000 });
  });
});
