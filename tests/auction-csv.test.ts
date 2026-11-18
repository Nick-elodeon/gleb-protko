/** M5-3: the Auction Insights CSV in three languages, the formats of Google's export, and the weekly import. */
import { describe, it, expect } from "vitest";
import { parseAuctionInsights, parseShare, datesIn, AuctionParseError } from "@/lib/competitors/auction/parse";
import { EN_CSV, RU_CSV, LV_CSV, EN_UTF16 } from "./fixtures/competitors/auction";

const expectSame = (p: ReturnType<typeof parseAuctionInsights>) => {
  expect(p.periodFrom).toBe("2026-11-10"); expect(p.periodTo).toBe("2026-11-16");
  expect(p.level).toBe("campaign"); expect(p.objectName).toBe("prc_google_search_ledus_lv_2611");
  expect(p.rows.map((r) => r.domain)).toEqual(["", "miers.lv", "icebath.lv"]);
  const us = p.rows[0]!, m = p.rows[1]!, ice = p.rows[2]!;
  expect(us.isUs).toBe(true); expect(us.impressionShare).toBeCloseTo(0.412); expect(us.topOfPageRate).toBeCloseTo(0.725); expect(us.absTopOfPageRate).toBeCloseTo(0.31); expect(us.overlapRate).toBeNull();
  expect(m.isUs).toBe(false); expect(m.impressionShare).toBeCloseTo(0.285); expect(m.overlapRate).toBeCloseTo(0.451); expect(m.positionAboveRate).toBeCloseTo(0.602); expect(m.outrankingShare).toBeCloseTo(0.384);
  // «< 10 %» is not a number
  expect(ice.impressionShare).toBeNull(); expect(ice.belowThreshold).toBe(true);
  expect(p.warnings.some((w) => w.includes("10 %"))).toBe(true);
  expect(p.warnings.some((w) => w.includes("не неделя") || w.includes("Период в файле"))).toBe(false);
};

describe("Auction Insights CSV: three locales give the same table", () => {
  it("English (comma, point decimals, quoted period line, Total row ignored)", () => { const p = parseAuctionInsights(EN_CSV); expect(p.locale).toBe("en"); expect(p.delimiter).toBe(","); expectSame(p); });
  it("Russian (semicolon, comma decimals, «Вы», «нояб.», full URL with www)", () => { const p = parseAuctionInsights(RU_CSV); expect(p.locale).toBe("ru"); expect(p.delimiter).toBe(";"); expectSame(p); });
  it("Latvian (quoted comma decimals, «Jūs», «2026. gada 10. nov.»)", () => { const p = parseAuctionInsights(LV_CSV); expect(p.locale).toBe("lv"); expect(p.delimiter).toBe(","); expectSame(p); });
  it("a UTF-16 tab-separated export with a BOM is read like the others", () => { const p = parseAuctionInsights(EN_UTF16); expect(p.rows.length).toBe(3); expect(p.rows[1]!.domain).toBe("miers.lv"); expect(p.periodFrom).toBe("2026-11-10"); });
});

describe("values and dates", () => {
  it("shares: percent, comma, nbsp, below threshold, dash, garbage", () => {
    expect(parseShare("12,34 %")).toEqual({ v: 0.1234 }); expect(parseShare("12.34%")).toEqual({ v: 0.1234 }); expect(parseShare("41 %")).toEqual({ v: 0.41 });
    expect(parseShare("< 10%")).toEqual({ v: null, below: true }); expect(parseShare("&lt; 10 %")).toEqual({ v: null, below: true }); expect(parseShare("--")).toEqual({ v: null }); expect(parseShare("")).toEqual({ v: null });
    expect(parseShare("> 90%")).toMatchObject({ v: 0.9, above: true }); expect(parseShare("abc")).toBe("bad"); expect(parseShare("140 %")).toBe("bad");
  });
  it("dates in all three languages and the numeric form", () => {
    expect(datesIn("November 10, 2026 - November 16, 2026")).toEqual(["2026-11-10", "2026-11-16"]);
    expect(datesIn("10 ноября 2026 г. – 16 ноября 2026 г.")).toEqual(["2026-11-10", "2026-11-16"]);
    expect(datesIn("2026. gada 10. novembris – 2026. gada 16. novembris")).toEqual(["2026-11-10", "2026-11-16"]);
    expect(datesIn("10.11.2026 - 16.11.2026")).toEqual(["2026-11-10", "2026-11-16"]); expect(datesIn("2026-11-10 — 2026-11-16")).toEqual(["2026-11-10", "2026-11-16"]);
    expect(datesIn("31.02.2026")).toEqual([]);
  });
  it("a period that is not a week is warned about, a missing period is asked for", () => {
    const p = parseAuctionInsights(EN_CSV.replace("November 10, 2026 - November 16, 2026", "November 1, 2026 - November 30, 2026"));
    expect(p.warnings.some((w) => w.includes("30 дн."))).toBe(true);
    const q = parseAuctionInsights(EN_CSV.replace('"November 10, 2026 - November 16, 2026"\r\n', ""));
    expect(q.periodFrom).toBeNull(); expect(q.warnings.some((w) => w.includes("не нашли период"))).toBe(true);
  });
  it("an unknown header falls back to the fixed order of Google's report", () => {
    const csv = ["X1,X2,X3,X4,X5,X6,X7", "You,10%,20%,30%,40%,50%,60%", "a.lv,11%,21%,31%,41%,51%,61%"].join("\n");
    expect(() => parseAuctionInsights(csv)).toThrow(AuctionParseError); // no header words at all: refuse instead of guessing
    const partly = ["Domain,Share,Overlap,Position above,Top of page,Absolute top,Outranking", "You,10%,20%,30%,40%,50%,60%", "a.lv,11%,21%,31%,41%,51%,61%"].join("\n");
    const p = parseAuctionInsights(partly);
    expect(p.rows[1]!.impressionShare).toBeCloseTo(0.11); expect(p.rows[1]!.absTopOfPageRate).toBeCloseTo(0.51);
  });
  it("not a table at all, empty file", () => {
    expect(() => parseAuctionInsights("hello\nworld")).toThrow(AuctionParseError); expect(() => parseAuctionInsights("")).toThrow(AuctionParseError);
  });
});
