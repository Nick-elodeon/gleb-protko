/** 1.4 «Мало данных — нет вывода»: the minimum is a boundary, not a feeling. Pure. */
import { describe, it, expect } from "vitest";
import { useTestEnv } from "./setup-db";
useTestEnv();
import { assess, holdRate, hookRate, median, minSpendCents } from "@/lib/ads/assess";
import { parseCampaignName } from "@/lib/ads/naming";

const base = { spendCents: 0, impressions: 0, clicks: 0, leads: 0, days: 0, targetCplCents: 1000 };

describe("assess", () => {
  it("below the minimum: no verdict, the real numbers and what it waits for", () => {
    const a = assess({ ...base, spendCents: 1200, impressions: 3000, clicks: 140, days: 2 });
    expect(a).toMatchObject({ light: "grey", enough: false });
    expect(a.text).toContain("Наблюдаем: данных мало");
    expect(a.text).toContain("12 €");
    expect(a.text).toContain("вывод после 30 € или 7 дней");
  });
  it("boundary: 3× goal AND 1 000 impressions give a verdict; one cent or one impression less do not", () => {
    expect(minSpendCents(1000)).toBe(3000);
    expect(assess({ ...base, spendCents: 3000, impressions: 1000, clicks: 10, leads: 3, days: 2 }).enough).toBe(true);
    expect(assess({ ...base, spendCents: 2999, impressions: 1000, clicks: 10, leads: 3, days: 2 }).enough).toBe(false);
    expect(assess({ ...base, spendCents: 3000, impressions: 999, clicks: 10, leads: 3, days: 2 }).enough).toBe(false);
    // 7 days is enough time even when the spend is small
    expect(assess({ ...base, spendCents: 1000, impressions: 1000, clicks: 10, leads: 1, days: 7 }).enough).toBe(true);
    expect(assess({ ...base, spendCents: 1000, impressions: 1000, clicks: 10, leads: 1, days: 6 }).enough).toBe(false);
  });
  it("traffic light by price against the goal", () => {
    const mk = (spend: number, leads: number) => assess({ ...base, spendCents: spend, impressions: 5000, clicks: 100, leads, days: 7 });
    expect(mk(5000, 6).light).toBe("green");   // 8.3 € ≤ 10 €
    expect(mk(6000, 5).light).toBe("yellow");  // 12 €
    expect(mk(5000, 2).light).toBe("red");     // 25 € > 2×
    expect(mk(3400, 0)).toMatchObject({ light: "red" });
    expect(mk(3400, 0).text).toContain("3,4× цели");
    expect(mk(2500, 0).light).toBe("yellow");
  });
  it("without a goal there is no verdict, only the way to get one", () => {
    const a = assess({ ...base, targetCplCents: null, spendCents: 9000, impressions: 5000, clicks: 100, leads: 3, days: 7 });
    expect(a.light).toBe("grey");
    expect(a.text).toContain("цель цены заявки не задана");
  });
  it("learning and paused: only the fact", () => {
    expect(assess({ ...base, spendCents: 9000, impressions: 5000, learningState: "learning" })).toMatchObject({ light: "grey", learning: true, enough: false });
    expect(assess({ ...base, spendCents: 9000, impressions: 5000, status: "PAUSED" })).toMatchObject({ light: "grey", inactive: true, text: "Выключено" });
  });
  it("burnt-out audience turns a good price yellow", () => {
    expect(assess({ ...base, spendCents: 5000, impressions: 5000, clicks: 100, leads: 6, days: 7, frequency: 3 }).light).toBe("yellow");
  });
  it("hook / hold need the video fields; median of the account's own ads", () => {
    expect(hookRate(400, 1000, true)).toBeCloseTo(0.4);
    expect(hookRate(400, 1000, false)).toBeNull();
    expect(holdRate(100, 400, true)).toBeCloseTo(0.25);
    expect(holdRate(100, 0, true)).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    expect(median([])).toBeNull();
  });
});

describe("campaign name convention", () => {
  it("parses {biz}_{plat}_{goal}_{geo}_{lang}_{offer}_{yymm}", () => {
    expect(parseCampaignName("prc_meta_book_pinki_ru_firstsession_2611")).toMatchObject({ namingOk: true, biz: "prc", goal: "book", geo: "pinki", lang: "ru", offer: "firstsession", yymm: "2611" });
    expect(parseCampaignName("hs_goog_lead_riga_lv_curtains_2611").lang).toBe("lv");
  });
  it("a non-standard name is not an error: naming_ok = false, a language token is still found", () => {
    expect(parseCampaignName("Random old campaign")).toMatchObject({ namingOk: false, lang: null });
    expect(parseCampaignName("Spring sale en test")).toMatchObject({ namingOk: false, lang: "en" });
    expect(parseCampaignName(null).namingOk).toBe(false);
  });
});
