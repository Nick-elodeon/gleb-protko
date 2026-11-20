/** `lib/numbers/period`: ONE resolver of windows (03-spec §5.1). Pure. Dates of 01-numbers-truth §2.1 (today = 2026-11-20). */
import { describe, it, expect } from "vitest";
import { resolveRange, prevRange, rangeBounds, rangeLabel } from "@/lib/numbers/period";
import { eur, eurC } from "@/lib/numbers/format";
import { eur1 } from "@/components/ads/meta/fmt";
import { numCaption, comparable, type Num } from "@/lib/numbers/types";

const T = "2026-11-20";
const sp = (s: string) => s.replace(/\s/g, " ");

describe("resolveRange", () => {
  it("14 days by yesterday = 06.11–19.11 (the «Реклама → Итог» window)", () => {
    const r = resolveRange("14d", T, "yesterday");
    expect(r).toMatchObject({ from: "2026-11-06", to: "2026-11-19", days: 14, label: "06.11–19.11" });
  });
  it("30 days by today = 22.10–20.11 (the old /ads window); by yesterday = 21.10–19.11", () => {
    expect(resolveRange("30d", T, "today")).toMatchObject({ from: "2026-10-22", to: "2026-11-20", days: 30, label: "22.10–20.11" });
    expect(resolveRange("30d", T, "yesterday")).toMatchObject({ from: "2026-10-21", to: "2026-11-19", days: 30 });
  });
  it("month to date: by yesterday 01.11–19.11 (the «Деньги маркетинга» window), by today 01.11–20.11", () => {
    expect(resolveRange("mtd", T, "yesterday")).toMatchObject({ from: "2026-11-01", to: "2026-11-19", days: 19, label: "01.11–19.11" });
    expect(resolveRange("mtd", T, "today")).toMatchObject({ from: "2026-11-01", to: "2026-11-20", days: 20 });
  });
  it("the 1st of a month with «по вчера» is one previous day, never an inverted range", () => {
    const r = resolveRange("mtd", "2026-12-01", "yesterday");
    expect(r).toMatchObject({ from: "2026-11-30", to: "2026-11-30", days: 1, label: "30.11" });
    expect(resolveRange("mtd", "2026-12-01", "today")).toMatchObject({ from: "2026-12-01", to: "2026-12-01", days: 1 });
  });
  it("previous month is whole, across a year boundary too", () => {
    expect(resolveRange("prev_month", T)).toMatchObject({ from: "2026-10-01", to: "2026-10-31", days: 31 });
    expect(resolveRange("prev_month", "2027-01-15")).toMatchObject({ from: "2026-12-01", to: "2026-12-31" });
  });
  it("previous range is the same length right before", () => {
    const p = prevRange(resolveRange("14d", T, "yesterday"));
    expect(p).toMatchObject({ from: "2026-10-23", to: "2026-11-05", days: 14 });
  });
  it("labels write the year only across a year boundary", () => {
    expect(rangeLabel("2026-12-28", "2027-01-03")).toBe("28.12.2026–03.01.2027");
  });
  it("bounds are Riga days as instants: 06.11 00:00 Riga = 05.11 22:00Z (winter), end exclusive", () => {
    const b = rangeBounds({ from: "2026-11-06", to: "2026-11-19" });
    expect(b.from.toISOString()).toBe("2026-11-05T22:00:00.000Z");
    expect(b.to.toISOString()).toBe("2026-11-19T22:00:00.000Z");
    // summer (EEST, +3)
    expect(rangeBounds({ from: "2026-07-01", to: "2026-07-01" }).from.toISOString()).toBe("2026-06-30T21:00:00.000Z");
  });
});

describe("B5: small prices are not «0,0 €»", () => {
  it("eur(0.018) = «0,02 €» (euros in)", () => {
    expect(sp(eur(0.018))).toBe("0,02 €");
    expect(sp(eurC(1.8))).toBe("0,02 €");
  });
  it("the Meta/Google screens' eur1 (cents in): 1,8 cent -> «0,02 €», 4 cents -> «0,04 €», 12,34 € keeps one decimal", () => {
    expect(sp(eur1(1.8))).toBe("0,02 €");
    expect(sp(eur1(4))).toBe("0,04 €");
    expect(sp(eur1(1234))).toBe("12,3 €");
    expect(sp(eur1(0.3))).toBe("0,003 €");
    expect(eur1(null)).toBe("—");
    expect(sp(eur1(0))).toBe("0 €");
  });
  it("amounts: whole euros without cents from 100 €, cents otherwise", () => {
    expect(sp(eur(2924.61))).toBe("2 924,61 €");
    expect(sp(eur(1415))).toBe("1 415 €");
    expect(sp(eur(0.32))).toBe("0,32 €");
    expect(sp(eur(0.004))).toBe("0,004 €");
    expect(eur(null)).toBe("—");
  });
});

describe("Num caption", () => {
  const n = (p: string, s: string, scope = "polar"): Num => ({ value: 1, unit: "eur", period: { from: "2026-11-06", to: "2026-11-19", label: p }, source: s, scope });
  it("second line = period · source", () => expect(numCaption(n("06.11–19.11", "кабинеты Meta и Google, без НДС"))).toBe("06.11–19.11 · кабинеты Meta и Google, без НДС"));
  it("comparable only for the same period and scope", () => {
    expect(comparable(n("a", "x"), n("a", "y"))).toBe(true);
    expect(comparable(n("a", "x"), n("a", "y", "homestory"))).toBe(false);
    expect(comparable(n("a", "x"), { ...n("a", "x"), period: { from: "2026-11-01", to: "2026-11-19", label: "a" } })).toBe(false);
  });
});
